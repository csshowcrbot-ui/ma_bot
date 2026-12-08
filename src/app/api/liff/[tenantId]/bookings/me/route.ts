import { z } from 'zod';
import type { CustomerBookingDto, LiffMyBookingsResponse } from '@contracts/api';
import { AppError, createTraceId, okResponse } from '@/lib/http/response';
import { getRepository } from '@/lib/db';
import { verifyLiffIdToken } from '@/lib/line/liff-verify';
import {
  extractBearerToken,
  handleRouteError,
  parseQueryParams,
} from '@/app/api/_lib/helpers';

const MyBookingsQuerySchema = z.object({
  scope: z.enum(['upcoming', 'past']).optional(),
});

export async function GET(
  req: Request,
  context: { readonly params: Promise<{ readonly tenantId: string }> },
) {
  const traceId = createTraceId();
  const { tenantId } = await context.params;
  const route = `/api/liff/${tenantId}/bookings/me`;

  try {
    const repo = getRepository();
    const tenant = await repo.getTenantByIdOrSlug(tenantId);
    if (!tenant) {
      throw new AppError('RESOURCE_NOT_FOUND', 404, '找不到指定的店家。');
    }

    const lineConfig = await repo.getLineConfig(tenant.id);
    const expectedChannelId =
      lineConfig?.channelId ?? process.env.LINE_LIFF_CHANNEL_ID ?? '';
    const idToken = extractBearerToken(req);

    // Strictly verify LIFF OIDC token and scope bookings to verified `sub`
    const identity = await verifyLiffIdToken(idToken, expectedChannelId);
    const query = parseQueryParams(req, MyBookingsQuerySchema);

    const customer = await repo.getCustomerByLineUserId(
      tenant.id,
      identity.lineUserId,
    );

    if (!customer) {
      const empty: LiffMyBookingsResponse = { bookings: [] };
      return okResponse(empty, traceId, 200);
    }

    const allBookings = await repo.listCustomerBookings(tenant.id, customer.id);
    const nowMs = Date.now();

    const filtered = allBookings.filter((b) => {
      if (query.scope === 'upcoming') {
        return Date.parse(b.startAt) >= nowMs;
      }
      if (query.scope === 'past') {
        return Date.parse(b.startAt) < nowMs;
      }
      return true;
    });

    const bookings: ReadonlyArray<CustomerBookingDto> = filtered.map((b) => ({
      id: b.id,
      serviceName: b.serviceNameSnapshot,
      addonNames: b.addonSnapshots.map((a) => a.name),
      startAt: b.startAt,
      endAt: b.endAt,
      totalDurationMinutes: b.totalDurationMinutes,
      priceTwd: b.priceTwdSnapshot,
      status: b.status,
      paymentNotice: tenant.paymentNotice,
    }));

    const data: LiffMyBookingsResponse = { bookings };
    return okResponse(data, traceId, 200);
  } catch (err) {
    return handleRouteError(err, traceId, route, tenantId);
  }
}
