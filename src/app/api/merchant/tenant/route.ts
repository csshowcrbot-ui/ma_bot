import { z } from 'zod';
import {
  PLAN_QUOTA_DEFAULTS,
  VALIDATION_CONSTANTS,
} from '@contracts/api';
import { AppError, createTraceId, okResponse } from '@/lib/http/response';
import { verifyMerchantAuth } from '@/lib/security/auth';
import { getRepository } from '@/lib/db';
import { formatLocalBillingMonth } from '@/lib/booking/slot-engine';
import {
  handleRouteError,
  parseJsonBody,
  toTenantDetailDto,
} from '@/app/api/_lib/helpers';

const UpdateMerchantTenantSchema = z.object({
  name: z
    .string()
    .trim()
    .min(VALIDATION_CONSTANTS.TENANT_NAME_MIN_LENGTH, '店名至少需 2 個字。')
    .max(VALIDATION_CONSTANTS.TENANT_NAME_MAX_LENGTH, '店名不可超過 40 個字。')
    .optional(),
  reminderEnabled: z.boolean().optional(),
  reminderHoursBefore: z
    .number()
    .int()
    .min(VALIDATION_CONSTANTS.REMINDER_HOURS_MIN)
    .max(VALIDATION_CONSTANTS.REMINDER_HOURS_MAX)
    .optional(),
  paymentNotice: z.string().max(300).nullable().optional(),
  faqKnowledge: z
    .string()
    .max(VALIDATION_CONSTANTS.FAQ_KNOWLEDGE_MAX_LENGTH, 'FAQ 內容不可超過 3000 字。')
    .nullable()
    .optional(),
});

export async function GET(req: Request) {
  const traceId = createTraceId();
  const route = '/api/merchant/tenant';
  let tenantId: string | null = null;

  try {
    const auth = await verifyMerchantAuth(req);
    tenantId = auth.tenantId;
    const repo = getRepository();

    const tenant = await repo.getTenantById(auth.tenantId);
    if (!tenant) {
      throw new AppError('RESOURCE_NOT_FOUND', 404, '找不到您的店家資料。');
    }

    const billingMonth = formatLocalBillingMonth(new Date(), tenant.timezone);
    const [lineConfig, quota] = await Promise.all([
      repo.getLineConfig(tenant.id),
      repo.getAiQuota(
        tenant.id,
        billingMonth,
        PLAN_QUOTA_DEFAULTS[tenant.plan].monthlyAiQuota,
      ),
    ]);

    return okResponse(toTenantDetailDto(tenant, lineConfig, quota), traceId, 200);
  } catch (err) {
    return handleRouteError(err, traceId, route, tenantId);
  }
}

export async function PATCH(req: Request) {
  const traceId = createTraceId();
  const route = '/api/merchant/tenant';
  let tenantId: string | null = null;

  try {
    const auth = await verifyMerchantAuth(req);
    tenantId = auth.tenantId;
    const body = await parseJsonBody(req, UpdateMerchantTenantSchema);
    const repo = getRepository();

    const updated = await repo.updateTenant(auth.tenantId, {
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.reminderEnabled !== undefined
        ? { reminderEnabled: body.reminderEnabled }
        : {}),
      ...(body.reminderHoursBefore !== undefined
        ? { reminderHoursBefore: body.reminderHoursBefore }
        : {}),
      ...(body.paymentNotice !== undefined
        ? { paymentNotice: body.paymentNotice }
        : {}),
      ...(body.faqKnowledge !== undefined
        ? { faqKnowledge: body.faqKnowledge }
        : {}),
    });

    if (!updated) {
      throw new AppError('RESOURCE_NOT_FOUND', 404, '找不到您的店家資料。');
    }

    const billingMonth = formatLocalBillingMonth(new Date(), updated.timezone);
    const [lineConfig, quota] = await Promise.all([
      repo.getLineConfig(updated.id),
      repo.getAiQuota(
        updated.id,
        billingMonth,
        PLAN_QUOTA_DEFAULTS[updated.plan].monthlyAiQuota,
      ),
    ]);

    return okResponse(toTenantDetailDto(updated, lineConfig, quota), traceId, 200);
  } catch (err) {
    return handleRouteError(err, traceId, route, tenantId);
  }
}
