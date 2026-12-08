import { z } from 'zod';
import type { TestLineConfigResponse } from '@contracts/api';
import { AppError, createTraceId, okResponse } from '@/lib/http/response';
import { verifyMerchantAuth } from '@/lib/security/auth';
import { getRepository } from '@/lib/db';
import { decryptField } from '@/lib/security/crypto';
import { LineMessageDispatcher } from '@/lib/line/dispatcher';
import {
  buildWebhookUrl,
  handleRouteError,
} from '@/app/api/_lib/helpers';

const TestLineConfigSchema = z.object({
  channelId: z.string().trim().optional(),
  channelSecret: z.string().trim().optional(),
  channelAccessToken: z.string().trim().optional(),
});

export async function POST(req: Request) {
  const traceId = createTraceId();
  const route = '/api/merchant/line-config/test';
  let tenantId: string | null = null;

  try {
    const auth = await verifyMerchantAuth(req);
    tenantId = auth.tenantId;
    const repo = getRepository();

    let bodyData: z.infer<typeof TestLineConfigSchema> = {};
    const rawText = await req.text();
    if (rawText.trim().length > 0) {
      let rawJson: unknown;
      try {
        rawJson = JSON.parse(rawText);
      } catch {
        throw new AppError('VALIDATION_ERROR', 400, '請求內容必須為有效的 JSON 格式。');
      }
      const parsed = TestLineConfigSchema.safeParse(rawJson);
      if (!parsed.success) {
        throw new AppError('VALIDATION_ERROR', 400, '測試參數格式無效。');
      }
      bodyData = parsed.data;
    }

    const savedConfig = await repo.getLineConfig(auth.tenantId);
    let accessToken = bodyData.channelAccessToken;

    if (!accessToken && savedConfig) {
      accessToken = decryptField(
        savedConfig.channelAccessTokenEncrypted,
        `${auth.tenantId}:channel_access_token`,
      );
    }

    if (!accessToken) {
      throw new AppError(
        'LINE_CONFIG_INVALID',
        422,
        '尚未設定 LINE Channel Access Token，請先填入後再測試連線。',
      );
    }

    const expectedWebhookUrl = buildWebhookUrl(auth.tenantId);
    const dispatcher = new LineMessageDispatcher({ repo });
    const verifyResult = await dispatcher.verifyChannelConfig({
      channelAccessToken: accessToken,
      expectedWebhookUrl,
    });

    if (savedConfig) {
      const nowIso = new Date().toISOString();
      await repo.upsertLineConfig({
        ...savedConfig,
        botUserId: verifyResult.botUserId || savedConfig.botUserId,
        botDisplayName: verifyResult.botDisplayName || savedConfig.botDisplayName,
        webhookVerifiedAt: verifyResult.webhookMatched
          ? nowIso
          : savedConfig.webhookVerifiedAt,
        updatedAt: nowIso,
      });
    }

    const data: TestLineConfigResponse = {
      verified: true,
      botUserId: verifyResult.botUserId,
      botDisplayName: verifyResult.botDisplayName,
      webhookMatched: verifyResult.webhookMatched,
      webhookUrl: expectedWebhookUrl,
    };
    return okResponse(data, traceId, 200);
  } catch (err) {
    return handleRouteError(err, traceId, route, tenantId);
  }
}
