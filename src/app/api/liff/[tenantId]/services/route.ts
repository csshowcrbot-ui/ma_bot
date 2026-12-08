import type { LiffServicesResponse } from '@contracts/api';
import { AppError, createTraceId, okResponse } from '@/lib/http/response';
import { getRepository } from '@/lib/db';
import {
  handleRouteError,
  toServiceDto,
  toTenantPublicDto,
} from '@/app/api/_lib/helpers';

export async function GET(
  _req: Request,
  context: { readonly params: Promise<{ readonly tenantId: string }> },
) {
  const traceId = createTraceId();
  const { tenantId } = await context.params;
  const route = `/api/liff/${tenantId}/services`;

  try {
    const repo = getRepository();
    const tenant = await repo.getTenantByIdOrSlug(tenantId);
    if (!tenant) {
      throw new AppError('RESOURCE_NOT_FOUND', 404, '找不到指定的店家。');
    }
    if (tenant.status !== 'ACTIVE' && tenant.status !== 'TRIAL') {
      throw new AppError('FORBIDDEN', 403, '此店家目前暫停線上預約服務。');
    }

    const activeServices = await repo.listServices(tenant.id, {
      includeInactive: false,
    });

    const data: LiffServicesResponse = {
      tenant: toTenantPublicDto(tenant),
      mainServices: activeServices
        .filter((s) => s.serviceType === 'MAIN')
        .map(toServiceDto),
      addonServices: activeServices
        .filter((s) => s.serviceType === 'ADDON')
        .map(toServiceDto),
    };

    return okResponse(data, traceId, 200);
  } catch (err) {
    return handleRouteError(err, traceId, route, tenantId);
  }
}
