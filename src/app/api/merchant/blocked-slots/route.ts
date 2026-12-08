import crypto from 'node:crypto';
import { z } from 'zod';
import {
  ACTIVE_BOOKING_STATUSES,
  type CreateBlockedSlotResponse,
  type ListBlockedSlotsResponse,
} from '@contracts/api';
import { AppError, createTraceId, okResponse } from '@/lib/http/response';
import { verifyMerchantAuth } from '@/lib/security/auth';
import { getRepository } from '@/lib/db';
import {
  handleRouteError,
  parseJsonBody,
  parseQueryParams,
  toBlockedSlotDto,
} from '@/app/api/_lib/helpers';

const ListBlockedSlotsQuerySchema = z.object({
  from: z.string().datetime({ message: 'from 必須為有效的 ISO-8601 時間。' }).optional(),
  to: z.string().datetime({ message: 'to 必須為有效的 ISO-8601 時間。' }).optional(),
});

const CreateBlockedSlotSchema = z.object({
  startAt: z.string().datetime({ message: '開始時間必須為有效的 ISO-8601 時間。' }),
  endAt: z.string().datetime({ message: '結束時間必須為有效的 ISO-8601 時間。' }),
  reason: z.string().trim().max(120).nullable().optional(),
  staffSlotIndex: z.number().int().min(1).max(10).nullable().optional(),
});

export async function GET(req: Request) {
  const traceId = createTraceId();
  const route = '/api/merchant/blocked-slots';
  let tenantId: string | null = null;

  try {
    const auth = await verifyMerchantAuth(req);
    tenantId = auth.tenantId;
    const query = parseQueryParams(req, ListBlockedSlotsQuerySchema);
    const repo = getRepository();

    const nowMs = Date.now();
    const fromIso =
      query.from ?? new Date(nowMs - 30 * 86_400_000).toISOString();
    const toIso =
      query.to ?? new Date(nowMs + 90 * 86_400_000).toISOString();

    const records = await repo.listBlockedSlots(auth.tenantId, fromIso, toIso);
    const data: ListBlockedSlotsResponse = {
      slots: records.map(toBlockedSlotDto),
    };
    return okResponse(data, traceId, 200);
  } catch (err) {
    return handleRouteError(err, traceId, route, tenantId);
  }
}

export async function POST(req: Request) {
  const traceId = createTraceId();
  const route = '/api/merchant/blocked-slots';
  let tenantId: string | null = null;

  try {
    const auth = await verifyMerchantAuth(req);
    tenantId = auth.tenantId;
    const body = await parseJsonBody(req, CreateBlockedSlotSchema);

    if (Date.parse(body.endAt) <= Date.parse(body.startAt)) {
      throw new AppError(
        'VALIDATION_ERROR',
        400,
        '封鎖結束時間必須晚於開始時間。',
      );
    }

    const repo = getRepository();
    const tenant = await repo.getTenantById(auth.tenantId);
    if (!tenant) {
      throw new AppError('RESOURCE_NOT_FOUND', 404, '找不到您的店家資料。');
    }

    const staffSlotIndex = body.staffSlotIndex ?? null;
    if (staffSlotIndex !== null && staffSlotIndex > tenant.maxStaffSlots) {
      throw new AppError(
        'VALIDATION_ERROR',
        400,
        `目前方案最多支援 ${tenant.maxStaffSlots} 位設計師時段軌。`,
      );
    }

    const overlappingBookings = await repo.listBookingsInRange(
      auth.tenantId,
      body.startAt,
      body.endAt,
    );
    const overlappingBookingsCount = overlappingBookings.filter(
      (b) =>
        ACTIVE_BOOKING_STATUSES.includes(b.status) &&
        (staffSlotIndex === null || b.staffSlotIndex === staffSlotIndex),
    ).length;

    const created = await repo.createBlockedSlot({
      id: crypto.randomUUID(),
      tenantId: auth.tenantId,
      staffSlotIndex,
      startAt: new Date(body.startAt).toISOString(),
      endAt: new Date(body.endAt).toISOString(),
      reason: body.reason ?? null,
      createdAt: new Date().toISOString(),
    });

    const data: CreateBlockedSlotResponse = {
      slot: toBlockedSlotDto(created),
      overlappingBookingsCount,
    };
    return okResponse(data, traceId, 201);
  } catch (err) {
    return handleRouteError(err, traceId, route, tenantId);
  }
}
