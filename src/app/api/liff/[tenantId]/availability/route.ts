import { z } from 'zod';
import { VALIDATION_CONSTANTS } from '@contracts/api';
import { createTraceId, okResponse } from '@/lib/http/response';
import { getRepository } from '@/lib/db';
import { computeAvailableSlots } from '@/lib/booking/slot-engine';
import { handleRouteError, parseQueryParams } from '@/app/api/_lib/helpers';

const AvailabilityQuerySchema = z.object({
  serviceId: z.string().min(1, '請選擇主服務項目。'),
  date: z
    .string()
    .regex(
      VALIDATION_CONSTANTS.DATE_YYYY_MM_DD_REGEX,
      '日期格式錯誤，請使用 YYYY-MM-DD 格式。',
    ),
  addonServiceIds: z.string().optional(),
});

export async function GET(
  req: Request,
  context: { readonly params: Promise<{ readonly tenantId: string }> },
) {
  const traceId = createTraceId();
  const { tenantId } = await context.params;
  const route = `/api/liff/${tenantId}/availability`;

  try {
    const query = parseQueryParams(req, AvailabilityQuerySchema);
    const addonServiceIds = query.addonServiceIds
      ? query.addonServiceIds
          .split(',')
          .map((id) => id.trim())
          .filter((id) => id.length > 0)
      : [];

    const repo = getRepository();
    const availability = await computeAvailableSlots({
      tenantId,
      date: query.date,
      serviceId: query.serviceId,
      addonServiceIds,
      repo,
    });

    return okResponse(availability, traceId, 200);
  } catch (err) {
    return handleRouteError(err, traceId, route, tenantId);
  }
}
