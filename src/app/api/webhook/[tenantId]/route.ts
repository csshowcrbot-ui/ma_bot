import crypto from 'node:crypto';
import { z } from 'zod';
import type {
  LinePostbackAction,
  LinePostbackPayload,
  WebhookProcessResult,
} from '@contracts/api';
import {
  AppError,
  createTraceId,
  okResponse,
} from '@/lib/http/response';
import { getRepository, type CustomerRecord } from '@/lib/db';
import { decryptField, hashLineUserId } from '@/lib/security/crypto';
import { logStructured, recordAuditLog } from '@/lib/security/logger';
import {
  isEventTimestampFresh,
  verifyLineSignature,
} from '@/lib/line/signature';
import {
  buildBookingCardFlex,
  buildChangeConfirmationQuickReply,
  buildLiffBookingUrl,
  parsePostbackPayload,
  type LineMessage,
} from '@/lib/line/flex-builders';
import { LineMessageDispatcher } from '@/lib/line/dispatcher';
import { updateBookingStatus } from '@/lib/booking/booking-service';
import { handleCustomerTextMessage } from '@/lib/ai/orchestrator';
import {
  formatLocalDateTimeLabel,
  handleRouteError,
  isHumanTakeoverActive,
} from '@/app/api/_lib/helpers';

const LineSourceSchema = z.object({
  type: z.enum(['user', 'group', 'room']),
  userId: z.string().min(1).optional(),
});

const LineDeliveryContextSchema = z
  .object({
    isRedelivery: z.boolean(),
  })
  .optional();

const LineWebhookEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('message'),
    webhookEventId: z.string().min(1),
    timestamp: z.number(),
    replyToken: z.string().min(1),
    source: LineSourceSchema,
    deliveryContext: LineDeliveryContextSchema,
    message: z.union([
      z.object({
        id: z.string().min(1),
        type: z.literal('text'),
        text: z.string(),
      }),
      z.object({
        id: z.string().min(1),
        type: z.enum(['image', 'video', 'audio', 'file', 'location', 'sticker']),
      }),
    ]),
  }),
  z.object({
    type: z.literal('postback'),
    webhookEventId: z.string().min(1),
    timestamp: z.number(),
    replyToken: z.string().min(1),
    source: LineSourceSchema,
    deliveryContext: LineDeliveryContextSchema,
    postback: z.object({
      data: z.string().min(1),
    }),
  }),
  z.object({
    type: z.literal('follow'),
    webhookEventId: z.string().min(1),
    timestamp: z.number(),
    replyToken: z.string().optional(),
    source: LineSourceSchema,
    deliveryContext: LineDeliveryContextSchema,
  }),
  z.object({
    type: z.literal('unfollow'),
    webhookEventId: z.string().min(1),
    timestamp: z.number(),
    replyToken: z.string().optional(),
    source: LineSourceSchema,
    deliveryContext: LineDeliveryContextSchema,
  }),
]);

const LineWebhookBodySchema = z.object({
  destination: z.string().optional(),
  events: z.array(LineWebhookEventSchema),
});

function parsePostbackWithAliases(data: string): LinePostbackPayload | null {
  const canonical = parsePostbackPayload(data);
  if (canonical) {
    return canonical;
  }
  const params = new URLSearchParams(data);
  const rawAction = params.get('action');
  const bookingId = params.get('bookingId')?.trim();
  if (!rawAction || !bookingId) {
    return null;
  }
  const aliasMap: Readonly<Record<string, LinePostbackAction>> = {
    confirm_reschedule: 'request_reschedule',
    confirm_cancel: 'cancel_booking',
  };
  const mapped = aliasMap[rawAction];
  if (!mapped) {
    return null;
  }
  return { action: mapped, bookingId };
}

export async function POST(
  req: Request,
  context: { readonly params: Promise<{ readonly tenantId: string }> },
) {
  const traceId = createTraceId();
  const { tenantId } = await context.params;
  const route = `/api/webhook/${tenantId}`;

  try {
    const repo = getRepository();
    const rawBody = await req.text();
    const signature = req.headers.get('x-line-signature');

    const tenant = await repo.getTenantById(tenantId);
    const lineConfig = tenant ? await repo.getLineConfig(tenant.id) : null;

    if (!tenant || !lineConfig || !lineConfig.isActive) {
      await recordAuditLog(repo, {
        tenantId: tenant?.id ?? null,
        level: 'WARN',
        actorUserId: null,
        actorRole: 'SYSTEM',
        action: 'LINE_WEBHOOK_CONFIG_MISSING',
        status: 'BLOCKED',
        resourceType: 'LINE_WEBHOOK',
        resourceId: tenantId,
        sensitivityLevel: 'L4',
        requestId: traceId,
        httpMethod: 'POST',
        endpoint: route,
        details: { reason: 'tenant_or_line_config_not_found' },
      });
      throw new AppError('UNAUTHORIZED', 401, 'Webhook 簽章驗證失敗。');
    }

    const channelSecret = decryptField(
      lineConfig.channelSecretEncrypted,
      `${tenant.id}:channel_secret`,
    );

    if (!verifyLineSignature(rawBody, signature, channelSecret)) {
      await recordAuditLog(repo, {
        tenantId: tenant.id,
        level: 'WARN',
        actorUserId: null,
        actorRole: 'SYSTEM',
        action: 'LINE_WEBHOOK_SIGNATURE_INVALID',
        status: 'BLOCKED',
        resourceType: 'LINE_WEBHOOK',
        resourceId: tenant.id,
        sensitivityLevel: 'L4',
        requestId: traceId,
        httpMethod: 'POST',
        endpoint: route,
        details: { signaturePresent: Boolean(signature) },
      });
      throw new AppError('UNAUTHORIZED', 401, 'LINE Webhook 簽章驗證失敗。');
    }

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(rawBody);
    } catch {
      throw new AppError('VALIDATION_ERROR', 400, 'Webhook JSON 格式無效。');
    }

    const parsed = LineWebhookBodySchema.safeParse(rawJson);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', 400, 'Webhook 事件格式無效。');
    }

    const { events } = parsed.data;

    // LINE Console "Verify" button sends empty events array
    if (events.length === 0) {
      await repo.markWebhookVerified(tenant.id, new Date().toISOString());
      const result: WebhookProcessResult = {
        received: 0,
        processed: 0,
        deduplicated: 0,
        ignored: 0,
      };
      return okResponse(result, traceId, 200);
    }

    const channelAccessToken = decryptField(
      lineConfig.channelAccessTokenEncrypted,
      `${tenant.id}:channel_access_token`,
    );
    const dispatcher = new LineMessageDispatcher({ repo });
    const liffBaseUrl = buildLiffBookingUrl({
      tenantId: tenant.id,
      liffId: lineConfig.liffId,
    });

    const safeReply = async (
      replyToken: string | undefined,
      messages: ReadonlyArray<LineMessage>,
    ): Promise<void> => {
      if (!replyToken || messages.length === 0) {
        return;
      }
      try {
        await dispatcher.replyMessages({
          channelAccessToken,
          replyToken,
          messages,
        });
      } catch (err) {
        logStructured({
          level: 'WARN',
          traceId,
          tenantId: tenant.id,
          action: 'LINE_REPLY_FAILED',
          route,
          message: err instanceof Error ? err.message : 'Reply failed',
        });
      }
    };

    const ensureCustomer = async (lineUserId: string): Promise<CustomerRecord> => {
      const existing = await repo.getCustomerByLineUserId(tenant.id, lineUserId);
      if (existing) {
        return existing;
      }
      const nowIso = new Date().toISOString();
      return repo.upsertCustomer({
        id: crypto.randomUUID(),
        tenantId: tenant.id,
        lineUserId,
        displayName: 'LINE 顧客',
        phoneEncrypted: null,
        phoneMasked: null,
        notes: null,
        tags: [],
        humanTakeoverUntil: null,
        humanTakeoverReason: null,
        needsAttention: false,
        noShowCount: 0,
        lastMessagePreview: null,
        lastInteractionAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    };

    let processed = 0;
    let deduplicated = 0;
    let ignored = 0;

    for (const event of events) {
      // Anti-replay 5-minute timestamp window
      if (!isEventTimestampFresh(event.timestamp)) {
        await recordAuditLog(repo, {
          tenantId: tenant.id,
          level: 'WARN',
          actorUserId: null,
          actorRole: 'SYSTEM',
          action: 'LINE_WEBHOOK_STALE_EVENT',
          status: 'BLOCKED',
          resourceType: 'LINE_WEBHOOK',
          resourceId: event.webhookEventId,
          sensitivityLevel: 'L2',
          requestId: traceId,
          httpMethod: 'POST',
          endpoint: route,
          details: { eventType: event.type },
        });
        ignored += 1;
        continue;
      }

      // Idempotent deduplication via webhookEventId
      const claimed = await repo.claimWebhookEvent(
        tenant.id,
        event.webhookEventId,
      );
      if (!claimed) {
        deduplicated += 1;
        continue;
      }

      const lineUserId = event.source.userId;
      if (!lineUserId) {
        ignored += 1;
        continue;
      }

      if (event.type === 'unfollow') {
        processed += 1;
        continue;
      }

      const customer = await ensureCustomer(lineUserId);

      if (event.type === 'follow') {
        const welcomeMessages: ReadonlyArray<LineMessage> = [
          {
            type: 'text',
            text: `歡迎加入「${tenant.name}」！您可以直接輸入想詢問的服務與日期，或點擊下方按鈕 24 小時線上預約喔！`,
          },
          buildBookingCardFlex({
            tenantName: tenant.name,
            liffUrl: liffBaseUrl,
          }),
        ];
        await safeReply(event.replyToken, welcomeMessages);
        processed += 1;
        continue;
      }

      if (event.type === 'postback') {
        const payload = parsePostbackWithAliases(event.postback.data);
        if (!payload) {
          ignored += 1;
          continue;
        }

        const booking = await repo.getBookingById(tenant.id, payload.bookingId);
        // Strict IDOR protection: verify booking belongs to this LINE user
        if (!booking || booking.customerId !== customer.id) {
          await recordAuditLog(repo, {
            tenantId: tenant.id,
            level: 'WARN',
            actorUserId: customer.id,
            actorRole: 'CUSTOMER',
            action: 'LINE_POSTBACK_IDOR_BLOCKED',
            status: 'BLOCKED',
            resourceType: 'BOOKING',
            resourceId: payload.bookingId,
            sensitivityLevel: 'L3',
            requestId: traceId,
            httpMethod: 'POST',
            endpoint: route,
            details: {
              action: payload.action,
              lineUserHash: hashLineUserId(lineUserId),
            },
          });
          await safeReply(event.replyToken, [
            {
              type: 'text',
              text: '找不到對應的預約紀錄，或此預約不屬於您的帳號。',
            },
          ]);
          ignored += 1;
          continue;
        }

        const formattedTime = formatLocalDateTimeLabel(
          booking.startAt,
          tenant.timezone,
        );

        if (payload.action === 'confirm_booking') {
          if (booking.status === 'PENDING') {
            await updateBookingStatus({
              tenantId: tenant.id,
              bookingId: booking.id,
              status: 'CONFIRMED',
              repo,
            });
          }
          await safeReply(event.replyToken, [
            {
              type: 'text',
              text: `已為您確認赴約！\n時間：${formattedTime}\n項目：${booking.serviceNameSnapshot}\n期待您的光臨！`,
            },
          ]);
          processed += 1;
          continue;
        }

        if (payload.action === 'request_change') {
          await safeReply(event.replyToken, [
            buildChangeConfirmationQuickReply(booking.id),
          ]);
          processed += 1;
          continue;
        }

        if (payload.action === 'request_reschedule') {
          if (
            booking.status === 'PENDING' ||
            booking.status === 'CONFIRMED'
          ) {
            await updateBookingStatus({
              tenantId: tenant.id,
              bookingId: booking.id,
              status: 'RESCHEDULE_REQUESTED',
              repo,
            });
          }
          await repo.updateCustomer(tenant.id, customer.id, {
            needsAttention: true,
          });
          await safeReply(event.replyToken, [
            {
              type: 'text',
              text: `已收到您的改期申請（原時段：${formattedTime}），我們已通知老師，請直接回覆您方便的新時段喔！`,
            },
          ]);
          processed += 1;
          continue;
        }

        if (payload.action === 'cancel_booking') {
          if (
            booking.status === 'PENDING' ||
            booking.status === 'CONFIRMED' ||
            booking.status === 'RESCHEDULE_REQUESTED'
          ) {
            await updateBookingStatus({
              tenantId: tenant.id,
              bookingId: booking.id,
              status: 'CANCELLED',
              repo,
            });
          }
          await safeReply(event.replyToken, [
            {
              type: 'text',
              text: `已為您取消 ${formattedTime}「${booking.serviceNameSnapshot}」的預約。之後若有需要歡迎隨時再次預約！`,
            },
            buildBookingCardFlex({
              tenantName: tenant.name,
              liffUrl: liffBaseUrl,
            }),
          ]);
          processed += 1;
          continue;
        }

        if (payload.action === 'keep_booking') {
          await safeReply(event.replyToken, [
            {
              type: 'text',
              text: `沒問題！已為您維持原預約（${formattedTime}「${booking.serviceNameSnapshot}」），期待見面！`,
            },
          ]);
          processed += 1;
          continue;
        }

        ignored += 1;
        continue;
      }

      if (event.type === 'message') {
        if (event.message.type === 'text') {
          await handleCustomerTextMessage({
            tenantId: tenant.id,
            customer,
            text: event.message.text,
            replyToken: event.replyToken,
            channelAccessToken,
            lineEventId: event.webhookEventId,
            liffId: lineConfig.liffId,
            traceId,
            repo,
            dispatcher,
          });
          processed += 1;
          continue;
        }

        // Non-text message: silent if human takeover active, else polite guide
        if (!isHumanTakeoverActive(customer)) {
          await safeReply(event.replyToken, [
            {
              type: 'text',
              text: '收到您的訊息！如需傳圖報價請稍候老師回覆，或直接點擊下方按鈕查看即時空檔預約喔！',
            },
            buildBookingCardFlex({
              tenantName: tenant.name,
              liffUrl: liffBaseUrl,
            }),
          ]);
        }
        processed += 1;
      }
    }

    const result: WebhookProcessResult = {
      received: events.length,
      processed,
      deduplicated,
      ignored,
    };
    return okResponse(result, traceId, 200);
  } catch (err) {
    return handleRouteError(err, traceId, route, tenantId);
  }
}
