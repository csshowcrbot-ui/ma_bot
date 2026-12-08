/**
 * BookMate AI (美約助手 AI) — Frozen TypeScript API & Domain Contracts
 * Version: v1.0 (Contracts Frozen — TASK-006)
 * Governance: Aligned with ADR-001..005, SDD_SYSTEM.md, SDD_SECURITY.md, SDD_UI.md
 *
 * STRICT RULES:
 * - No `any` types permitted.
 * - Never expose plaintext L4 secrets (Channel Secret, Channel Access Token) in any Response DTO.
 * - Never expose `lineUserId` in Merchant UI DTOs (SDD_SECURITY.md §3.2).
 * - Mask customer phone numbers in list views; full phone only in verified single-booking detail DTO.
 */

// ============================================================================
// 1. Standard API Response Envelopes & Error Codes
// ============================================================================

export type ApiErrorCode =
  | 'VALIDATION_ERROR'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'RESOURCE_NOT_FOUND'
  | 'BOOKING_SLOT_CONFLICT'
  | 'INVALID_STATE_TRANSITION'
  | 'LINE_CONFIG_INVALID'
  | 'RATE_LIMIT_EXCEEDED'
  | 'UPSTREAM_SERVICE_ERROR'
  | 'INTERNAL_SERVER_ERROR';

export interface ApiMeta {
  readonly traceId: string;
}

export interface ApiFieldError {
  readonly field: string;
  readonly message: string;
}

export interface ApiErrorDetails {
  readonly fieldErrors?: ReadonlyArray<ApiFieldError>;
  readonly conflictingBookingLabel?: string;
  readonly retryAfterSeconds?: number;
  readonly diagnosticHint?: string;
}

export interface ApiErrorBody {
  readonly code: ApiErrorCode;
  readonly message: string;
  readonly details: ApiErrorDetails | null;
}

export interface ApiSuccessResponse<T> {
  readonly ok: true;
  readonly data: T;
  readonly meta: ApiMeta;
}

export interface ApiErrorResponse {
  readonly ok: false;
  readonly error: ApiErrorBody;
  readonly meta: ApiMeta;
}

export type ApiResponse<T> = ApiSuccessResponse<T> | ApiErrorResponse;

// ============================================================================
// 2. Canonical Domain Enums, UI Metadata & Validation Constants
// ============================================================================

export type UserRole = 'MERCHANT_OWNER' | 'CUSTOMER' | 'SYS_ADMIN';

export type TenantPlan = 'BASIC' | 'PRO';

export type TenantStatus = 'TRIAL' | 'ACTIVE' | 'SUSPENDED';

/** ADR-003: Single-select main services vs multi-select add-ons */
export type ServiceType = 'MAIN' | 'ADDON';

/** ADR-001: Canonical 6-state booking lifecycle */
export type BookingStatus =
  | 'PENDING'
  | 'CONFIRMED'
  | 'RESCHEDULE_REQUESTED'
  | 'CANCELLED'
  | 'COMPLETED'
  | 'NO_SHOW';

export type BookingSource = 'LIFF' | 'MANUAL' | 'AI_ASSISTED';

export type MessageDirection = 'INBOUND' | 'OUTBOUND';

export type SenderType = 'CUSTOMER' | 'AI' | 'MERCHANT' | 'SYSTEM';

export type DeliveryChannel = 'REPLY' | 'PUSH' | 'NONE';

export type ReminderStatus = 'PENDING' | 'PROCESSING' | 'SENT' | 'SKIPPED' | 'FAILED';

export type AuditLevel = 'INFO' | 'WARN' | 'CRITICAL';

export type AuditStatus = 'SUCCESS' | 'FAILURE' | 'BLOCKED';

export type DataSensitivityLevel = 'L1' | 'L2' | 'L3' | 'L4';

export type SlotIntervalMinutes = 15 | 30 | 60;

export type DayOfWeek = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export const ACTIVE_BOOKING_STATUSES: ReadonlyArray<BookingStatus> = [
  'PENDING',
  'CONFIRMED',
  'RESCHEDULE_REQUESTED',
] as const;

export interface BookingStatusUiMeta {
  readonly label: string;
  readonly bgColor: string;
  readonly fgColor: string;
  readonly borderColor: string;
  readonly occupiesSlot: boolean;
}

export const BOOKING_STATUS_UI_META: Readonly<Record<BookingStatus, BookingStatusUiMeta>> = {
  PENDING: {
    label: '待確認',
    bgColor: '#FEF3C7',
    fgColor: '#B45309',
    borderColor: '#F59E0B',
    occupiesSlot: true,
  },
  CONFIRMED: {
    label: '已確認赴約',
    bgColor: '#DCFCE7',
    fgColor: '#15803D',
    borderColor: '#22C55E',
    occupiesSlot: true,
  },
  RESCHEDULE_REQUESTED: {
    label: '改期申請',
    bgColor: '#FFEDD5',
    fgColor: '#C2410C',
    borderColor: '#F97316',
    occupiesSlot: true,
  },
  CANCELLED: {
    label: '已取消',
    bgColor: '#F3F4F6',
    fgColor: '#6B7280',
    borderColor: '#9CA3AF',
    occupiesSlot: false,
  },
  COMPLETED: {
    label: '已完成',
    bgColor: '#E0F2FE',
    fgColor: '#0369A1',
    borderColor: '#0284C7',
    occupiesSlot: false,
  },
  NO_SHOW: {
    label: '爽約未到',
    bgColor: '#FEE2E2',
    fgColor: '#B91C1C',
    borderColor: '#EF4444',
    occupiesSlot: false,
  },
} as const;

export const VALID_BOOKING_TRANSITIONS: Readonly<Record<BookingStatus, ReadonlyArray<BookingStatus>>> = {
  PENDING: ['CONFIRMED', 'RESCHEDULE_REQUESTED', 'CANCELLED', 'COMPLETED', 'NO_SHOW'],
  CONFIRMED: ['RESCHEDULE_REQUESTED', 'CANCELLED', 'COMPLETED', 'NO_SHOW'],
  RESCHEDULE_REQUESTED: ['CONFIRMED', 'CANCELLED', 'PENDING'],
  CANCELLED: [],
  COMPLETED: [],
  NO_SHOW: [],
} as const;

export interface PlanQuotaConfig {
  readonly maxStaffSlots: 1 | 3;
  readonly monthlyAiQuota: 1500 | 5000;
  readonly priceTwd: 499 | 899;
}

export const PLAN_QUOTA_DEFAULTS: Readonly<Record<TenantPlan, PlanQuotaConfig>> = {
  BASIC: {
    maxStaffSlots: 1,
    monthlyAiQuota: 1500,
    priceTwd: 499,
  },
  PRO: {
    maxStaffSlots: 3,
    monthlyAiQuota: 5000,
    priceTwd: 899,
  },
} as const;

/** ADR-004: Unified form validation & security guard constants */
export const VALIDATION_CONSTANTS = {
  TW_PHONE_REGEX: /^09\d{8}$/,
  EMAIL_REGEX: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
  /** ADR-004: Aligned to SDD_SECURITY.md high standard (min 10 chars, letter + digit) */
  PASSWORD_MIN_LENGTH: 10,
  PASSWORD_MAX_LENGTH: 64,
  PASSWORD_REGEX: /^(?=.*[A-Za-z])(?=.*\d)\S{10,64}$/,
  TENANT_NAME_MIN_LENGTH: 2,
  TENANT_NAME_MAX_LENGTH: 40,
  SERVICE_NAME_MIN_LENGTH: 1,
  SERVICE_NAME_MAX_LENGTH: 40,
  SERVICE_DESCRIPTION_MAX_LENGTH: 100,
  SERVICE_PRICE_MIN: 0,
  SERVICE_PRICE_MAX: 99999,
  SERVICE_DURATION_MIN: 15,
  SERVICE_DURATION_MAX: 480,
  SERVICE_DURATION_STEP: 15,
  BUFFER_MINUTES_MIN: 0,
  BUFFER_MINUTES_MAX: 120,
  REMINDER_HOURS_MIN: 1,
  REMINDER_HOURS_MAX: 72,
  DISPLAY_NAME_MIN_LENGTH: 1,
  DISPLAY_NAME_MAX_LENGTH: 50,
  CUSTOMER_NOTE_MAX_LENGTH: 200,
  FAQ_KNOWLEDGE_MAX_LENGTH: 3000,
  LINE_CHANNEL_ID_REGEX: /^\d{5,20}$/,
  LINE_CREDENTIAL_MIN_LENGTH: 20,
  DATE_YYYY_MM_DD_REGEX: /^\d{4}-\d{2}-\d{2}$/,
  MONTH_YYYY_MM_REGEX: /^\d{4}-\d{2}$/,
  TIME_HH_MM_REGEX: /^([01]\d|2[0-3]):[0-5]\d$/,
  AI_INPUT_MAX_CHARS: 500,
  AI_REPLY_MAX_CHARS: 400,
  AI_HISTORY_MAX_MESSAGES: 6,
  AI_CUSTOMER_RATE_LIMIT_PER_MIN: 5,
  AI_CUSTOMER_RATE_LIMIT_PER_DAY: 30,
  AI_TENANT_BURST_PER_MIN: 30,
  WEBHOOK_REPLAY_WINDOW_MS: 300_000,
  HUMAN_TAKEOVER_DEFAULT_HOURS: 24,
} as const;

export const API_ROUTES = {
  WEBHOOK: '/api/webhook/[tenantId]',
  LIFF_SERVICES: '/api/liff/[tenantId]/services',
  LIFF_AVAILABILITY: '/api/liff/[tenantId]/availability',
  LIFF_BOOKINGS: '/api/liff/[tenantId]/bookings',
  LIFF_MY_BOOKINGS: '/api/liff/[tenantId]/bookings/me',
  MERCHANT_TENANT: '/api/merchant/tenant',
  MERCHANT_LINE_CONFIG: '/api/merchant/line-config',
  MERCHANT_LINE_CONFIG_TEST: '/api/merchant/line-config/test',
  MERCHANT_SERVICES: '/api/merchant/services',
  MERCHANT_SERVICE_DETAIL: '/api/merchant/services/[serviceId]',
  MERCHANT_BUSINESS_HOURS: '/api/merchant/business-hours',
  MERCHANT_BLOCKED_SLOTS: '/api/merchant/blocked-slots',
  MERCHANT_BLOCKED_SLOT_DETAIL: '/api/merchant/blocked-slots/[slotId]',
  MERCHANT_BOOKINGS: '/api/merchant/bookings',
  MERCHANT_BOOKING_DETAIL: '/api/merchant/bookings/[bookingId]',
  MERCHANT_CUSTOMERS: '/api/merchant/customers',
  MERCHANT_CUSTOMER_TAKEOVER: '/api/merchant/customers/[customerId]/takeover',
  MERCHANT_DASHBOARD_METRICS: '/api/merchant/dashboard/metrics',
  CRON_REMINDERS: '/api/cron/reminders',
  ADMIN_TENANTS: '/api/admin/tenants',
  ADMIN_TENANT_PLAN: '/api/admin/tenants/[tenantId]/plan',
} as const;

// ============================================================================
// 3. Domain Entity DTOs
// ============================================================================

export interface AiQuotaSummaryDto {
  readonly billingMonth: string; // YYYY-MM
  readonly usedCount: number;
  readonly quotaLimit: number;
  readonly usagePercent: number;
  readonly isNearLimit: boolean; // >= 80%
  readonly isExhausted: boolean; // >= 100%
}

export interface TenantPublicDto {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly timezone: string;
  readonly paymentNotice: string | null;
}

export interface TenantDetailDto extends TenantPublicDto {
  readonly plan: TenantPlan;
  readonly status: TenantStatus;
  readonly maxStaffSlots: number;
  readonly reminderEnabled: boolean;
  readonly reminderHoursBefore: number;
  readonly faqKnowledge: string | null;
  readonly webhookUrl: string;
  readonly lineConfigured: boolean;
  readonly aiQuota: AiQuotaSummaryDto;
  readonly createdAt: string; // ISO-8601 UTC
  readonly updatedAt: string; // ISO-8601 UTC
}

/**
 * SDD_SECURITY.md §2.3: Never includes plaintext channelSecret or channelAccessToken.
 */
export interface LineConfigResponse {
  readonly configured: boolean;
  readonly channelId: string | null;
  readonly liffId: string | null;
  readonly botUserId: string | null;
  readonly botDisplayName: string | null;
  readonly webhookUrl: string;
  readonly webhookVerifiedAt: string | null;
  readonly secretConfigured: boolean;
  readonly tokenMasked: string | null; // e.g. "****7a9f"
  readonly isActive: boolean;
}

export interface ServiceDto {
  readonly id: string;
  readonly tenantId: string;
  readonly serviceType: ServiceType;
  readonly name: string;
  readonly description: string | null;
  readonly priceTwd: number;
  readonly durationMinutes: number;
  readonly bufferMinutes: number;
  readonly requiresRemovalOption: boolean;
  readonly sortOrder: number;
  readonly isActive: boolean;
}

export interface BusinessHourDto {
  readonly dayOfWeek: DayOfWeek;
  readonly isClosed: boolean;
  readonly openTime: string; // HH:mm
  readonly closeTime: string; // HH:mm
  readonly slotIntervalMinutes: SlotIntervalMinutes;
}

export interface BlockedSlotDto {
  readonly id: string;
  readonly staffSlotIndex: number | null;
  readonly startAt: string; // ISO-8601 UTC
  readonly endAt: string; // ISO-8601 UTC
  readonly reason: string | null;
  readonly createdAt: string;
}

export interface BookingAddonSnapshotDto {
  readonly serviceId: string;
  readonly name: string;
  readonly priceTwd: number;
  readonly durationMinutes: number;
}

/**
 * Booking list item for Merchant Calendar (phone is masked per SDD_SECURITY.md §3.2).
 */
export interface BookingListItemDto {
  readonly id: string;
  readonly customerId: string;
  readonly customerDisplayName: string;
  readonly customerPhoneMasked: string | null;
  readonly customerHumanTakeoverActive: boolean;
  readonly serviceId: string;
  readonly serviceName: string;
  readonly addonSnapshots: ReadonlyArray<BookingAddonSnapshotDto>;
  readonly staffSlotIndex: number;
  readonly startAt: string; // ISO-8601 UTC
  readonly endAt: string; // ISO-8601 UTC
  readonly totalDurationMinutes: number;
  readonly priceTwd: number;
  readonly status: BookingStatus;
  readonly source: BookingSource;
  readonly customerNote: string | null;
  readonly merchantNote: string | null;
  readonly confirmedAt: string | null;
  readonly cancelledAt: string | null;
  readonly createdAt: string;
}

/**
 * Single booking detail for verified MERCHANT_OWNER only (may include decrypted phone).
 */
export interface BookingDetailDto extends BookingListItemDto {
  readonly customerPhone: string | null;
}

/**
 * Customer-facing booking summary (LIFF /bookings/me — never exposes merchantNote).
 */
export interface CustomerBookingDto {
  readonly id: string;
  readonly serviceName: string;
  readonly addonNames: ReadonlyArray<string>;
  readonly startAt: string;
  readonly endAt: string;
  readonly totalDurationMinutes: number;
  readonly priceTwd: number;
  readonly status: BookingStatus;
  readonly paymentNotice: string | null;
}

/**
 * Merchant customer list item (never exposes lineUserId per SDD_SECURITY.md §3.2).
 */
export interface CustomerListItemDto {
  readonly id: string;
  readonly displayName: string;
  readonly phoneMasked: string | null;
  readonly notes: string | null;
  readonly tags: ReadonlyArray<string>;
  readonly humanTakeoverActive: boolean;
  readonly humanTakeoverUntil: string | null;
  readonly humanTakeoverReason: string | null;
  readonly needsAttention: boolean;
  readonly noShowCount: number;
  readonly lastMessagePreview: string | null;
  readonly lastInteractionAt: string | null;
}

export interface AuditLogEntryDto {
  readonly id: string;
  readonly tenantId: string | null;
  readonly level: AuditLevel;
  readonly actorUserId: string | null;
  readonly actorRole: UserRole | 'SYSTEM';
  readonly action: string;
  readonly status: AuditStatus;
  readonly resourceType: string;
  readonly resourceId: string | null;
  readonly sensitivityLevel: DataSensitivityLevel;
  readonly requestId: string | null;
  readonly httpMethod: string | null;
  readonly endpoint: string | null;
  readonly details: Readonly<Record<string, string | number | boolean | null>>;
  readonly createdAt: string;
}

// ============================================================================
// 4. LINE Webhook API Contracts (/api/webhook/[tenantId])
// ============================================================================

export type LinePostbackAction =
  | 'confirm_booking'
  | 'request_change'
  | 'request_reschedule'
  | 'cancel_booking'
  | 'keep_booking';

export interface LinePostbackPayload {
  readonly action: LinePostbackAction;
  readonly bookingId: string;
}

export interface LineWebhookSource {
  readonly type: 'user' | 'group' | 'room';
  readonly userId?: string;
}

export interface LineDeliveryContext {
  readonly isRedelivery: boolean;
}

export interface LineTextMessagePayload {
  readonly id: string;
  readonly type: 'text';
  readonly text: string;
}

export interface LineNonTextMessagePayload {
  readonly id: string;
  readonly type: 'image' | 'video' | 'audio' | 'file' | 'location' | 'sticker';
}

export type LineWebhookEvent =
  | {
      readonly type: 'message';
      readonly webhookEventId: string;
      readonly timestamp: number;
      readonly replyToken: string;
      readonly source: LineWebhookSource;
      readonly deliveryContext?: LineDeliveryContext;
      readonly message: LineTextMessagePayload | LineNonTextMessagePayload;
    }
  | {
      readonly type: 'postback';
      readonly webhookEventId: string;
      readonly timestamp: number;
      readonly replyToken: string;
      readonly source: LineWebhookSource;
      readonly deliveryContext?: LineDeliveryContext;
      readonly postback: { readonly data: string };
    }
  | {
      readonly type: 'follow' | 'unfollow';
      readonly webhookEventId: string;
      readonly timestamp: number;
      readonly replyToken?: string;
      readonly source: LineWebhookSource;
      readonly deliveryContext?: LineDeliveryContext;
    };

export interface LineWebhookRequestBody {
  readonly destination?: string;
  readonly events: ReadonlyArray<LineWebhookEvent>;
}

export interface WebhookProcessResult {
  readonly received: number;
  readonly processed: number;
  readonly deduplicated: number;
  readonly ignored: number;
}

// ============================================================================
// 5. LIFF Consumer API Contracts (/api/liff/[tenantId]/*)
// ============================================================================

/** GET /api/liff/[tenantId]/services */
export interface LiffServicesResponse {
  readonly tenant: TenantPublicDto;
  readonly mainServices: ReadonlyArray<ServiceDto>;
  readonly addonServices: ReadonlyArray<ServiceDto>;
}

/** GET /api/liff/[tenantId]/availability */
export interface LiffAvailabilityQuery {
  readonly serviceId: string;
  readonly date: string; // YYYY-MM-DD in tenant timezone
  readonly addonServiceIds?: string; // comma-separated UUIDs
}

export interface AvailableSlotDto {
  readonly startAt: string; // ISO-8601 UTC
  readonly endAt: string; // ISO-8601 UTC
  readonly localLabel: string; // e.g. "14:00"
  readonly available: true;
}

export interface LiffAvailabilityResponse {
  readonly date: string;
  readonly timezone: string;
  readonly totalDurationMinutes: number;
  readonly totalPriceTwd: number;
  readonly slots: ReadonlyArray<AvailableSlotDto>;
  readonly nextAvailableDate: string | null; // YYYY-MM-DD hint for Empty state
}

/** POST /api/liff/[tenantId]/bookings (Auth: Bearer <LIFF_ID_TOKEN>) */
export interface CreateLiffBookingRequest {
  readonly serviceId: string;
  readonly addonServiceIds?: ReadonlyArray<string>;
  readonly startAt: string; // ISO-8601 UTC
  readonly displayName: string;
  readonly phone: string; // normalized to 09XXXXXXXX
  readonly customerNote?: string;
  readonly idempotencyKey: string;
}

export interface CreateLiffBookingResponse {
  readonly bookingId: string;
  readonly status: BookingStatus;
  readonly startAt: string;
  readonly endAt: string;
  readonly serviceName: string;
  readonly addonNames: ReadonlyArray<string>;
  readonly totalDurationMinutes: number;
  readonly priceTwd: number;
  readonly paymentNotice: string | null;
}

/** GET /api/liff/[tenantId]/bookings/me (Auth: Bearer <LIFF_ID_TOKEN>) */
export interface LiffMyBookingsQuery {
  readonly scope?: 'upcoming' | 'past';
}

export interface LiffMyBookingsResponse {
  readonly bookings: ReadonlyArray<CustomerBookingDto>;
}

// ============================================================================
// 6. Merchant Admin API Contracts (/api/merchant/*)
// ============================================================================

/** PATCH /api/merchant/tenant */
export interface UpdateMerchantTenantRequest {
  readonly name?: string;
  readonly reminderEnabled?: boolean;
  readonly reminderHoursBefore?: number;
  readonly paymentNotice?: string | null;
  readonly faqKnowledge?: string | null;
}

/** PUT /api/merchant/line-config */
export interface UpsertLineConfigRequest {
  readonly channelId: string;
  readonly channelSecret: string;
  readonly channelAccessToken: string;
  readonly liffId?: string | null;
}

export interface UpsertLineConfigResponse {
  readonly configured: true;
  readonly webhookUrl: string;
  readonly tokenMasked: string;
}

/** POST /api/merchant/line-config/test */
export interface TestLineConfigRequest {
  readonly channelId?: string;
  readonly channelSecret?: string;
  readonly channelAccessToken?: string;
}

export interface TestLineConfigResponse {
  readonly verified: boolean;
  readonly botUserId: string;
  readonly botDisplayName: string;
  readonly webhookMatched: boolean;
  readonly webhookUrl: string;
}

/** GET / POST / PATCH / DELETE /api/merchant/services */
export interface ListServicesQuery {
  readonly includeInactive?: boolean;
}

export interface ListServicesResponse {
  readonly services: ReadonlyArray<ServiceDto>;
}

export interface CreateServiceRequest {
  readonly serviceType: ServiceType;
  readonly name: string;
  readonly description?: string | null;
  readonly priceTwd: number;
  readonly durationMinutes: number;
  readonly bufferMinutes?: number;
  readonly requiresRemovalOption?: boolean;
  readonly sortOrder?: number;
}

export interface UpdateServiceRequest {
  readonly serviceType?: ServiceType;
  readonly name?: string;
  readonly description?: string | null;
  readonly priceTwd?: number;
  readonly durationMinutes?: number;
  readonly bufferMinutes?: number;
  readonly requiresRemovalOption?: boolean;
  readonly sortOrder?: number;
  readonly isActive?: boolean;
}

export interface DeleteServiceResponse {
  readonly deleted: true;
  readonly softDeleted: boolean;
}

/** GET / PUT /api/merchant/business-hours */
export interface BusinessHoursResponse {
  readonly hours: ReadonlyArray<BusinessHourDto>;
}

export interface UpdateBusinessHoursRequest {
  readonly hours: ReadonlyArray<BusinessHourDto>;
}

/** GET / POST / DELETE /api/merchant/blocked-slots */
export interface ListBlockedSlotsQuery {
  readonly from: string; // ISO-8601 UTC
  readonly to: string; // ISO-8601 UTC
}

export interface ListBlockedSlotsResponse {
  readonly slots: ReadonlyArray<BlockedSlotDto>;
}

export interface CreateBlockedSlotRequest {
  readonly startAt: string; // ISO-8601 UTC
  readonly endAt: string; // ISO-8601 UTC
  readonly reason?: string | null;
  readonly staffSlotIndex?: number | null;
}

export interface CreateBlockedSlotResponse {
  readonly slot: BlockedSlotDto;
  readonly overlappingBookingsCount: number;
}

export interface DeleteBlockedSlotResponse {
  readonly deleted: true;
}

/** GET / POST / PATCH /api/merchant/bookings */
export interface ListMerchantBookingsQuery {
  readonly from: string; // ISO-8601 UTC
  readonly to: string; // ISO-8601 UTC
  readonly status?: BookingStatus;
}

export interface ListMerchantBookingsResponse {
  readonly bookings: ReadonlyArray<BookingListItemDto>;
  readonly countsByStatus: Readonly<Record<BookingStatus, number>>;
}

export interface ManualCustomerInput {
  readonly displayName: string;
  readonly phone?: string | null;
}

export interface CreateManualBookingRequest {
  readonly serviceId: string;
  readonly addonServiceIds?: ReadonlyArray<string>;
  readonly startAt: string; // ISO-8601 UTC
  readonly customerId?: string;
  readonly newCustomer?: ManualCustomerInput;
  readonly merchantNote?: string | null;
  readonly idempotencyKey: string;
}

export interface UpdateMerchantBookingRequest {
  readonly status?: BookingStatus;
  readonly startAt?: string; // ISO-8601 UTC (reschedule)
  readonly merchantNote?: string | null;
  readonly notifyCustomer?: boolean;
}

/** GET /api/merchant/customers & POST /takeover */
export interface ListCustomersQuery {
  readonly search?: string;
  readonly takeoverOnly?: boolean;
  readonly needsAttentionOnly?: boolean;
  readonly page?: number;
  readonly pageSize?: number;
}

export interface ListCustomersResponse {
  readonly customers: ReadonlyArray<CustomerListItemDto>;
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

export interface ToggleTakeoverRequest {
  readonly mode: 'ENABLE' | 'DISABLE';
  readonly durationHours?: number; // default 24
  readonly reason?: string | null;
}

export interface ToggleTakeoverResponse {
  readonly customerId: string;
  readonly humanTakeoverActive: boolean;
  readonly humanTakeoverUntil: string | null;
  readonly humanTakeoverReason: string | null;
}

/** GET /api/merchant/dashboard/metrics */
export interface DashboardMetricsQuery {
  readonly month?: string; // YYYY-MM
}

export interface DashboardMetricsResponse {
  readonly month: string;
  readonly aiHandledConversations: number;
  readonly estimatedMinutesSaved: number; // aiHandledConversations * 1.5
  readonly totalBookings: number;
  readonly aiAssistedBookings: number;
  readonly manualBookings: number;
  readonly confirmedBookings: number;
  readonly confirmRatePercent: number;
  readonly protectedRevenueTwd: number;
  readonly noShowCount: number;
  readonly pendingRescheduleCount: number;
  readonly needsAttentionCustomerCount: number;
  readonly countsByStatus: Readonly<Record<BookingStatus, number>>;
  readonly aiQuota: AiQuotaSummaryDto;
}

// ============================================================================
// 7. Cron & Platform Admin API Contracts (/api/cron/*, /api/admin/*)
// ============================================================================

/** POST /api/cron/reminders (Auth: Bearer <CRON_SECRET>) */
export interface CronRemindersResponse {
  readonly claimed: number;
  readonly sent: number;
  readonly skipped: number;
  readonly failed: number;
}

/** GET /api/admin/tenants (Auth: SYS_ADMIN JWT) */
export interface AdminTenantOverviewDto {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly plan: TenantPlan;
  readonly status: TenantStatus;
  readonly maxStaffSlots: number;
  readonly lineConfigured: boolean;
  readonly aiQuota: AiQuotaSummaryDto;
  readonly totalInputTokens: number;
  readonly totalOutputTokens: number;
  readonly createdAt: string;
}

export interface AdminListTenantsResponse {
  readonly tenants: ReadonlyArray<AdminTenantOverviewDto>;
  readonly total: number;
}

/** PATCH /api/admin/tenants/[tenantId]/plan (Auth: SYS_ADMIN JWT) */
export interface AdminUpdateTenantPlanRequest {
  readonly plan?: TenantPlan;
  readonly status?: TenantStatus;
  readonly customQuotaLimit?: number;
}

export interface AdminUpdateTenantPlanResponse {
  readonly id: string;
  readonly plan: TenantPlan;
  readonly status: TenantStatus;
  readonly maxStaffSlots: number;
  readonly monthlyQuotaLimit: number;
}

// ============================================================================
// 8. AI Orchestrator Structured Output & Tool Contracts
// ============================================================================

export type AiIntent =
  | 'CHECK_AVAILABILITY'
  | 'ASK_PRICE'
  | 'FAQ'
  | 'BOOKING_GUIDE'
  | 'NEEDS_HUMAN'
  | 'OUT_OF_SCOPE';

export type AiToolName =
  | 'get_services_and_prices'
  | 'check_available_slots'
  | 'get_customer_upcoming_bookings'
  | 'request_human_takeover';

export interface AiSuggestedSlot {
  readonly startAt: string; // ISO-8601 UTC
  readonly endAt: string; // ISO-8601 UTC
  readonly localLabel: string; // e.g. "週六 12/12 14:00"
}

/**
 * Validated by Zod after LLM Structured Output response (SDD_SECURITY.md §4.2).
 * Suggested slots must be intersected against backend SlotEngine ground truth.
 */
export interface AiStructuredOutput {
  readonly intent: AiIntent;
  readonly replyText: string; // max 400 chars
  readonly suggestedSlots: ReadonlyArray<AiSuggestedSlot>;
  readonly showLiffCard: boolean;
  readonly recommendedServiceIds: ReadonlyArray<string>;
  readonly recommendedDate: string | null; // YYYY-MM-DD
  readonly escalationReason: string | null;
}
