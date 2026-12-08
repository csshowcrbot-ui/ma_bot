import crypto from 'node:crypto';
import { z } from 'zod';
import { BOOKING_STATUS_UI_META } from '@contracts/api';
import { AppError, createTraceId, okResponse } from '@/lib/http/response';
import { verifyMerchantAuth } from '@/lib/security/auth';
import { getRepository } from '@/lib/db';
import {
  rescheduleBooking,
  updateBookingStatus,
} from '@/lib/booking/booking-service';
import { decryptField } from '@/lib/security/crypto';
import { LineMessageDispatcher } from '@/lib/line/dispatcher';
import { logStructured } from '@/lib/security/logger';
import {
  formatLocalDateTimeLabel,
  handleRouteError,
  parseJsonBody,
  toBookingDetailDto,
} from '@/app/api/_lib/helpers';

const UpdateMerchantBookingSchema = z.object({
  status: z
    .enum([
      'PENDING',
      'CONFIRMED',
      'RESCHEDULE_REQUESTED',
      'CANCELLED',
      'COMPLETED',
      'NO_SHOW',
    ])
    .optional(),
  startAt: z
    .string()
    .datetime({ message: '新的預約時間必須為有效的 ISO-8601 格式。' })
    .optional(),
  merchantNote: z.string().max(300).nullable().optional(),
  notifyCustomer: z.boolean().optional(),
});

export async function GET(
  req: Request,
  context: { readonly params: Promise<{ readonly bookingId: string }> },
) {
  const traceId = createTraceId();
  const { bookingId } = await context.params;
  const route = `/api/merchant/bookings/${bookingId}`;
  let tenantId: string | null = null;

  try {
    const auth = await verifyMerchantAuth(req);
    tenantId = auth.tenantId;
    const repo = getRepository();

    const booking = await repo.getBookingById(auth.tenantId, bookingId);
    if (!booking) {
      throw new AppError('RESOURCE_NOT_FOUND', 404, '找不到指定的預約紀錄。');
    }

    const customer = await repo.getCustomerById(auth.tenantId, booking.customerId);
    return okResponse(
      toBookingDetailDto(booking, customer, auth.tenantId),
      traceId,
      200,
    );
  } catch (err) {
    return handleRouteError(err, traceId, route, tenantId);
  }
}

export async function PATCH(
  req: Request,
  context: { readonly params: Promise<{ readonly bookingId: string }> },
) {
  const traceId = createTraceId();
  const { bookingId } = await context.params;
  const route = `/api/merchant/bookings/${bookingId}`;
  let tenantId: string | null = null;

  try {
    const auth = await verifyMerchantAuth(req);
    tenantId = auth.tenantId;
    const body = await parseJsonBody(req, UpdateMerchantBookingSchema);
    const repo = getRepository();

    let updated = await repo.getBookingById(auth.tenantId, bookingId);
    if (!updated) {
      throw new AppError('RESOURCE_NOT_FOUND', 404, '找不到指定的預約紀錄。');
    }

    if (body.startAt !== undefined) {
      updated = await rescheduleBooking({
        tenantId: auth.tenantId,
        bookingId,
        newStartAt: body.startAt,
        newStatus: body.status,
        merchantNote: body.merchantNote,
        repo,
      });
    } else if (body.status !== undefined) {
      updated = await updateBookingStatus({
        tenantId: auth.tenantId,
        bookingId,
        status: body.status,
        merchantNote: body.merchantNote,
        repo,
      });
    } else if (body.merchantNote !== undefined) {
      const patched = await repo.updateBookingAtomic(
        auth.tenantId,
        bookingId,
        { merchantNote: body.merchantNote },
        false,
      );
      if (!patched) {
        throw new AppError('RESOURCE_NOT_FOUND', 404, '找不到指定的預約紀錄。');
      }
      updated = patched;
    }

    const customer = await repo.getCustomerById(auth.tenantId, updated.customerId);

    // Optional controlled LINE Push notification (purpose: MERCHANT_NOTIFY)
    if (
      body.notifyCustomer === true &&
      customer &&
      !customer.lineUserId.startsWith('MANUAL:')
    ) {
      const [tenant, lineConfig] = await Promise.all([
        repo.getTenantById(auth.tenantId),
        repo.getLineConfig(auth.tenantId),
      ]);

      if (tenant && lineConfig && lineConfig.isActive) {
        try {
          const accessToken = decryptField(
            lineConfig.channelAccessTokenEncrypted,
            `${auth.tenantId}:channel_access_token`,
          );
          const formattedTime = formatLocalDateTimeLabel(
            updated.startAt,
            tenant.timezone,
          );
          const statusLabel = BOOKING_STATUS_UI_META[updated.status].label;
          const messageText = `【${tenant.name} 預約異動通知】\n您的「${updated.serviceNameSnapshot}」預約已更新：\n時間：${formattedTime}\n狀態：${statusLabel}`;

          const dispatcher = new LineMessageDispatcher({ repo });
          await dispatcher.pushMessages({
            tenantId: auth.tenantId,
            customerId: customer.id,
            channelAccessToken: accessToken,
            lineUserId: customer.lineUserId,
            purpose: 'MERCHANT_NOTIFY',
            messages: [{ type: 'text', text: messageText }],
          });

          await repo.appendConversationLog({
            id: crypto.randomUUID(),
            tenantId: auth.tenantId,
            customerId: customer.id,
            lineEventId: null,
            direction: 'OUTBOUND',
            senderType: 'MERCHANT',
            deliveryChannel: 'PUSH',
            contentRedacted: messageText,
            aiIntent: null,
            toolCallsJson: null,
            tokenInput: 0,
            tokenOutput: 0,
            latencyMs: null,
            createdAt: new Date().toISOString(),
          });
        } catch (pushErr) {
          // Non-fatal: booking mutation already persisted
          logStructured({
            level: 'WARN',
            traceId,
            tenantId: auth.tenantId,
            action: 'MERCHANT_BOOKING_PUSH_SKIPPED',
            route,
            message:
              pushErr instanceof Error ? pushErr.message : 'Push skipped',
          });
        }
      }
    }

    return okResponse(
      toBookingDetailDto(updated, customer, auth.tenantId),
      traceId,
      200,
    );
  } catch (err) {
    return handleRouteError(err, traceId, route, tenantId);
  }
}
