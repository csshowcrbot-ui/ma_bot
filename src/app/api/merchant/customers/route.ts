import { z } from 'zod';
import type { ListCustomersResponse } from '@contracts/api';
import { createTraceId, okResponse } from '@/lib/http/response';
import { verifyMerchantAuth } from '@/lib/security/auth';
import { getRepository } from '@/lib/db';
import {
  handleRouteError,
  parseQueryParams,
  toCustomerListItemDto,
} from '@/app/api/_lib/helpers';

const ListCustomersQuerySchema = z.object({
  search: z.string().max(100).optional(),
  takeoverOnly: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  needsAttentionOnly: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  page: z.coerce.number().int().min(1).max(1000).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
});

export async function GET(req: Request) {
  const traceId = createTraceId();
  const route = '/api/merchant/customers';
  let tenantId: string | null = null;

  try {
    const auth = await verifyMerchantAuth(req);
    tenantId = auth.tenantId;
    const query = parseQueryParams(req, ListCustomersQuerySchema);
    const repo = getRepository();

    const now = new Date();
    const allMatching = await repo.listCustomers(auth.tenantId, {
      search: query.search,
      takeoverOnly: query.takeoverOnly,
      needsAttentionOnly: query.needsAttentionOnly,
      now,
    });

    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const startIdx = (page - 1) * pageSize;
    const paged = allMatching.slice(startIdx, startIdx + pageSize);

    // Never exposes lineUserId (SDD_SECURITY.md §3.2)
    const data: ListCustomersResponse = {
      customers: paged.map((c) => toCustomerListItemDto(c, now.getTime())),
      total: allMatching.length,
      page,
      pageSize,
    };
    return okResponse(data, traceId, 200);
  } catch (err) {
    return handleRouteError(err, traceId, route, tenantId);
  }
}
