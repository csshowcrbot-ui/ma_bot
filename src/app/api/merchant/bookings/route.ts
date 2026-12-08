import crypto from 'node:crypto';
import { z } from 'zod';
import {
  VALIDATION_CONSTANTS,
  type BookingStatus,
  type ListMerchantBookingsResponse,
} from '@contracts/api';
import { AppError, createTraceId, okResponse } from '@/lib/http/response';
import { verifyMerchantAuth } from '@/lib/security/auth';
import { getRepository, type CustomerRecord } from '@/lib/db';
import { createBookingAtomic } from '@/lib/booking/booking-service';
import { encryptField } from '@/lib/security/crypto';
import {
  isValidTaiwanPhone,
  maskPhone,
  normalizeTaiwanPhone,
} from '@/lib/security/pii';
import {
  countBookingsByStatus,
  handleRouteError,
  parseJsonBody,
  parseQueryParams,
  toBookingDetailDto,
  toBookingListItemDto,
} from '@/app/api/_lib/helpers';

const BookingStatusSchema = z.enum([
  'PENDING',
  'CONFIRMED',
  'RESCHEDULE_REQUESTED',
  'CANCELLED',
  'COMPLETED',
  'NO_SHOW',
]);

const ListBookingsQuerySchema = z.object({
  from: z.string().datetime({ message: 'from 必須為有效的 ISO-8601 時間。' }).optional(),
  to: z.string().datetime({ message: 'to 必須為有效的 ISO-8601 時間。' }).optional(),
  status: BookingStatusSchema.optional(),
});

const CreateManualBookingSchema = z.object({
  serviceId: z.string().min(1, '請選擇主服務項目。'),
  addonServiceIds: z.array(z.string().min(1)).max(20).optional(),
  startAt: z.string().datetime({ message: '預約開始時間必須為有效的 ISO-8601 格式。' }),
  customerId: z.string().min(1).optional(),
  newCustomer: z
    .object({
      displayName: z
        .string()
        .trim()
        .min(VALIDATION_CONSTANTS.DISPLAY_NAME_MIN_LENGTH, '請輸入顧客姓名。')
        .max(VALIDATION_CONSTANTS.DISPLAY_NAME_MAX_LENGTH),
      phone: z.string().trim().nullable().optional(),
    })
    .optional(),
  merchantNote: z.string().max(300).nullable().optional(),
  idempotencyKey: z.string().min(1, '缺少冪等鍵（idempotencyKey）。').max(128),
});

export async function GET(req: Request) {
  const traceId = createTraceId();
  const route = '/api/merchant/bookings';
  let tenantId: string | null = null;

  try {
    const auth = await verifyMerchantAuth(req);
    tenantId = auth.tenantId;
    const query = parseQueryParams(req, ListBookingsQuerySchema);
    const repo = getRepository();

    const nowMs = Date.now();
    const fromIso =
      query.from ?? new Date(nowMs - 30 * 86_400_000).toISOString();
    const toIso =
      query.to ?? new Date(nowMs + 60 * 86_400_000).toISOString();

    const allInRange = await repo.listBookingsInRange(
      auth.tenantId,
      fromIso,
      toIso,
    );
    const countsByStatus = countBookingsByStatus(allInRange);
    const filtered = query.status
      ? allInRange.filter((b) => b.status === (query.status as BookingStatus))
      : allInRange;

    const customerCache = new Map<string, CustomerRecord | null>();
    const items = await Promise.all(
      filtered.map(async (b) => {
        let customer = customerCache.get(b.customerId);
        if (customer === undefined) {
          customer = await repo.getCustomerById(auth.tenantId, b.customerId);
          customerCache.set(b.customerId, customer);
        }
        // Masked phone only in list views (SDD_SECURITY.md §3.2)
        return toBookingListItemDto(b, customer, nowMs);
      }),
    );

    const data: ListMerchantBookingsResponse = {
      bookings: items,
      countsByStatus,
    };
    return okResponse(data, traceId, 200);
  } catch (err) {
    return handleRouteError(err, traceId, route, tenantId);
  }
}

export async function POST(req: Request) {
  const traceId = createTraceId();
  const route = '/api/merchant/bookings';
  let tenantId: string | null = null;

  try {
    const auth = await verifyMerchantAuth(req);
    tenantId = auth.tenantId;
    const body = await parseJsonBody(req, CreateManualBookingSchema);
    const repo = getRepository();

    let customer: CustomerRecord | null = null;

    if (body.customerId) {
      customer = await repo.getCustomerById(auth.tenantId, body.customerId);
      if (!customer) {
        throw new AppError('RESOURCE_NOT_FOUND', 404, '找不到指定的顧客資料。');
      }
    } else if (body.newCustomer) {
      let phoneEncrypted: string | null = null;
      let phoneMaskedValue: string | null = null;
      if (body.newCustomer.phone && body.newCustomer.phone.trim().length > 0) {
        const normalized = normalizeTaiwanPhone(body.newCustomer.phone);
        if (!isValidTaiwanPhone(normalized)) {
          throw new AppError(
            'VALIDATION_ERROR',
            400,
            '顧客手機號碼格式不正確（須為 09XXXXXXXX）。',
          );
        }
        phoneEncrypted = encryptField(normalized, `${auth.tenantId}:phone`);
        phoneMaskedValue = maskPhone(normalized);
      }

      const nowIso = new Date().toISOString();
      customer = await repo.upsertCustomer({
        id: crypto.randomUUID(),
        tenantId: auth.tenantId,
        lineUserId: `MANUAL:${crypto.randomUUID()}`,
        displayName: body.newCustomer.displayName,
        phoneEncrypted,
        phoneMasked: phoneMaskedValue,
        notes: null,
        tags: ['手動建檔'],
        humanTakeoverUntil: null,
        humanTakeoverReason: null,
        needsAttention: false,
        noShowCount: 0,
        lastMessagePreview: null,
        lastInteractionAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    } else {
      throw new AppError(
        'VALIDATION_ERROR',
        400,
        '請指定既有顧客（customerId）或填寫新顧客資訊（newCustomer）。',
      );
    }

    const result = await createBookingAtomic({
      tenantId: auth.tenantId,
      customerId: customer.id,
      serviceId: body.serviceId,
      addonServiceIds: body.addonServiceIds,
      startAt: body.startAt,
      source: 'MANUAL',
      merchantNote: body.merchantNote ?? null,
      idempotencyKey: body.idempotencyKey,
      repo,
    });

    return okResponse(
      toBookingDetailDto(result.booking, customer, auth.tenantId),
      traceId,
      201,
    );
  } catch (err) {
    return handleRouteError(err, traceId, route, tenantId);
  }
}
