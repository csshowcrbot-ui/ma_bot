import { AppError } from '@/lib/http/response';
import { getRepository, type BookMateRepository } from '@/lib/db';
import type { LineMessage } from '@/lib/line/flex-builders';

const LINE_REPLY_ENDPOINT = 'https://api.line.me/v2/bot/message/reply';
const LINE_PUSH_ENDPOINT = 'https://api.line.me/v2/bot/message/push';
const LINE_BOT_INFO_ENDPOINT = 'https://api.line.me/v2/bot/info';
const LINE_WEBHOOK_ENDPOINT_INFO =
  'https://api.line.me/v2/bot/channel/webhook/endpoint';

export type AllowedPushPurpose = 'REMINDER' | 'MERCHANT_NOTIFY';

export interface LineReplyParams {
  readonly channelAccessToken: string;
  readonly replyToken: string;
  readonly messages: ReadonlyArray<LineMessage>;
}

export interface LinePushParams {
  readonly tenantId: string;
  readonly customerId: string;
  readonly channelAccessToken: string;
  readonly lineUserId: string;
  readonly messages: ReadonlyArray<LineMessage>;
  readonly purpose: AllowedPushPurpose;
  readonly now?: Date;
}

export interface LineConfigVerifyResult {
  readonly botUserId: string;
  readonly botDisplayName: string;
  readonly webhookMatched: boolean;
  readonly currentWebhookUrl: string | null;
}

export interface LineMessageDispatcherOptions {
  readonly fetchImpl?: typeof fetch;
  readonly repo?: BookMateRepository;
  readonly dailyPushSoftLimit?: number;
}

/**
 * LINE Message Dispatcher (SDD_SYSTEM.md §4.1):
 * - Reply API is always preferred and free.
 * - Push API is strictly restricted to REMINDER and MERCHANT_NOTIFY with a per-customer daily soft limit (default 3/day).
 */
export class LineMessageDispatcher {
  private readonly fetchImpl: typeof fetch;
  private readonly repo: BookMateRepository;
  private readonly dailyPushSoftLimit: number;

  constructor(options?: LineMessageDispatcherOptions) {
    this.fetchImpl = options?.fetchImpl ?? fetch;
    this.repo = options?.repo ?? getRepository();
    this.dailyPushSoftLimit = options?.dailyPushSoftLimit ?? 3;
  }

  /**
   * Send free Reply API message using Webhook replyToken.
   */
  async replyMessages(params: LineReplyParams): Promise<void> {
    if (!params.replyToken || params.messages.length === 0) {
      return;
    }

    const response = await this.fetchImpl(LINE_REPLY_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.channelAccessToken}`,
      },
      body: JSON.stringify({
        replyToken: params.replyToken,
        messages: params.messages.slice(0, 5),
      }),
    });

    if (!response.ok) {
      throw new AppError(
        'UPSTREAM_SERVICE_ERROR',
        502,
        `LINE Reply API 呼叫失敗（HTTP ${response.status}）。`,
      );
    }
  }

  /**
   * Send controlled Push API message (REMINDER or MERCHANT_NOTIFY only).
   * Enforces per-customer daily Push soft limit to protect merchant LINE quota.
   */
  async pushMessages(params: LinePushParams): Promise<void> {
    if (
      params.purpose !== 'REMINDER' &&
      params.purpose !== 'MERCHANT_NOTIFY'
    ) {
      throw new AppError(
        'FORBIDDEN',
        403,
        '此場景禁止呼叫付費 Push API，請改用免費 Reply API。',
      );
    }

    if (!params.lineUserId || params.lineUserId.startsWith('MANUAL:')) {
      throw new AppError(
        'VALIDATION_ERROR',
        400,
        '此顧客尚未綁定真實 LINE 帳號，無法發送推播通知。',
      );
    }

    if (params.messages.length === 0) {
      return;
    }

    const now = params.now ?? new Date();
    const since24hIso = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
    const recentPushCount = await this.repo.countCustomerPushMessagesSince(
      params.tenantId,
      params.customerId,
      since24hIso,
    );

    if (recentPushCount >= this.dailyPushSoftLimit) {
      throw new AppError(
        'RATE_LIMIT_EXCEEDED',
        429,
        `已達單一顧客每日 Push 推播上限（${this.dailyPushSoftLimit} 則），已自動略過以節省訊息額度。`,
      );
    }

    const response = await this.fetchImpl(LINE_PUSH_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.channelAccessToken}`,
      },
      body: JSON.stringify({
        to: params.lineUserId,
        messages: params.messages.slice(0, 5),
      }),
    });

    if (!response.ok) {
      throw new AppError(
        'UPSTREAM_SERVICE_ERROR',
        502,
        `LINE Push API 呼叫失敗（HTTP ${response.status}）。`,
      );
    }
  }

  /**
   * Verify LINE Channel Access Token & Webhook URL configuration for Merchant onboarding test.
   */
  async verifyChannelConfig(params: {
    readonly channelAccessToken: string;
    readonly expectedWebhookUrl: string;
  }): Promise<LineConfigVerifyResult> {
    let infoRes: Response;
    try {
      infoRes = await this.fetchImpl(LINE_BOT_INFO_ENDPOINT, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${params.channelAccessToken}`,
        },
      });
    } catch {
      throw new AppError(
        'UPSTREAM_SERVICE_ERROR',
        502,
        'LINE 伺服器暫時無回應，請 10 秒後重試。',
      );
    }

    if (!infoRes.ok) {
      throw new AppError(
        'LINE_CONFIG_INVALID',
        422,
        'Channel Access Token 無效或已過期，請確認是否複製完整（不可含前後空白）。',
        { diagnosticHint: `LINE /v2/bot/info returned HTTP ${infoRes.status}` },
      );
    }

    const botInfo = (await infoRes.json()) as {
      readonly userId?: unknown;
      readonly displayName?: unknown;
    };

    const botUserId = typeof botInfo.userId === 'string' ? botInfo.userId : '';
    const botDisplayName =
      typeof botInfo.displayName === 'string' ? botInfo.displayName : '';

    let currentWebhookUrl: string | null = null;
    let webhookMatched = false;

    try {
      const whRes = await this.fetchImpl(LINE_WEBHOOK_ENDPOINT_INFO, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${params.channelAccessToken}`,
        },
      });
      if (whRes.ok) {
        const whData = (await whRes.json()) as {
          readonly endpoint?: unknown;
          readonly active?: unknown;
        };
        if (typeof whData.endpoint === 'string') {
          currentWebhookUrl = whData.endpoint;
          webhookMatched =
            whData.endpoint.replace(/\/$/, '') ===
              params.expectedWebhookUrl.replace(/\/$/, '') &&
            whData.active === true;
        }
      }
    } catch {
      // Non-fatal: bot info verified, webhook check inconclusive
    }

    return {
      botUserId,
      botDisplayName,
      webhookMatched,
      currentWebhookUrl,
    };
  }
}
