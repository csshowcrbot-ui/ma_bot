import { z } from 'zod';
import {
  PLAN_QUOTA_DEFAULTS,
  type AdminUpdateTenantPlanResponse,
} from '@contracts/api';
import { AppError, createTraceId, okResponse } from '@/lib/http/response';
import { verifyAdminAuth } from '@/lib/security/auth';
import { getRepository } from '@/lib/db';
import { formatLocalBillingMonth } from '@/lib/booking/slot-engine';
import { recordAuditLog } from '@/lib/security/logger';
import { handleRouteError, parseJsonBody } from '@/app/api/_lib/helpers';

const AdminUpdateTenantPlanSchema = z.object({
  plan: z.enum(['BASIC', 'PRO']).optional(),
  status: z.enum(['TRIAL', 'ACTIVE', 'SUSPENDED']).optional(),
  customQuotaLimit: z.number().int().min(0).max(1_000_000).optional(),
});

export async function PATCH(
  req: Request,
  context: { readonly params: Promise<{ readonly tenantId: string }> },
) {
  const traceId = createTraceId();
  const { tenantId } = await context.params;
  const route = `/api/admin/tenants/${tenantId}/plan`;

  try {
    const admin = await verifyAdminAuth(req);
    const body = await parseJsonBody(req, AdminUpdateTenantPlanSchema);
    const repo = getRepository();

    const existing = await repo.getTenantById(tenantId);
    if (!existing) {
      throw new AppError('RESOURCE_NOT_FOUND', 404, '找不到指定的店家租戶。');
    }

    const nextPlan = body.plan ?? existing.plan;
    const nextStatus = body.status ?? existing.status;
    const nextMaxStaffSlots =
      body.plan !== undefined
        ? PLAN_QUOTA_DEFAULTS[body.plan].maxStaffSlots
        : existing.maxStaffSlots;

    const updated = await repo.updateTenant(existing.id, {
      plan: nextPlan,
      status: nextStatus,
      maxStaffSlots: nextMaxStaffSlots,
    });

    if (!updated) {
      throw new AppError('RESOURCE_NOT_FOUND', 404, '找不到指定的店家租戶。');
    }

    const billingMonth = formatLocalBillingMonth(new Date(), updated.timezone);
    const targetQuotaLimit =
      body.customQuotaLimit !== undefined
        ? body.customQuotaLimit
        : body.plan !== undefined
          ? PLAN_QUOTA_DEFAULTS[body.plan].monthlyAiQuota
          : (
              await repo.getAiQuota(
                updated.id,
                billingMonth,
                PLAN_QUOTA_DEFAULTS[updated.plan].monthlyAiQuota,
              )
            ).quotaLimit;

    const updatedQuota = await repo.setAiQuotaLimit(
      updated.id,
      billingMonth,
      targetQuotaLimit,
    );

    await recordAuditLog(repo, {
      tenantId: updated.id,
      level: 'INFO',
      actorUserId: admin.userId,
      actorRole: admin.role,
      action: 'ADMIN_TENANT_PLAN_UPDATED',
      status: 'SUCCESS',
      resourceType: 'TENANT',
      resourceId: updated.id,
      sensitivityLevel: 'L2',
      requestId: traceId,
      httpMethod: 'PATCH',
      endpoint: route,
      details: {
        previousPlan: existing.plan,
        nextPlan: updated.plan,
        previousStatus: existing.status,
        nextStatus: updated.status,
        maxStaffSlots: updated.maxStaffSlots,
        monthlyQuotaLimit: updatedQuota.quotaLimit,
      },
    });

    const data: AdminUpdateTenantPlanResponse = {
      id: updated.id,
      plan: updated.plan,
      status: updated.status,
      maxStaffSlots: updated.maxStaffSlots,
      monthlyQuotaLimit: updatedQuota.quotaLimit,
    };
    return okResponse(data, traceId, 200);
  } catch (err) {
    return handleRouteError(err, traceId, route, tenantId);
  }
}
