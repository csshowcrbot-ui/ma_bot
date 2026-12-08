import crypto from 'node:crypto';
import { z } from 'zod';
import {
  VALIDATION_CONSTANTS,
  type UpsertLineConfigResponse,
} from '@contracts/api';
import { createTraceId, okResponse } from '@/lib/http/response';
import { verifyMerchantAuth } from '@/lib/security/auth';
import { getRepository } from '@/lib/db';
import { encryptField } from '@/lib/security/crypto';
import { maskSecretTail } from '@/lib/security/pii';
import { recordAuditLog } from '@/lib/security/logger';
import {
  buildWebhookUrl,
  handleRouteError,
  parseJsonBody,
  toLineConfigResponse,
} from '@/app/api/_lib/helpers';

const UpsertLineConfigSchema = z.object({
  channelId: z
    .string()
    .trim()
    .regex(
      VALIDATION_CONSTANTS.LINE_CHANNEL_ID_REGEX,
      'Channel ID 格式不正確（應為 5-20 碼數字）。',
    ),
  channelSecret: z
    .string()
    .trim()
    .min(
      VALIDATION_CONSTANTS.LINE_CREDENTIAL_MIN_LENGTH,
      'Channel Secret 長度不足，請確認是否複製完整。',
    ),
  channelAccessToken: z
    .string()
    .trim()
    .min(
      VALIDATION_CONSTANTS.LINE_CREDENTIAL_MIN_LENGTH,
      'Channel Access Token 長度不足，請確認是否複製完整。',
    ),
  liffId: z.string().trim().max(100).nullable().optional(),
});

export async function GET(req: Request) {
  const traceId = createTraceId();
  const route = '/api/merchant/line-config';
  let tenantId: string | null = null;

  try {
    const auth = await verifyMerchantAuth(req);
    tenantId = auth.tenantId;
    const repo = getRepository();

    const config = await repo.getLineConfig(auth.tenantId);
    // Never returns plaintext channelSecret or channelAccessToken
    return okResponse(toLineConfigResponse(auth.tenantId, config), traceId, 200);
  } catch (err) {
    return handleRouteError(err, traceId, route, tenantId);
  }
}

export async function PUT(req: Request) {
  const traceId = createTraceId();
  const route = '/api/merchant/line-config';
  let tenantId: string | null = null;

  try {
    const auth = await verifyMerchantAuth(req);
    tenantId = auth.tenantId;
    const body = await parseJsonBody(req, UpsertLineConfigSchema);
    const repo = getRepository();

    const existing = await repo.getLineConfig(auth.tenantId);
    const nowIso = new Date().toISOString();

    const channelSecretEncrypted = encryptField(
      body.channelSecret,
      `${auth.tenantId}:channel_secret`,
    );
    const channelAccessTokenEncrypted = encryptField(
      body.channelAccessToken,
      `${auth.tenantId}:channel_access_token`,
    );
    const tokenMasked = maskSecretTail(body.channelAccessToken) ?? '****';

    await repo.upsertLineConfig({
      id: existing?.id ?? crypto.randomUUID(),
      tenantId: auth.tenantId,
      channelId: body.channelId,
      liffId: body.liffId !== undefined ? body.liffId : (existing?.liffId ?? null),
      channelSecretEncrypted,
      channelAccessTokenEncrypted,
      tokenMasked,
      botUserId: existing?.botUserId ?? null,
      botDisplayName: existing?.botDisplayName ?? null,
      webhookVerifiedAt: existing?.webhookVerifiedAt ?? null,
      isActive: true,
      createdAt: existing?.createdAt ?? nowIso,
      updatedAt: nowIso,
    });

    await recordAuditLog(repo, {
      tenantId: auth.tenantId,
      level: 'INFO',
      actorUserId: auth.userId,
      actorRole: auth.role,
      action: 'MERCHANT_LINE_CONFIG_UPDATED',
      status: 'SUCCESS',
      resourceType: 'LINE_CONFIG',
      resourceId: auth.tenantId,
      sensitivityLevel: 'L4',
      requestId: traceId,
      httpMethod: 'PUT',
      endpoint: route,
      details: {
        channelId: body.channelId,
        tokenMasked,
        hasLiffId: Boolean(body.liffId),
      },
    });

    const data: UpsertLineConfigResponse = {
      configured: true,
      webhookUrl: buildWebhookUrl(auth.tenantId),
      tokenMasked,
    };
    return okResponse(data, traceId, 200);
  } catch (err) {
    return handleRouteError(err, traceId, route, tenantId);
  }
}
