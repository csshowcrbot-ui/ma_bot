import {
  PLAN_QUOTA_DEFAULTS,
  type AdminListTenantsResponse,
  type AdminTenantOverviewDto,
} from '@contracts/api';
import { createTraceId, okResponse } from '@/lib/http/response';
import { verifyAdminAuth } from '@/lib/security/auth';
import { getRepository } from '@/lib/db';
import { formatLocalBillingMonth } from '@/lib/booking/slot-engine';
import {
  handleRouteError,
  toAiQuotaSummaryDto,
} from '@/app/api/_lib/helpers';

export async function GET(req: Request) {
  const traceId = createTraceId();
  const route = '/api/admin/tenants';

  try {
    await verifyAdminAuth(req);
    const repo = getRepository();

    const tenants = await repo.listAllTenants();
    const now = new Date();

    const overviews: ReadonlyArray<AdminTenantOverviewDto> = await Promise.all(
      tenants.map(async (tenant) => {
        const billingMonth = formatLocalBillingMonth(now, tenant.timezone);
        const [lineConfig, quota] = await Promise.all([
          repo.getLineConfig(tenant.id),
          repo.getAiQuota(
            tenant.id,
            billingMonth,
            PLAN_QUOTA_DEFAULTS[tenant.plan].monthlyAiQuota,
          ),
        ]);

        return {
          id: tenant.id,
          name: tenant.name,
          slug: tenant.slug,
          plan: tenant.plan,
          status: tenant.status,
          maxStaffSlots: tenant.maxStaffSlots,
          lineConfigured: Boolean(lineConfig && lineConfig.isActive),
          aiQuota: toAiQuotaSummaryDto(quota),
          totalInputTokens: quota.totalInputTokens,
          totalOutputTokens: quota.totalOutputTokens,
          createdAt: tenant.createdAt,
        };
      }),
    );

    const data: AdminListTenantsResponse = {
      tenants: overviews,
      total: overviews.length,
    };
    return okResponse(data, traceId, 200);
  } catch (err) {
    return handleRouteError(err, traceId, route);
  }
}
