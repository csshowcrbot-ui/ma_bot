import { z } from 'zod';
import {
  VALIDATION_CONSTANTS,
  type ToggleTakeoverResponse,
} from '@contracts/api';
import { AppError, createTraceId, okResponse } from '@/lib/http/response';
import { verifyMerchantAuth } from '@/lib/security/auth';
import { getRepository } from '@/lib/db';
import { recordAuditLog } from '@/lib/security/logger';
import { redactPII } from '@/lib/security/pii';
import { handleRouteError, parseJsonBody } from '@/app/api/_lib/helpers';

const ToggleTakeoverSchema = z.object({
  mode: z.enum(['ENABLE', 'DISABLE']),
  durationHours: z.number().int().min(1).max(168).optional(),
  reason: z.string().trim().max(200).nullable().optional(),
});

export async function POST(
  req: Request,
  context: { readonly params: Promise<{ readonly customerId: string }> },
) {
  const traceId = createTraceId();
  const { customerId } = await context.params;
  const route = `/api/merchant/customers/${customerId}/takeover`;
  let tenantId: string | null = null;

  try {
    const auth = await verifyMerchantAuth(req);
    tenantId = auth.tenantId;
    const body = await parseJsonBody(req, ToggleTakeoverSchema);
    const repo = getRepository();

    const existing = await repo.getCustomerById(auth.tenantId, customerId);
    if (!existing) {
      throw new AppError('RESOURCE_NOT_FOUND', 404, '找不到指定的顧客資料。');
    }

    const nowMs = Date.now();
    const isEnable = body.mode === 'ENABLE';
    const durationHours =
      body.durationHours ?? VALIDATION_CONSTANTS.HUMAN_TAKEOVER_DEFAULT_HOURS;
    const humanTakeoverUntil = isEnable
      ? new Date(nowMs + durationHours * 3_600_000).toISOString()
      : null;
    const humanTakeoverReason = isEnable
      ? redactPII(body.reason ?? '店家手動開啟真人接管').slice(0, 200)
      : null;

    const updated = await repo.updateCustomer(auth.tenantId, customerId, {
      humanTakeoverUntil,
      humanTakeoverReason,
      needsAttention: isEnable ? existing.needsAttention : false,
    });

    if (!updated) {
      throw new AppError('RESOURCE_NOT_FOUND', 404, '找不到指定的顧客資料。');
    }

    await recordAuditLog(repo, {
      tenantId: auth.tenantId,
      level: 'INFO',
      actorUserId: auth.userId,
      actorRole: auth.role,
      action: isEnable
        ? 'MERCHANT_HUMAN_TAKEOVER_ENABLED'
        : 'MERCHANT_HUMAN_TAKEOVER_DISABLED',
      status: 'SUCCESS',
      resourceType: 'CUSTOMER',
      resourceId: customerId,
      sensitivityLevel: 'L2',
      requestId: traceId,
      httpMethod: 'POST',
      endpoint: route,
      details: {
        mode: body.mode,
        durationHours: isEnable ? durationHours : 0,
        humanTakeoverUntil,
      },
    });

    const data: ToggleTakeoverResponse = {
      customerId: updated.id,
      humanTakeoverActive: isEnable,
      humanTakeoverUntil: updated.humanTakeoverUntil,
      humanTakeoverReason: updated.humanTakeoverReason,
    };
    return okResponse(data, traceId, 200);
  } catch (err) {
    return handleRouteError(err, traceId, route, tenantId);
  }
}
