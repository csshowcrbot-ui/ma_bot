import crypto from 'node:crypto';
import { z } from 'zod';
import {
  VALIDATION_CONSTANTS,
  type CreateLiffBookingResponse,
} from '@contracts/api';
import { AppError, createTraceId, okResponse } from '@/lib/http/response';
import { getRepository } from '@/lib/db';
import { verifyLiffIdToken } from '@/lib/line/liff-verify';
import { createBookingAtomic } from '@/lib/booking/booking-service';
import { encryptField } from '@/lib/security/crypto';
import {
  isValidTaiwanPhone,
  maskPhone,
  normalizeTaiwanPhone,
} from '@/lib/security/pii';
import {
  extractBearerToken,
  handleRouteError,
  parseJsonBody,
} from '@/app/api/_lib/helpers';

// Whitelist schema: strips any unknown fields including any spoofed `lineUserId` or `tenantId`.
const CreateLiffBookingSchema = z.object({
  serviceId: z.string().min(1, '請選擇主服務項目。'),
  addonServiceIds: z.array(z.string().min(1)).max(20).optional(),
  startAt: z.string().datetime({ message: '預約時間必須為有效的 ISO-8601 格式。' }),
  phone: z.string().min(1, '請填寫聯絡手機號碼。'),
  displayName: z
    .string()
    .trim()
    .min(VALIDATION_CONSTANTS.DISPLAY_NAME_MIN_LENGTH)
    .max(VALIDATION_CONSTANTS.DISPLAY_NAME_MAX_LENGTH)
    .optional(),
  customerNote: z
    .string()
    .max(VALIDATION_CONSTANTS.CUSTOMER_NOTE_MAX_LENGTH, '備註不可超過 200 字。')
    .optional(),
  idempotencyKey: z.string().min(1, '缺少冪等鍵（idempotencyKey）。').max(128),
});

export async function POST(
  req: Request,
  context: { readonly params: Promise<{ readonly tenantId: string }> },
) {
  const traceId = createTraceId();
  const { tenantId } = await context.params;
  const route = `/api/liff/${tenantId}/bookings`;

  try {
    const repo = getRepository();
    const tenant = await repo.getTenantByIdOrSlug(tenantId);
    if (!tenant) {
      throw new AppError('RESOURCE_NOT_FOUND', 404, '找不到指定的店家。');
    }
    if (tenant.status !== 'ACTIVE' && tenant.status !== 'TRIAL') {
      throw new AppError('FORBIDDEN', 403, '此店家目前暫停線上預約服務。');
    }

    const lineConfig = await repo.getLineConfig(tenant.id);
    const expectedChannelId =
      lineConfig?.channelId ?? process.env.LINE_LIFF_CHANNEL_ID ?? '';
    const idToken = extractBearerToken(req);

    // Strictly trust verified OIDC `sub`; never trust body `lineUserId`
    const identity = await verifyLiffIdToken(idToken, expectedChannelId);

    const body = await parseJsonBody(req, CreateLiffBookingSchema);
    const normalizedPhone = normalizeTaiwanPhone(body.phone);
    if (!isValidTaiwanPhone(normalizedPhone)) {
      throw new AppError(
        'VALIDATION_ERROR',
        400,
        '手機號碼格式不正確，請輸入台灣手機號碼（09XXXXXXXX）。',
        {
          fieldErrors: [
            { field: 'phone', message: '請輸入有效的台灣手機號碼（09 開頭共 10 碼）。' },
          ],
        },
      );
    }

    const nowIso = new Date().toISOString();
    const existingCustomer = await repo.getCustomerByLineUserId(
      tenant.id,
      identity.lineUserId,
    );
    const resolvedDisplayName =
      body.displayName ??
      existingCustomer?.displayName ??
      identity.displayName ??
      'LINE 顧客';

    const customer = await repo.upsertCustomer({
      id: existingCustomer?.id ?? crypto.randomUUID(),
      tenantId: tenant.id,
      lineUserId: identity.lineUserId,
      displayName: resolvedDisplayName,
      phoneEncrypted: encryptField(normalizedPhone, `${tenant.id}:phone`),
      phoneMasked: maskPhone(normalizedPhone),
      notes: existingCustomer?.notes ?? null,
      tags: existingCustomer?.tags ?? [],
      humanTakeoverUntil: existingCustomer?.humanTakeoverUntil ?? null,
      humanTakeoverReason: existingCustomer?.humanTakeoverReason ?? null,
      needsAttention: existingCustomer?.needsAttention ?? false,
      noShowCount: existingCustomer?.noShowCount ?? 0,
      lastMessagePreview: existingCustomer?.lastMessagePreview ?? null,
      lastInteractionAt: nowIso,
      createdAt: existingCustomer?.createdAt ?? nowIso,
      updatedAt: nowIso,
    });

    const result = await createBookingAtomic({
      tenantId: tenant.id,
      customerId: customer.id,
      serviceId: body.serviceId,
      addonServiceIds: body.addonServiceIds,
      startAt: body.startAt,
      source: 'LIFF',
      customerNote: body.customerNote ?? null,
      idempotencyKey: body.idempotencyKey,
      repo,
    });

    const responseData: CreateLiffBookingResponse = {
      bookingId: result.booking.id,
      status: result.booking.status,
      startAt: result.booking.startAt,
      endAt: result.booking.endAt,
      serviceName: result.booking.serviceNameSnapshot,
      addonNames: result.booking.addonSnapshots.map((a) => a.name),
      totalDurationMinutes: result.booking.totalDurationMinutes,
      priceTwd: result.booking.priceTwdSnapshot,
      paymentNotice: result.tenant.paymentNotice,
    };

    return okResponse(responseData, traceId, 201);
  } catch (err) {
    return handleRouteError(err, traceId, route, tenantId);
  }
}
