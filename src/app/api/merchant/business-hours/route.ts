import { z } from 'zod';
import {
  VALIDATION_CONSTANTS,
  type BusinessHourDto,
  type BusinessHoursResponse,
  type DayOfWeek,
  type SlotIntervalMinutes,
} from '@contracts/api';
import { AppError, createTraceId, okResponse } from '@/lib/http/response';
import { verifyMerchantAuth } from '@/lib/security/auth';
import { getRepository } from '@/lib/db';
import { handleRouteError, parseJsonBody } from '@/app/api/_lib/helpers';

const BusinessHourItemSchema = z.object({
  dayOfWeek: z.union([
    z.literal(0),
    z.literal(1),
    z.literal(2),
    z.literal(3),
    z.literal(4),
    z.literal(5),
    z.literal(6),
  ]),
  isClosed: z.boolean(),
  openTime: z
    .string()
    .regex(VALIDATION_CONSTANTS.TIME_HH_MM_REGEX, '開始時間格式須為 HH:mm。'),
  closeTime: z
    .string()
    .regex(VALIDATION_CONSTANTS.TIME_HH_MM_REGEX, '結束時間格式須為 HH:mm。'),
  slotIntervalMinutes: z.union([z.literal(15), z.literal(30), z.literal(60)]),
});

const UpdateBusinessHoursSchema = z.object({
  hours: z.array(BusinessHourItemSchema).length(7, '請提供完整的週日至週六共 7 天營業時間。'),
});

export async function GET(req: Request) {
  const traceId = createTraceId();
  const route = '/api/merchant/business-hours';
  let tenantId: string | null = null;

  try {
    const auth = await verifyMerchantAuth(req);
    tenantId = auth.tenantId;
    const repo = getRepository();

    const hours = await repo.getBusinessHours(auth.tenantId);
    const data: BusinessHoursResponse = { hours };
    return okResponse(data, traceId, 200);
  } catch (err) {
    return handleRouteError(err, traceId, route, tenantId);
  }
}

export async function PUT(req: Request) {
  const traceId = createTraceId();
  const route = '/api/merchant/business-hours';
  let tenantId: string | null = null;

  try {
    const auth = await verifyMerchantAuth(req);
    tenantId = auth.tenantId;
    const body = await parseJsonBody(req, UpdateBusinessHoursSchema);

    const seenDays = new Set<DayOfWeek>();
    for (const h of body.hours) {
      if (seenDays.has(h.dayOfWeek)) {
        throw new AppError('VALIDATION_ERROR', 400, '星期設定不可重複。');
      }
      seenDays.add(h.dayOfWeek);
      if (!h.isClosed && h.closeTime <= h.openTime) {
        throw new AppError(
          'VALIDATION_ERROR',
          400,
          '營業結束時間必須晚於開始時間。',
        );
      }
    }

    const normalized: ReadonlyArray<BusinessHourDto> = body.hours.map((h) => ({
      dayOfWeek: h.dayOfWeek as DayOfWeek,
      isClosed: h.isClosed,
      openTime: h.openTime,
      closeTime: h.closeTime,
      slotIntervalMinutes: h.slotIntervalMinutes as SlotIntervalMinutes,
    }));

    const repo = getRepository();
    const saved = await repo.replaceBusinessHours(auth.tenantId, normalized);
    const data: BusinessHoursResponse = { hours: saved };
    return okResponse(data, traceId, 200);
  } catch (err) {
    return handleRouteError(err, traceId, route, tenantId);
  }
}
