import { z } from 'zod';
import {
  PLAN_QUOTA_DEFAULTS,
  VALIDATION_CONSTANTS,
  type DashboardMetricsResponse,
} from '@contracts/api';
import { AppError, createTraceId, okResponse } from '@/lib/http/response';
import { verifyMerchantAuth } from '@/lib/security/auth';
import { getRepository } from '@/lib/db';
import {
  formatLocalBillingMonth,
  zonedTimeToUtcMs,
} from '@/lib/booking/slot-engine';
import {
  countBookingsByStatus,
  handleRouteError,
  parseQueryParams,
  toAiQuotaSummaryDto,
} from '@/app/api/_lib/helpers';

const DashboardMetricsQuerySchema = z.object({
  month: z
    .string()
    .regex(
      VALIDATION_CONSTANTS.MONTH_YYYY_MM_REGEX,
      '月份格式須為 YYYY-MM。',
    )
    .optional(),
});

function getMonthRangeUtcIso(
  monthYm: string,
  timeZone: string,
): { readonly fromIso: string; readonly toIso: string } {
  const parts = monthYm.split('-').map(Number);
  const year = parts[0] ?? 2026;
  const month = parts[1] ?? 1;
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;

  const startYmd = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`;
  const nextStartYmd = `${String(nextYear).padStart(4, '0')}-${String(nextMonth).padStart(2, '0')}-01`;

  return {
    fromIso: new Date(zonedTimeToUtcMs(startYmd, '00:00', timeZone)).toISOString(),
    toIso: new Date(zonedTimeToUtcMs(nextStartYmd, '00:00', timeZone)).toISOString(),
  };
}

export async function GET(req: Request) {
  const traceId = createTraceId();
  const route = '/api/merchant/dashboard/metrics';
  let tenantId: string | null = null;

  try {
    const auth = await verifyMerchantAuth(req);
    tenantId = auth.tenantId;
    const query = parseQueryParams(req, DashboardMetricsQuerySchema);
    const repo = getRepository();

    const tenant = await repo.getTenantById(auth.tenantId);
    if (!tenant) {
      throw new AppError('RESOURCE_NOT_FOUND', 404, '找不到您的店家資料。');
    }

    const tz = tenant.timezone || 'Asia/Taipei';
    const month = query.month ?? formatLocalBillingMonth(new Date(), tz);
    const { fromIso, toIso } = getMonthRangeUtcIso(month, tz);

    const [
      aiHandledConversations,
      bookings,
      attentionCustomers,
      quota,
    ] = await Promise.all([
      repo.countTenantAiConversationsInRange(tenant.id, fromIso, toIso),
      repo.listBookingsInRange(tenant.id, fromIso, toIso),
      repo.listCustomers(tenant.id, { needsAttentionOnly: true }),
      repo.getAiQuota(
        tenant.id,
        month,
        PLAN_QUOTA_DEFAULTS[tenant.plan].monthlyAiQuota,
      ),
    ]);

    const countsByStatus = countBookingsByStatus(bookings);
    const totalBookings = bookings.length;
    const aiAssistedBookings = bookings.filter(
      (b) => b.source === 'AI_ASSISTED',
    ).length;
    const manualBookings = bookings.filter((b) => b.source === 'MANUAL').length;
    const confirmedBookings =
      countsByStatus.CONFIRMED + countsByStatus.COMPLETED;
    const confirmRatePercent =
      totalBookings > 0
        ? Math.round((confirmedBookings / totalBookings) * 1000) / 10
        : 0;
    const protectedRevenueTwd = bookings
      .filter((b) => b.status === 'CONFIRMED' || b.status === 'COMPLETED')
      .reduce((sum, b) => sum + b.priceTwdSnapshot, 0);

    const data: DashboardMetricsResponse = {
      month,
      aiHandledConversations,
      estimatedMinutesSaved: Math.round(aiHandledConversations * 1.5 * 10) / 10,
      totalBookings,
      aiAssistedBookings,
      manualBookings,
      confirmedBookings,
      confirmRatePercent,
      protectedRevenueTwd,
      noShowCount: countsByStatus.NO_SHOW,
      pendingRescheduleCount: countsByStatus.RESCHEDULE_REQUESTED,
      needsAttentionCustomerCount: attentionCustomers.length,
      countsByStatus,
      aiQuota: toAiQuotaSummaryDto(quota),
    };

    return okResponse(data, traceId, 200);
  } catch (err) {
    return handleRouteError(err, traceId, route, tenantId);
  }
}
