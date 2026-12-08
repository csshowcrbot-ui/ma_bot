import type { ZodType, ZodTypeDef } from 'zod';
import {
  PLAN_QUOTA_DEFAULTS,
  type AiQuotaSummaryDto,
  type BlockedSlotDto,
  type BookingDetailDto,
  type BookingListItemDto,
  type BookingStatus,
  type CustomerListItemDto,
  type LineConfigResponse,
  type ServiceDto,
  type TenantDetailDto,
  type TenantPublicDto,
} from '@contracts/api';
import {
  AppError,
  errorResponse,
  type createTraceId,
} from '@/lib/http/response';
import type {
  AiUsageQuotaRecord,
  BlockedSlotRecord,
  BookingRecord,
  CustomerRecord,
  ServiceRecord,
  TenantLineConfigRecord,
  TenantRecord,
} from '@/lib/db';
import { decryptField } from '@/lib/security/crypto';
import { logStructured } from '@/lib/security/logger';
import { formatLocalDateYmd, formatLocalTimeHm, getLocalDateParts } from '@/lib/booking/slot-engine';
import type { NextResponse } from 'next/server';
import type { ApiErrorResponse } from '@contracts/api';

const WEEKDAY_ZH: Readonly<Record<number, string>> = {
  0: '日',
  1: '一',
  2: '二',
  3: '三',
  4: '四',
  5: '五',
  6: '六',
};

export function buildWebhookUrl(tenantId: string): string {
  const origin = (
    process.env.NEXT_PUBLIC_APP_URL ?? 'https://bookmate.tw'
  ).replace(/\/$/, '');
  return `${origin}/api/webhook/${encodeURIComponent(tenantId)}`;
}

export function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.get('authorization');
  if (!authHeader) {
    return null;
  }
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  return match?.[1]?.trim() || null;
}

/**
 * Parse and validate JSON request body with a Zod schema (whitelist stripping unknown fields).
 */
export async function parseJsonBody<Output, Input = Output>(
  req: Request,
  schema: ZodType<Output, ZodTypeDef, Input>,
): Promise<Output> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new AppError('VALIDATION_ERROR', 400, '請求內容必須為有效的 JSON 格式。');
  }

  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const fieldErrors = parsed.error.issues.map((issue) => ({
      field: issue.path.join('.') || 'body',
      message: issue.message,
    }));
    throw new AppError(
      'VALIDATION_ERROR',
      400,
      fieldErrors[0]?.message ?? '請求欄位驗證失敗，請檢查輸入格式。',
      { fieldErrors },
    );
  }

  return parsed.data;
}

/**
 * Validate URL search params with a Zod schema.
 */
export function parseQueryParams<Output, Input = Output>(
  req: Request,
  schema: ZodType<Output, ZodTypeDef, Input>,
): Output {
  const url = new URL(req.url);
  const raw: Record<string, string> = {};
  url.searchParams.forEach((value, key) => {
    raw[key] = value;
  });

  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const fieldErrors = parsed.error.issues.map((issue) => ({
      field: issue.path.join('.') || 'query',
      message: issue.message,
    }));
    throw new AppError(
      'VALIDATION_ERROR',
      400,
      fieldErrors[0]?.message ?? '查詢參數驗證失敗。',
      { fieldErrors },
    );
  }

  return parsed.data;
}

export function handleRouteError(
  err: unknown,
  traceId: ReturnType<typeof createTraceId>,
  route: string,
  tenantId: string | null = null,
): NextResponse<ApiErrorResponse> {
  if (!(err instanceof AppError)) {
    logStructured({
      level: 'CRITICAL',
      traceId,
      tenantId,
      action: 'API_UNHANDLED_ERROR',
      route,
      errorCode: 'INTERNAL_SERVER_ERROR',
      message: err instanceof Error ? err.message : 'Unknown error',
    });
  }
  return errorResponse(err, traceId);
}

// ============================================================================
// DTO Mappers (Zero PII / Zero Secret Leakage)
// ============================================================================

export function toAiQuotaSummaryDto(quota: AiUsageQuotaRecord): AiQuotaSummaryDto {
  const limit = Math.max(1, quota.quotaLimit);
  const usagePercent = Math.round((quota.usedCount / limit) * 1000) / 10;
  return {
    billingMonth: quota.billingMonth,
    usedCount: quota.usedCount,
    quotaLimit: quota.quotaLimit,
    usagePercent,
    isNearLimit: quota.usedCount / limit >= 0.8,
    isExhausted: quota.usedCount >= quota.quotaLimit,
  };
}

export function toTenantPublicDto(tenant: TenantRecord): TenantPublicDto {
  return {
    id: tenant.id,
    name: tenant.name,
    slug: tenant.slug,
    timezone: tenant.timezone,
    paymentNotice: tenant.paymentNotice,
  };
}

export function toTenantDetailDto(
  tenant: TenantRecord,
  lineConfig: TenantLineConfigRecord | null,
  quota: AiUsageQuotaRecord,
): TenantDetailDto {
  return {
    ...toTenantPublicDto(tenant),
    plan: tenant.plan,
    status: tenant.status,
    maxStaffSlots: tenant.maxStaffSlots,
    reminderEnabled: tenant.reminderEnabled,
    reminderHoursBefore: tenant.reminderHoursBefore,
    faqKnowledge: tenant.faqKnowledge,
    webhookUrl: buildWebhookUrl(tenant.id),
    lineConfigured: Boolean(lineConfig && lineConfig.isActive),
    aiQuota: toAiQuotaSummaryDto(quota),
    createdAt: tenant.createdAt,
    updatedAt: tenant.updatedAt,
  };
}

export function toLineConfigResponse(
  tenantId: string,
  config: TenantLineConfigRecord | null,
): LineConfigResponse {
  if (!config) {
    return {
      configured: false,
      channelId: null,
      liffId: null,
      botUserId: null,
      botDisplayName: null,
      webhookUrl: buildWebhookUrl(tenantId),
      webhookVerifiedAt: null,
      secretConfigured: false,
      tokenMasked: null,
      isActive: false,
    };
  }
  return {
    configured: true,
    channelId: config.channelId,
    liffId: config.liffId,
    botUserId: config.botUserId,
    botDisplayName: config.botDisplayName,
    webhookUrl: buildWebhookUrl(tenantId),
    webhookVerifiedAt: config.webhookVerifiedAt,
    secretConfigured: config.channelSecretEncrypted.length > 0,
    tokenMasked: config.tokenMasked,
    isActive: config.isActive,
  };
}

export function toServiceDto(svc: ServiceRecord): ServiceDto {
  return {
    id: svc.id,
    tenantId: svc.tenantId,
    serviceType: svc.serviceType,
    name: svc.name,
    description: svc.description,
    priceTwd: svc.priceTwd,
    durationMinutes: svc.durationMinutes,
    bufferMinutes: svc.bufferMinutes,
    requiresRemovalOption: svc.requiresRemovalOption,
    sortOrder: svc.sortOrder,
    isActive: svc.isActive,
  };
}

export function toBlockedSlotDto(slot: BlockedSlotRecord): BlockedSlotDto {
  return {
    id: slot.id,
    staffSlotIndex: slot.staffSlotIndex,
    startAt: slot.startAt,
    endAt: slot.endAt,
    reason: slot.reason,
    createdAt: slot.createdAt,
  };
}

export function isHumanTakeoverActive(
  customer: Pick<CustomerRecord, 'humanTakeoverUntil'>,
  nowMs: number = Date.now(),
): boolean {
  return (
    customer.humanTakeoverUntil !== null &&
    Date.parse(customer.humanTakeoverUntil) > nowMs
  );
}

export function toCustomerListItemDto(
  customer: CustomerRecord,
  nowMs: number = Date.now(),
): CustomerListItemDto {
  return {
    id: customer.id,
    displayName: customer.displayName,
    phoneMasked: customer.phoneMasked,
    notes: customer.notes,
    tags: customer.tags,
    humanTakeoverActive: isHumanTakeoverActive(customer, nowMs),
    humanTakeoverUntil: customer.humanTakeoverUntil,
    humanTakeoverReason: customer.humanTakeoverReason,
    needsAttention: customer.needsAttention,
    noShowCount: customer.noShowCount,
    lastMessagePreview: customer.lastMessagePreview,
    lastInteractionAt: customer.lastInteractionAt,
  };
}

export function toBookingListItemDto(
  booking: BookingRecord,
  customer: CustomerRecord | null,
  nowMs: number = Date.now(),
): BookingListItemDto {
  return {
    id: booking.id,
    customerId: booking.customerId,
    customerDisplayName: customer?.displayName ?? '未知顧客',
    customerPhoneMasked: customer?.phoneMasked ?? null,
    customerHumanTakeoverActive: customer
      ? isHumanTakeoverActive(customer, nowMs)
      : false,
    serviceId: booking.serviceId,
    serviceName: booking.serviceNameSnapshot,
    addonSnapshots: booking.addonSnapshots,
    staffSlotIndex: booking.staffSlotIndex,
    startAt: booking.startAt,
    endAt: booking.endAt,
    totalDurationMinutes: booking.totalDurationMinutes,
    priceTwd: booking.priceTwdSnapshot,
    status: booking.status,
    source: booking.source,
    customerNote: booking.customerNote,
    merchantNote: booking.merchantNote,
    confirmedAt: booking.confirmedAt,
    cancelledAt: booking.cancelledAt,
    createdAt: booking.createdAt,
  };
}

export function toBookingDetailDto(
  booking: BookingRecord,
  customer: CustomerRecord | null,
  tenantId: string,
  nowMs: number = Date.now(),
): BookingDetailDto {
  let customerPhone: string | null = null;
  if (customer?.phoneEncrypted) {
    try {
      customerPhone = decryptField(customer.phoneEncrypted, `${tenantId}:phone`);
    } catch {
      customerPhone = customer.phoneMasked;
    }
  }
  return {
    ...toBookingListItemDto(booking, customer, nowMs),
    customerPhone,
  };
}

export function buildEmptyBookingStatusCounts(): Record<BookingStatus, number> {
  return {
    PENDING: 0,
    CONFIRMED: 0,
    RESCHEDULE_REQUESTED: 0,
    CANCELLED: 0,
    COMPLETED: 0,
    NO_SHOW: 0,
  };
}

export function countBookingsByStatus(
  bookings: ReadonlyArray<BookingRecord>,
): Record<BookingStatus, number> {
  const counts = buildEmptyBookingStatusCounts();
  for (const b of bookings) {
    counts[b.status] += 1;
  }
  return counts;
}

export function formatLocalDateTimeLabel(
  iso: string,
  timeZone: string = 'Asia/Taipei',
): string {
  const date = new Date(iso);
  const ymd = formatLocalDateYmd(date, timeZone);
  const hm = formatLocalTimeHm(date, timeZone);
  const parts = getLocalDateParts(date, timeZone);
  const weekday = WEEKDAY_ZH[parts.dayOfWeek] ?? '';
  return `${ymd} (${weekday}) ${hm}`;
}

export function getDefaultQuotaLimitForPlan(plan: TenantRecord['plan']): number {
  return PLAN_QUOTA_DEFAULTS[plan].monthlyAiQuota;
}
