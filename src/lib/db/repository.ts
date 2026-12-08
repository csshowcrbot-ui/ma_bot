import crypto from 'node:crypto';
import {
  ACTIVE_BOOKING_STATUSES,
  PLAN_QUOTA_DEFAULTS,
  type AuditLogEntryDto,
  type BookingAddonSnapshotDto,
  type BookingSource,
  type BookingStatus,
  type BusinessHourDto,
  type DayOfWeek,
  type DeliveryChannel,
  type MessageDirection,
  type ReminderStatus,
  type SenderType,
  type ServiceType,
  type SlotIntervalMinutes,
  type TenantPlan,
  type TenantStatus,
} from '@contracts/api';
import { AppError } from '@/lib/http/response';
import { encryptField } from '@/lib/security/crypto';
import { maskPhone } from '@/lib/security/pii';
import type { AuditLogWriter } from '@/lib/security/logger';

export const DEMO_TENANT_ID = '00000000-0000-4000-8000-000000000001';
export const DEMO_TENANT_SLUG = 'demo-salon';
export const DEMO_OWNER_USER_ID = '00000000-0000-4000-8000-000000000099';

// ============================================================================
// Internal Storage Entity Records
// ============================================================================

export interface TenantRecord {
  readonly id: string;
  readonly ownerUserId: string;
  readonly name: string;
  readonly slug: string;
  readonly timezone: string;
  readonly plan: TenantPlan;
  readonly status: TenantStatus;
  readonly maxStaffSlots: number;
  readonly reminderEnabled: boolean;
  readonly reminderHoursBefore: number;
  readonly paymentNotice: string | null;
  readonly faqKnowledge: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface TenantLineConfigRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly channelId: string;
  readonly liffId: string | null;
  readonly channelSecretEncrypted: string;
  readonly channelAccessTokenEncrypted: string;
  readonly tokenMasked: string | null;
  readonly botUserId: string | null;
  readonly botDisplayName: string | null;
  readonly webhookVerifiedAt: string | null;
  readonly isActive: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ServiceRecord {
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
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface BlockedSlotRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly staffSlotIndex: number | null;
  readonly startAt: string;
  readonly endAt: string;
  readonly reason: string | null;
  readonly createdAt: string;
}

export interface CustomerRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly lineUserId: string;
  readonly displayName: string;
  readonly phoneEncrypted: string | null;
  readonly phoneMasked: string | null;
  readonly notes: string | null;
  readonly tags: ReadonlyArray<string>;
  readonly humanTakeoverUntil: string | null;
  readonly humanTakeoverReason: string | null;
  readonly needsAttention: boolean;
  readonly noShowCount: number;
  readonly lastMessagePreview: string | null;
  readonly lastInteractionAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface BookingRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly customerId: string;
  readonly serviceId: string;
  readonly addonServiceIds: ReadonlyArray<string>;
  readonly addonSnapshots: ReadonlyArray<BookingAddonSnapshotDto>;
  readonly staffSlotIndex: number;
  readonly startAt: string;
  readonly endAt: string;
  readonly totalDurationMinutes: number;
  readonly status: BookingStatus;
  readonly source: BookingSource;
  readonly serviceNameSnapshot: string;
  readonly priceTwdSnapshot: number;
  readonly customerNote: string | null;
  readonly merchantNote: string | null;
  readonly idempotencyKey: string | null;
  readonly confirmedAt: string | null;
  readonly cancelledAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ConversationLogRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly customerId: string;
  readonly lineEventId: string | null;
  readonly direction: MessageDirection;
  readonly senderType: SenderType;
  readonly deliveryChannel: DeliveryChannel;
  readonly contentRedacted: string;
  readonly aiIntent: string | null;
  readonly toolCallsJson: Readonly<Record<string, unknown>> | null;
  readonly tokenInput: number;
  readonly tokenOutput: number;
  readonly latencyMs: number | null;
  readonly createdAt: string;
}

export interface ReminderJobRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly bookingId: string;
  readonly reminderType: string;
  readonly scheduledAt: string;
  readonly status: ReminderStatus;
  readonly retryCount: number;
  readonly lastError: string | null;
  readonly sentAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AiUsageQuotaRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly billingMonth: string; // YYYY-MM
  readonly quotaLimit: number;
  readonly usedCount: number;
  readonly totalInputTokens: number;
  readonly totalOutputTokens: number;
  readonly alert80SentAt: string | null;
  readonly alert100SentAt: string | null;
  readonly updatedAt: string;
}

export interface QuotaAcquireResult {
  readonly acquired: boolean;
  readonly usedCount: number;
  readonly quotaLimit: number;
  readonly hit80Threshold: boolean;
  readonly hit100Threshold: boolean;
}

// ============================================================================
// Repository Interface (ADR-005)
// ============================================================================

export interface BookMateRepository extends AuditLogWriter {
  // Tenants
  getTenantById(tenantId: string): Promise<TenantRecord | null>;
  getTenantByIdOrSlug(idOrSlug: string): Promise<TenantRecord | null>;
  listAllTenants(): Promise<ReadonlyArray<TenantRecord>>;
  createTenant(tenant: TenantRecord): Promise<TenantRecord>;
  updateTenant(
    tenantId: string,
    patch: Partial<
      Pick<
        TenantRecord,
        | 'name'
        | 'plan'
        | 'status'
        | 'maxStaffSlots'
        | 'reminderEnabled'
        | 'reminderHoursBefore'
        | 'paymentNotice'
        | 'faqKnowledge'
      >
    >,
  ): Promise<TenantRecord | null>;

  // LINE Config
  getLineConfig(tenantId: string): Promise<TenantLineConfigRecord | null>;
  upsertLineConfig(config: TenantLineConfigRecord): Promise<TenantLineConfigRecord>;
  markWebhookVerified(tenantId: string, verifiedAt: string): Promise<void>;

  // Services
  listServices(
    tenantId: string,
    options?: { readonly includeInactive?: boolean },
  ): Promise<ReadonlyArray<ServiceRecord>>;
  getServiceById(
    tenantId: string,
    serviceId: string,
  ): Promise<ServiceRecord | null>;
  createService(service: ServiceRecord): Promise<ServiceRecord>;
  updateService(
    tenantId: string,
    serviceId: string,
    patch: Partial<
      Pick<
        ServiceRecord,
        | 'serviceType'
        | 'name'
        | 'description'
        | 'priceTwd'
        | 'durationMinutes'
        | 'bufferMinutes'
        | 'requiresRemovalOption'
        | 'sortOrder'
        | 'isActive'
      >
    >,
  ): Promise<ServiceRecord | null>;
  deleteService(
    tenantId: string,
    serviceId: string,
  ): Promise<{ readonly deleted: boolean; readonly softDeleted: boolean }>;

  // Business Hours
  getBusinessHours(tenantId: string): Promise<ReadonlyArray<BusinessHourDto>>;
  replaceBusinessHours(
    tenantId: string,
    hours: ReadonlyArray<BusinessHourDto>,
  ): Promise<ReadonlyArray<BusinessHourDto>>;

  // Blocked Slots
  listBlockedSlots(
    tenantId: string,
    fromIso: string,
    toIso: string,
  ): Promise<ReadonlyArray<BlockedSlotRecord>>;
  createBlockedSlot(slot: BlockedSlotRecord): Promise<BlockedSlotRecord>;
  deleteBlockedSlot(tenantId: string, slotId: string): Promise<boolean>;

  // Customers
  getCustomerById(
    tenantId: string,
    customerId: string,
  ): Promise<CustomerRecord | null>;
  getCustomerByLineUserId(
    tenantId: string,
    lineUserId: string,
  ): Promise<CustomerRecord | null>;
  listCustomers(
    tenantId: string,
    options?: {
      readonly search?: string;
      readonly takeoverOnly?: boolean;
      readonly needsAttentionOnly?: boolean;
      readonly now?: Date;
    },
  ): Promise<ReadonlyArray<CustomerRecord>>;
  upsertCustomer(customer: CustomerRecord): Promise<CustomerRecord>;
  updateCustomer(
    tenantId: string,
    customerId: string,
    patch: Partial<
      Pick<
        CustomerRecord,
        | 'displayName'
        | 'phoneEncrypted'
        | 'phoneMasked'
        | 'notes'
        | 'tags'
        | 'humanTakeoverUntil'
        | 'humanTakeoverReason'
        | 'needsAttention'
        | 'noShowCount'
        | 'lastMessagePreview'
        | 'lastInteractionAt'
      >
    >,
  ): Promise<CustomerRecord | null>;

  // Bookings (with atomic overlap guard)
  getBookingById(
    tenantId: string,
    bookingId: string,
  ): Promise<BookingRecord | null>;
  findBookingByIdempotencyKey(
    tenantId: string,
    idempotencyKey: string,
  ): Promise<BookingRecord | null>;
  listBookingsInRange(
    tenantId: string,
    fromIso: string,
    toIso: string,
    status?: BookingStatus,
  ): Promise<ReadonlyArray<BookingRecord>>;
  listCustomerBookings(
    tenantId: string,
    customerId: string,
  ): Promise<ReadonlyArray<BookingRecord>>;
  insertBookingAtomic(booking: BookingRecord): Promise<BookingRecord>;
  updateBookingAtomic(
    tenantId: string,
    bookingId: string,
    patch: Partial<
      Pick<
        BookingRecord,
        | 'status'
        | 'startAt'
        | 'endAt'
        | 'staffSlotIndex'
        | 'merchantNote'
        | 'confirmedAt'
        | 'cancelledAt'
      >
    >,
    checkOverlap?: boolean,
  ): Promise<BookingRecord | null>;

  // Conversation Logs & Rate Limiting
  appendConversationLog(log: ConversationLogRecord): Promise<ConversationLogRecord>;
  listRecentConversationLogs(
    tenantId: string,
    customerId: string,
    limit: number,
    sinceIso?: string,
  ): Promise<ReadonlyArray<ConversationLogRecord>>;
  countCustomerInboundMessagesSince(
    tenantId: string,
    customerId: string,
    sinceIso: string,
  ): Promise<number>;
  countCustomerPushMessagesSince(
    tenantId: string,
    customerId: string,
    sinceIso: string,
  ): Promise<number>;
  countTenantAiConversationsInRange(
    tenantId: string,
    fromIso: string,
    toIso: string,
  ): Promise<number>;

  // Webhook Event Deduplication (processed_webhook_events)
  claimWebhookEvent(
    tenantId: string,
    webhookEventId: string,
    ttlMs?: number,
    nowMs?: number,
  ): Promise<boolean>;

  // Reminder Jobs
  upsertReminderJob(job: ReminderJobRecord): Promise<ReminderJobRecord>;
  skipPendingRemindersForBooking(
    tenantId: string,
    bookingId: string,
  ): Promise<number>;
  claimDueReminders(
    nowIso: string,
    limit: number,
  ): Promise<ReadonlyArray<ReminderJobRecord>>;
  updateReminderJob(
    tenantId: string,
    jobId: string,
    patch: Partial<
      Pick<
        ReminderJobRecord,
        'status' | 'retryCount' | 'lastError' | 'sentAt' | 'scheduledAt'
      >
    >,
  ): Promise<ReminderJobRecord | null>;
  listReminderJobsForBooking(
    tenantId: string,
    bookingId: string,
  ): Promise<ReadonlyArray<ReminderJobRecord>>;

  // AI Usage Quotas
  getAiQuota(
    tenantId: string,
    billingMonth: string,
    defaultQuotaLimit?: number,
  ): Promise<AiUsageQuotaRecord>;
  tryAcquireAiQuota(
    tenantId: string,
    billingMonth: string,
    quotaLimit: number,
  ): Promise<QuotaAcquireResult>;
  releaseAiQuota(tenantId: string, billingMonth: string): Promise<void>;
  recordAiTokens(
    tenantId: string,
    billingMonth: string,
    quotaLimit: number,
    inputTokens: number,
    outputTokens: number,
  ): Promise<void>;
  setAiQuotaLimit(
    tenantId: string,
    billingMonth: string,
    quotaLimit: number,
  ): Promise<AiUsageQuotaRecord>;

  // Audit Logs (Append-Only — NO update or delete methods!)
  appendAuditLog(entry: AuditLogEntryDto): Promise<void>;
  listAuditLogs(
    tenantId: string | null,
    limit?: number,
  ): Promise<ReadonlyArray<AuditLogEntryDto>>;
}

// ============================================================================
// Helper Functions
// ============================================================================

function intervalsOverlap(
  aStartIso: string,
  aEndIso: string,
  bStartIso: string,
  bEndIso: string,
): boolean {
  const aStart = Date.parse(aStartIso);
  const aEnd = Date.parse(aEndIso);
  const bStart = Date.parse(bStartIso);
  const bEnd = Date.parse(bEndIso);
  return aStart < bEnd && bStart < aEnd;
}

function isActiveBookingStatus(status: BookingStatus): boolean {
  return ACTIVE_BOOKING_STATUSES.includes(status);
}

function createDefaultBusinessHours(): ReadonlyArray<BusinessHourDto> {
  const days: ReadonlyArray<DayOfWeek> = [0, 1, 2, 3, 4, 5, 6];
  return days.map((dayOfWeek) => ({
    dayOfWeek,
    isClosed: dayOfWeek === 0, // Sunday closed
    openTime: '10:00',
    closeTime: '20:00',
    slotIntervalMinutes: 30 as SlotIntervalMinutes,
  }));
}

function formatIsoAtTaipeiHour(dayOffset: number, hour: number, minute: number = 0): string {
  const now = new Date();
  // Convert current date to Taipei YYYY-MM-DD
  const taipeiNow = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  taipeiNow.setUTCDate(taipeiNow.getUTCDate() + dayOffset);
  const year = taipeiNow.getUTCFullYear();
  const month = taipeiNow.getUTCMonth();
  const day = taipeiNow.getUTCDate();
  // Taipei is UTC+8
  const utcMs = Date.UTC(year, month, day, hour - 8, minute, 0, 0);
  return new Date(utcMs).toISOString();
}

// ============================================================================
// In-Memory Repository Implementation (ADR-005)
// ============================================================================

export class InMemoryRepository implements BookMateRepository {
  private readonly tenants = new Map<string, TenantRecord>();
  private readonly lineConfigs = new Map<string, TenantLineConfigRecord>();
  private readonly services = new Map<string, ServiceRecord>();
  private readonly businessHours = new Map<string, ReadonlyArray<BusinessHourDto>>();
  private readonly blockedSlots = new Map<string, BlockedSlotRecord>();
  private readonly customers = new Map<string, CustomerRecord>();
  private readonly bookings = new Map<string, BookingRecord>();
  private readonly conversationLogs: ConversationLogRecord[] = [];
  private readonly processedWebhookEvents = new Map<string, number>(); // key -> expiresAtMs
  private readonly reminderJobs = new Map<string, ReminderJobRecord>();
  private readonly aiQuotas = new Map<string, AiUsageQuotaRecord>();
  private readonly auditLogs: AuditLogEntryDto[] = [];

  constructor(options?: { readonly seedDemoData?: boolean }) {
    if (options?.seedDemoData !== false) {
      this.seedDemoSalon();
    }
  }

  private seedDemoSalon(): void {
    const nowIso = new Date().toISOString();
    const tenantId = DEMO_TENANT_ID;

    const demoTenant: TenantRecord = {
      id: tenantId,
      ownerUserId: DEMO_OWNER_USER_ID,
      name: '柔霧美甲工作室 Demo Salon',
      slug: DEMO_TENANT_SLUG,
      timezone: 'Asia/Taipei',
      plan: 'BASIC',
      status: 'ACTIVE',
      maxStaffSlots: PLAN_QUOTA_DEFAULTS.BASIC.maxStaffSlots,
      reminderEnabled: true,
      reminderHoursBefore: 24,
      paymentNotice: '現場現金 / LINE Pay 付款，預約保留 10 分鐘，改期請提前 24 小時告知。',
      faqKnowledge:
        '地址：台北市大安區忠孝東路四段 123 號 3 樓（捷運忠孝復興站 4 號出口步行 3 分鐘）。本店採全預約制，若有他店凝膠需卸甲請務必於預約時加選卸甲項目。',
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    this.tenants.set(tenantId, demoTenant);
    this.businessHours.set(tenantId, createDefaultBusinessHours());

    // Services: 3 MAIN + 3 ADDON
    const mainGelId = '00000000-0000-4000-8000-000000000101';
    const mainCatEyeId = '00000000-0000-4000-8000-000000000102';
    const mainCareId = '00000000-0000-4000-8000-000000000103';
    const addonOwnRemovalId = '00000000-0000-4000-8000-000000000201';
    const addonOtherRemovalId = '00000000-0000-4000-8000-000000000202';
    const addonExtensionId = '00000000-0000-4000-8000-000000000203';

    const seedServices: ReadonlyArray<ServiceRecord> = [
      {
        id: mainGelId,
        tenantId,
        serviceType: 'MAIN',
        name: '單色凝膠美甲',
        description: '含基礎甘皮修整、建構加厚與 2 色內跳色',
        priceTwd: 1000,
        durationMinutes: 90,
        bufferMinutes: 15,
        requiresRemovalOption: true,
        sortOrder: 1,
        isActive: true,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      {
        id: mainCatEyeId,
        tenantId,
        serviceType: 'MAIN',
        name: '晶石貓眼 / 柔霧漸層',
        description: '日系熱門質感款式，含基礎保養與建構',
        priceTwd: 1380,
        durationMinutes: 120,
        bufferMinutes: 15,
        requiresRemovalOption: true,
        sortOrder: 2,
        isActive: true,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      {
        id: mainCareId,
        tenantId,
        serviceType: 'MAIN',
        name: '手部深層基礎保養',
        description: '指緣修護、角質護理與保濕精華導入',
        priceTwd: 680,
        durationMinutes: 60,
        bufferMinutes: 10,
        requiresRemovalOption: false,
        sortOrder: 3,
        isActive: true,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      {
        id: addonOwnRemovalId,
        tenantId,
        serviceType: 'ADDON',
        name: '本店卸甲重做',
        description: '溫和卸除本店既有凝膠',
        priceTwd: 200,
        durationMinutes: 30,
        bufferMinutes: 0,
        requiresRemovalOption: false,
        sortOrder: 10,
        isActive: true,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      {
        id: addonOtherRemovalId,
        tenantId,
        serviceType: 'ADDON',
        name: '他店卸甲重做',
        description: '溫和卸除他店凝膠並修整甲面',
        priceTwd: 300,
        durationMinutes: 30,
        bufferMinutes: 0,
        requiresRemovalOption: false,
        sortOrder: 11,
        isActive: true,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      {
        id: addonExtensionId,
        tenantId,
        serviceType: 'ADDON',
        name: '單指延甲修補',
        description: '斷甲補救或單指塑形延甲',
        priceTwd: 150,
        durationMinutes: 15,
        bufferMinutes: 0,
        requiresRemovalOption: false,
        sortOrder: 12,
        isActive: true,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    ];
    for (const svc of seedServices) {
      this.services.set(svc.id, svc);
    }

    // Seed Customers
    const cust1Id = '00000000-0000-4000-8000-000000000301';
    const cust2Id = '00000000-0000-4000-8000-000000000302';
    const cust3Id = '00000000-0000-4000-8000-000000000303';

    const seedCustomers: ReadonlyArray<CustomerRecord> = [
      {
        id: cust1Id,
        tenantId,
        lineUserId: 'Udemo000000000000000000000000001',
        displayName: '林小晴',
        phoneEncrypted: encryptField('0912345678', `${tenantId}:phone`),
        phoneMasked: maskPhone('0912345678'),
        notes: '偏好奶茶色與溫柔漸層，指甲偏薄',
        tags: ['熟客'],
        humanTakeoverUntil: null,
        humanTakeoverReason: null,
        needsAttention: false,
        noShowCount: 0,
        lastMessagePreview: '請問明天下午還有空檔嗎？',
        lastInteractionAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      {
        id: cust2Id,
        tenantId,
        lineUserId: 'Udemo000000000000000000000000002',
        displayName: '陳雅婷',
        phoneEncrypted: encryptField('0928765432', `${tenantId}:phone`),
        phoneMasked: maskPhone('0928765432'),
        notes: '喜歡晶石貓眼',
        tags: ['新客'],
        humanTakeoverUntil: null,
        humanTakeoverReason: null,
        needsAttention: false,
        noShowCount: 0,
        lastMessagePreview: '已確認明天準時赴約！',
        lastInteractionAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      {
        id: cust3Id,
        tenantId,
        lineUserId: 'Udemo000000000000000000000000003',
        displayName: '張柔安',
        phoneEncrypted: encryptField('0935111222', `${tenantId}:phone`),
        phoneMasked: maskPhone('0935111222'),
        notes: '想詢問客製化手繪婚禮款式報價',
        tags: ['需報價'],
        humanTakeoverUntil: new Date(Date.now() + 20 * 60 * 60 * 1000).toISOString(),
        humanTakeoverReason: '顧客詢問客製化婚禮手繪款式報價，需老師親自報價',
        needsAttention: true,
        noShowCount: 0,
        lastMessagePreview: '老師您好，請問可以傳圖客製婚禮款嗎？',
        lastInteractionAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    ];
    for (const c of seedCustomers) {
      this.customers.set(c.id, c);
    }

    // Seed Bookings (Today & Tomorrow)
    const booking1Id = '00000000-0000-4000-8000-000000000401';
    const booking2Id = '00000000-0000-4000-8000-000000000402';
    const booking3Id = '00000000-0000-4000-8000-000000000403';

    const seedBookings: ReadonlyArray<BookingRecord> = [
      {
        id: booking1Id,
        tenantId,
        customerId: cust1Id,
        serviceId: mainGelId,
        addonServiceIds: [addonOtherRemovalId],
        addonSnapshots: [
          {
            serviceId: addonOtherRemovalId,
            name: '他店卸甲重做',
            priceTwd: 300,
            durationMinutes: 30,
          },
        ],
        staffSlotIndex: 1,
        startAt: formatIsoAtTaipeiHour(0, 14, 0),
        endAt: formatIsoAtTaipeiHour(0, 16, 15),
        totalDurationMinutes: 120,
        status: 'CONFIRMED',
        source: 'LIFF',
        serviceNameSnapshot: '單色凝膠美甲',
        priceTwdSnapshot: 1300,
        customerNote: '想做柔霧奶茶色',
        merchantNote: null,
        idempotencyKey: 'seed-booking-1',
        confirmedAt: nowIso,
        cancelledAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      {
        id: booking2Id,
        tenantId,
        customerId: cust2Id,
        serviceId: mainCatEyeId,
        addonServiceIds: [],
        addonSnapshots: [],
        staffSlotIndex: 1,
        startAt: formatIsoAtTaipeiHour(1, 11, 0),
        endAt: formatIsoAtTaipeiHour(1, 13, 15),
        totalDurationMinutes: 120,
        status: 'PENDING',
        source: 'AI_ASSISTED',
        serviceNameSnapshot: '晶石貓眼 / 柔霧漸層',
        priceTwdSnapshot: 1380,
        customerNote: null,
        merchantNote: null,
        idempotencyKey: 'seed-booking-2',
        confirmedAt: null,
        cancelledAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      {
        id: booking3Id,
        tenantId,
        customerId: cust3Id,
        serviceId: mainCareId,
        addonServiceIds: [],
        addonSnapshots: [],
        staffSlotIndex: 1,
        startAt: formatIsoAtTaipeiHour(1, 15, 0),
        endAt: formatIsoAtTaipeiHour(1, 16, 10),
        totalDurationMinutes: 60,
        status: 'RESCHEDULE_REQUESTED',
        source: 'MANUAL',
        serviceNameSnapshot: '手部深層基礎保養',
        priceTwdSnapshot: 680,
        customerNote: '想改晚一點到 17:00',
        merchantNote: '待確認新時段',
        idempotencyKey: 'seed-booking-3',
        confirmedAt: null,
        cancelledAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    ];
    for (const b of seedBookings) {
      this.bookings.set(b.id, b);
    }

    // Seed Conversation Logs
    this.conversationLogs.push(
      {
        id: crypto.randomUUID(),
        tenantId,
        customerId: cust1Id,
        lineEventId: 'seed-evt-1',
        direction: 'INBOUND',
        senderType: 'CUSTOMER',
        deliveryChannel: 'NONE',
        contentRedacted: '請問單色凝膠多少錢？明天下午有空嗎？',
        aiIntent: null,
        toolCallsJson: null,
        tokenInput: 0,
        tokenOutput: 0,
        latencyMs: null,
        createdAt: nowIso,
      },
      {
        id: crypto.randomUUID(),
        tenantId,
        customerId: cust1Id,
        lineEventId: null,
        direction: 'OUTBOUND',
        senderType: 'AI',
        deliveryChannel: 'REPLY',
        contentRedacted: '單色凝膠美甲 NT$1,000（90 分鐘），已為您查詢近期可預約時段，請點擊下方卡片直接預約！',
        aiIntent: 'CHECK_AVAILABILITY',
        toolCallsJson: { tools: ['get_services_and_prices', 'check_available_slots'] },
        tokenInput: 420,
        tokenOutput: 85,
        latencyMs: 650,
        createdAt: nowIso,
      },
    );

    // Seed Reminder Job for tomorrow's PENDING booking
    const reminderId = '00000000-0000-4000-8000-000000000501';
    this.reminderJobs.set(reminderId, {
      id: reminderId,
      tenantId,
      bookingId: booking2Id,
      reminderType: 'PRE_VISIT_24H',
      scheduledAt: new Date(
        Date.parse(formatIsoAtTaipeiHour(1, 11, 0)) - 24 * 60 * 60 * 1000,
      ).toISOString(),
      status: 'PENDING',
      retryCount: 0,
      lastError: null,
      sentAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
  }

  // ---- Tenants ----

  async getTenantById(tenantId: string): Promise<TenantRecord | null> {
    return this.tenants.get(tenantId) ?? null;
  }

  async getTenantByIdOrSlug(idOrSlug: string): Promise<TenantRecord | null> {
    const direct = this.tenants.get(idOrSlug);
    if (direct) {
      return direct;
    }
    for (const tenant of this.tenants.values()) {
      if (tenant.slug === idOrSlug) {
        return tenant;
      }
    }
    return null;
  }

  async listAllTenants(): Promise<ReadonlyArray<TenantRecord>> {
    return Array.from(this.tenants.values()).sort((a, b) =>
      a.createdAt.localeCompare(b.createdAt),
    );
  }

  async createTenant(tenant: TenantRecord): Promise<TenantRecord> {
    this.tenants.set(tenant.id, tenant);
    if (!this.businessHours.has(tenant.id)) {
      this.businessHours.set(tenant.id, createDefaultBusinessHours());
    }
    return tenant;
  }

  async updateTenant(
    tenantId: string,
    patch: Partial<
      Pick<
        TenantRecord,
        | 'name'
        | 'plan'
        | 'status'
        | 'maxStaffSlots'
        | 'reminderEnabled'
        | 'reminderHoursBefore'
        | 'paymentNotice'
        | 'faqKnowledge'
      >
    >,
  ): Promise<TenantRecord | null> {
    const existing = this.tenants.get(tenantId);
    if (!existing) {
      return null;
    }
    const updated: TenantRecord = {
      ...existing,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    this.tenants.set(tenantId, updated);
    return updated;
  }

  // ---- LINE Config ----

  async getLineConfig(tenantId: string): Promise<TenantLineConfigRecord | null> {
    return this.lineConfigs.get(tenantId) ?? null;
  }

  async upsertLineConfig(
    config: TenantLineConfigRecord,
  ): Promise<TenantLineConfigRecord> {
    this.lineConfigs.set(config.tenantId, config);
    return config;
  }

  async markWebhookVerified(tenantId: string, verifiedAt: string): Promise<void> {
    const existing = this.lineConfigs.get(tenantId);
    if (!existing) {
      return;
    }
    this.lineConfigs.set(tenantId, {
      ...existing,
      webhookVerifiedAt: verifiedAt,
      updatedAt: verifiedAt,
    });
  }

  // ---- Services ----

  async listServices(
    tenantId: string,
    options?: { readonly includeInactive?: boolean },
  ): Promise<ReadonlyArray<ServiceRecord>> {
    const includeInactive = options?.includeInactive ?? false;
    return Array.from(this.services.values())
      .filter(
        (s) =>
          s.tenantId === tenantId && (includeInactive || s.isActive),
      )
      .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
  }

  async getServiceById(
    tenantId: string,
    serviceId: string,
  ): Promise<ServiceRecord | null> {
    const svc = this.services.get(serviceId);
    if (!svc || svc.tenantId !== tenantId) {
      return null;
    }
    return svc;
  }

  async createService(service: ServiceRecord): Promise<ServiceRecord> {
    this.services.set(service.id, service);
    return service;
  }

  async updateService(
    tenantId: string,
    serviceId: string,
    patch: Partial<
      Pick<
        ServiceRecord,
        | 'serviceType'
        | 'name'
        | 'description'
        | 'priceTwd'
        | 'durationMinutes'
        | 'bufferMinutes'
        | 'requiresRemovalOption'
        | 'sortOrder'
        | 'isActive'
      >
    >,
  ): Promise<ServiceRecord | null> {
    const existing = this.services.get(serviceId);
    if (!existing || existing.tenantId !== tenantId) {
      return null;
    }
    const updated: ServiceRecord = {
      ...existing,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    this.services.set(serviceId, updated);
    return updated;
  }

  async deleteService(
    tenantId: string,
    serviceId: string,
  ): Promise<{ readonly deleted: boolean; readonly softDeleted: boolean }> {
    const existing = this.services.get(serviceId);
    if (!existing || existing.tenantId !== tenantId) {
      return { deleted: false, softDeleted: false };
    }
    const hasBookings = Array.from(this.bookings.values()).some(
      (b) =>
        b.tenantId === tenantId &&
        (b.serviceId === serviceId || b.addonServiceIds.includes(serviceId)),
    );
    if (hasBookings) {
      this.services.set(serviceId, {
        ...existing,
        isActive: false,
        updatedAt: new Date().toISOString(),
      });
      return { deleted: true, softDeleted: true };
    }
    this.services.delete(serviceId);
    return { deleted: true, softDeleted: false };
  }

  // ---- Business Hours ----

  async getBusinessHours(
    tenantId: string,
  ): Promise<ReadonlyArray<BusinessHourDto>> {
    const existing = this.businessHours.get(tenantId);
    if (existing) {
      return [...existing].sort((a, b) => a.dayOfWeek - b.dayOfWeek);
    }
    return createDefaultBusinessHours();
  }

  async replaceBusinessHours(
    tenantId: string,
    hours: ReadonlyArray<BusinessHourDto>,
  ): Promise<ReadonlyArray<BusinessHourDto>> {
    const sorted = [...hours].sort((a, b) => a.dayOfWeek - b.dayOfWeek);
    this.businessHours.set(tenantId, sorted);
    return sorted;
  }

  // ---- Blocked Slots ----

  async listBlockedSlots(
    tenantId: string,
    fromIso: string,
    toIso: string,
  ): Promise<ReadonlyArray<BlockedSlotRecord>> {
    return Array.from(this.blockedSlots.values())
      .filter(
        (slot) =>
          slot.tenantId === tenantId &&
          intervalsOverlap(slot.startAt, slot.endAt, fromIso, toIso),
      )
      .sort((a, b) => a.startAt.localeCompare(b.startAt));
  }

  async createBlockedSlot(slot: BlockedSlotRecord): Promise<BlockedSlotRecord> {
    this.blockedSlots.set(slot.id, slot);
    return slot;
  }

  async deleteBlockedSlot(tenantId: string, slotId: string): Promise<boolean> {
    const existing = this.blockedSlots.get(slotId);
    if (!existing || existing.tenantId !== tenantId) {
      return false;
    }
    return this.blockedSlots.delete(slotId);
  }

  // ---- Customers ----

  async getCustomerById(
    tenantId: string,
    customerId: string,
  ): Promise<CustomerRecord | null> {
    const c = this.customers.get(customerId);
    if (!c || c.tenantId !== tenantId) {
      return null;
    }
    return c;
  }

  async getCustomerByLineUserId(
    tenantId: string,
    lineUserId: string,
  ): Promise<CustomerRecord | null> {
    for (const c of this.customers.values()) {
      if (c.tenantId === tenantId && c.lineUserId === lineUserId) {
        return c;
      }
    }
    return null;
  }

  async listCustomers(
    tenantId: string,
    options?: {
      readonly search?: string;
      readonly takeoverOnly?: boolean;
      readonly needsAttentionOnly?: boolean;
      readonly now?: Date;
    },
  ): Promise<ReadonlyArray<CustomerRecord>> {
    const nowMs = (options?.now ?? new Date()).getTime();
    const searchLower = options?.search?.trim().toLowerCase();

    return Array.from(this.customers.values())
      .filter((c) => {
        if (c.tenantId !== tenantId) {
          return false;
        }
        if (options?.takeoverOnly) {
          const active =
            c.humanTakeoverUntil !== null &&
            Date.parse(c.humanTakeoverUntil) > nowMs;
          if (!active) {
            return false;
          }
        }
        if (options?.needsAttentionOnly && !c.needsAttention) {
          return false;
        }
        if (searchLower && searchLower.length > 0) {
          const hay = `${c.displayName} ${c.phoneMasked ?? ''} ${c.notes ?? ''} ${c.tags.join(' ')}`.toLowerCase();
          if (!hay.includes(searchLower)) {
            return false;
          }
        }
        return true;
      })
      .sort((a, b) => {
        if (a.needsAttention !== b.needsAttention) {
          return a.needsAttention ? -1 : 1;
        }
        const aTime = a.lastInteractionAt ?? a.updatedAt;
        const bTime = b.lastInteractionAt ?? b.updatedAt;
        return bTime.localeCompare(aTime);
      });
  }

  async upsertCustomer(customer: CustomerRecord): Promise<CustomerRecord> {
    const existing = await this.getCustomerByLineUserId(
      customer.tenantId,
      customer.lineUserId,
    );
    if (existing) {
      const merged: CustomerRecord = {
        ...existing,
        displayName: customer.displayName || existing.displayName,
        phoneEncrypted: customer.phoneEncrypted ?? existing.phoneEncrypted,
        phoneMasked: customer.phoneMasked ?? existing.phoneMasked,
        notes: customer.notes ?? existing.notes,
        updatedAt: new Date().toISOString(),
      };
      this.customers.set(existing.id, merged);
      return merged;
    }
    this.customers.set(customer.id, customer);
    return customer;
  }

  async updateCustomer(
    tenantId: string,
    customerId: string,
    patch: Partial<
      Pick<
        CustomerRecord,
        | 'displayName'
        | 'phoneEncrypted'
        | 'phoneMasked'
        | 'notes'
        | 'tags'
        | 'humanTakeoverUntil'
        | 'humanTakeoverReason'
        | 'needsAttention'
        | 'noShowCount'
        | 'lastMessagePreview'
        | 'lastInteractionAt'
      >
    >,
  ): Promise<CustomerRecord | null> {
    const existing = this.customers.get(customerId);
    if (!existing || existing.tenantId !== tenantId) {
      return null;
    }
    const updated: CustomerRecord = {
      ...existing,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    this.customers.set(customerId, updated);
    return updated;
  }

  // ---- Bookings ----

  async getBookingById(
    tenantId: string,
    bookingId: string,
  ): Promise<BookingRecord | null> {
    const b = this.bookings.get(bookingId);
    if (!b || b.tenantId !== tenantId) {
      return null;
    }
    return b;
  }

  async findBookingByIdempotencyKey(
    tenantId: string,
    idempotencyKey: string,
  ): Promise<BookingRecord | null> {
    for (const b of this.bookings.values()) {
      if (b.tenantId === tenantId && b.idempotencyKey === idempotencyKey) {
        return b;
      }
    }
    return null;
  }

  async listBookingsInRange(
    tenantId: string,
    fromIso: string,
    toIso: string,
    status?: BookingStatus,
  ): Promise<ReadonlyArray<BookingRecord>> {
    return Array.from(this.bookings.values())
      .filter((b) => {
        if (b.tenantId !== tenantId) {
          return false;
        }
        if (status && b.status !== status) {
          return false;
        }
        return intervalsOverlap(b.startAt, b.endAt, fromIso, toIso);
      })
      .sort((a, b) => a.startAt.localeCompare(b.startAt));
  }

  async listCustomerBookings(
    tenantId: string,
    customerId: string,
  ): Promise<ReadonlyArray<BookingRecord>> {
    return Array.from(this.bookings.values())
      .filter((b) => b.tenantId === tenantId && b.customerId === customerId)
      .sort((a, b) => a.startAt.localeCompare(b.startAt));
  }

  private assertNoOverlap(
    tenantId: string,
    staffSlotIndex: number,
    startAt: string,
    endAt: string,
    excludeBookingId?: string,
  ): void {
    for (const existing of this.bookings.values()) {
      if (existing.tenantId !== tenantId) {
        continue;
      }
      if (excludeBookingId && existing.id === excludeBookingId) {
        continue;
      }
      if (!isActiveBookingStatus(existing.status)) {
        continue;
      }
      if (existing.staffSlotIndex !== staffSlotIndex) {
        continue;
      }
      if (intervalsOverlap(existing.startAt, existing.endAt, startAt, endAt)) {
        throw new AppError(
          'BOOKING_SLOT_CONFLICT',
          409,
          '此時段剛剛已被預約，請選擇其他可用時段。',
        );
      }
    }
  }

  async insertBookingAtomic(booking: BookingRecord): Promise<BookingRecord> {
    if (booking.idempotencyKey) {
      const existing = await this.findBookingByIdempotencyKey(
        booking.tenantId,
        booking.idempotencyKey,
      );
      if (existing) {
        return existing;
      }
    }

    if (isActiveBookingStatus(booking.status)) {
      this.assertNoOverlap(
        booking.tenantId,
        booking.staffSlotIndex,
        booking.startAt,
        booking.endAt,
      );
    }

    this.bookings.set(booking.id, booking);
    return booking;
  }

  async updateBookingAtomic(
    tenantId: string,
    bookingId: string,
    patch: Partial<
      Pick<
        BookingRecord,
        | 'status'
        | 'startAt'
        | 'endAt'
        | 'staffSlotIndex'
        | 'merchantNote'
        | 'confirmedAt'
        | 'cancelledAt'
      >
    >,
    checkOverlap: boolean = false,
  ): Promise<BookingRecord | null> {
    const existing = this.bookings.get(bookingId);
    if (!existing || existing.tenantId !== tenantId) {
      return null;
    }

    const updated: BookingRecord = {
      ...existing,
      ...patch,
      updatedAt: new Date().toISOString(),
    };

    if (checkOverlap && isActiveBookingStatus(updated.status)) {
      this.assertNoOverlap(
        tenantId,
        updated.staffSlotIndex,
        updated.startAt,
        updated.endAt,
        bookingId,
      );
    }

    this.bookings.set(bookingId, updated);
    return updated;
  }

  // ---- Conversation Logs ----

  async appendConversationLog(
    log: ConversationLogRecord,
  ): Promise<ConversationLogRecord> {
    this.conversationLogs.push(log);
    return log;
  }

  async listRecentConversationLogs(
    tenantId: string,
    customerId: string,
    limit: number,
    sinceIso?: string,
  ): Promise<ReadonlyArray<ConversationLogRecord>> {
    const sinceMs = sinceIso ? Date.parse(sinceIso) : 0;
    const filtered = this.conversationLogs.filter(
      (l) =>
        l.tenantId === tenantId &&
        l.customerId === customerId &&
        Date.parse(l.createdAt) >= sinceMs,
    );
    return filtered.slice(-limit);
  }

  async countCustomerInboundMessagesSince(
    tenantId: string,
    customerId: string,
    sinceIso: string,
  ): Promise<number> {
    const sinceMs = Date.parse(sinceIso);
    let count = 0;
    for (const l of this.conversationLogs) {
      if (
        l.tenantId === tenantId &&
        l.customerId === customerId &&
        l.direction === 'INBOUND' &&
        Date.parse(l.createdAt) >= sinceMs
      ) {
        count += 1;
      }
    }
    return count;
  }

  async countCustomerPushMessagesSince(
    tenantId: string,
    customerId: string,
    sinceIso: string,
  ): Promise<number> {
    const sinceMs = Date.parse(sinceIso);
    let count = 0;
    for (const l of this.conversationLogs) {
      if (
        l.tenantId === tenantId &&
        l.customerId === customerId &&
        l.direction === 'OUTBOUND' &&
        l.deliveryChannel === 'PUSH' &&
        Date.parse(l.createdAt) >= sinceMs
      ) {
        count += 1;
      }
    }
    return count;
  }

  async countTenantAiConversationsInRange(
    tenantId: string,
    fromIso: string,
    toIso: string,
  ): Promise<number> {
    const fromMs = Date.parse(fromIso);
    const toMs = Date.parse(toIso);
    let count = 0;
    for (const l of this.conversationLogs) {
      if (
        l.tenantId === tenantId &&
        l.direction === 'OUTBOUND' &&
        l.senderType === 'AI'
      ) {
        const ts = Date.parse(l.createdAt);
        if (ts >= fromMs && ts < toMs) {
          count += 1;
        }
      }
    }
    return count;
  }

  // ---- Webhook Deduplication ----

  async claimWebhookEvent(
    tenantId: string,
    webhookEventId: string,
    ttlMs: number = 15 * 60 * 1000,
    nowMs: number = Date.now(),
  ): Promise<boolean> {
    const key = `${tenantId}:${webhookEventId}`;
    const existingExpiry = this.processedWebhookEvents.get(key);
    if (existingExpiry !== undefined && existingExpiry > nowMs) {
      return false;
    }
    this.processedWebhookEvents.set(key, nowMs + ttlMs);
    return true;
  }

  // ---- Reminder Jobs ----

  async upsertReminderJob(job: ReminderJobRecord): Promise<ReminderJobRecord> {
    for (const [id, existing] of this.reminderJobs.entries()) {
      if (
        existing.tenantId === job.tenantId &&
        existing.bookingId === job.bookingId &&
        existing.reminderType === job.reminderType
      ) {
        const updated: ReminderJobRecord = {
          ...existing,
          scheduledAt: job.scheduledAt,
          status: job.status,
          retryCount: job.retryCount,
          lastError: job.lastError,
          sentAt: job.sentAt,
          updatedAt: new Date().toISOString(),
        };
        this.reminderJobs.set(id, updated);
        return updated;
      }
    }
    this.reminderJobs.set(job.id, job);
    return job;
  }

  async skipPendingRemindersForBooking(
    tenantId: string,
    bookingId: string,
  ): Promise<number> {
    let skipped = 0;
    const nowIso = new Date().toISOString();
    for (const [id, job] of this.reminderJobs.entries()) {
      if (
        job.tenantId === tenantId &&
        job.bookingId === bookingId &&
        (job.status === 'PENDING' || job.status === 'FAILED')
      ) {
        this.reminderJobs.set(id, {
          ...job,
          status: 'SKIPPED',
          updatedAt: nowIso,
        });
        skipped += 1;
      }
    }
    return skipped;
  }

  async claimDueReminders(
    nowIso: string,
    limit: number,
  ): Promise<ReadonlyArray<ReminderJobRecord>> {
    const nowMs = Date.parse(nowIso);
    const due = Array.from(this.reminderJobs.values())
      .filter(
        (r) =>
          (r.status === 'PENDING' || r.status === 'FAILED') &&
          r.retryCount < 3 &&
          Date.parse(r.scheduledAt) <= nowMs,
      )
      .sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt))
      .slice(0, limit);

    const claimed: ReminderJobRecord[] = [];
    for (const job of due) {
      const updated: ReminderJobRecord = {
        ...job,
        status: 'PROCESSING',
        updatedAt: nowIso,
      };
      this.reminderJobs.set(job.id, updated);
      claimed.push(updated);
    }
    return claimed;
  }

  async updateReminderJob(
    tenantId: string,
    jobId: string,
    patch: Partial<
      Pick<
        ReminderJobRecord,
        'status' | 'retryCount' | 'lastError' | 'sentAt' | 'scheduledAt'
      >
    >,
  ): Promise<ReminderJobRecord | null> {
    const existing = this.reminderJobs.get(jobId);
    if (!existing || existing.tenantId !== tenantId) {
      return null;
    }
    const updated: ReminderJobRecord = {
      ...existing,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    this.reminderJobs.set(jobId, updated);
    return updated;
  }

  async listReminderJobsForBooking(
    tenantId: string,
    bookingId: string,
  ): Promise<ReadonlyArray<ReminderJobRecord>> {
    return Array.from(this.reminderJobs.values()).filter(
      (r) => r.tenantId === tenantId && r.bookingId === bookingId,
    );
  }

  // ---- AI Usage Quotas ----

  private quotaKey(tenantId: string, billingMonth: string): string {
    return `${tenantId}:${billingMonth}`;
  }

  async getAiQuota(
    tenantId: string,
    billingMonth: string,
    defaultQuotaLimit: number = PLAN_QUOTA_DEFAULTS.BASIC.monthlyAiQuota,
  ): Promise<AiUsageQuotaRecord> {
    const key = this.quotaKey(tenantId, billingMonth);
    const existing = this.aiQuotas.get(key);
    if (existing) {
      return existing;
    }
    const created: AiUsageQuotaRecord = {
      id: crypto.randomUUID(),
      tenantId,
      billingMonth,
      quotaLimit: defaultQuotaLimit,
      usedCount: 0,
      totalInputTokens: 0,
      totalOutputTokens: 0,
      alert80SentAt: null,
      alert100SentAt: null,
      updatedAt: new Date().toISOString(),
    };
    this.aiQuotas.set(key, created);
    return created;
  }

  async tryAcquireAiQuota(
    tenantId: string,
    billingMonth: string,
    quotaLimit: number,
  ): Promise<QuotaAcquireResult> {
    const key = this.quotaKey(tenantId, billingMonth);
    const current = await this.getAiQuota(tenantId, billingMonth, quotaLimit);
    const effectiveLimit = current.quotaLimit;
    const nowIso = new Date().toISOString();

    if (current.usedCount >= effectiveLimit) {
      const hit100Threshold = current.alert100SentAt === null;
      if (hit100Threshold) {
        this.aiQuotas.set(key, {
          ...current,
          alert100SentAt: nowIso,
          updatedAt: nowIso,
        });
      }
      return {
        acquired: false,
        usedCount: current.usedCount,
        quotaLimit: effectiveLimit,
        hit80Threshold: false,
        hit100Threshold,
      };
    }

    const nextUsed = current.usedCount + 1;
    const ratio = effectiveLimit > 0 ? nextUsed / effectiveLimit : 1;
    const hit80Threshold = ratio >= 0.8 && current.alert80SentAt === null;
    const hit100Threshold = nextUsed >= effectiveLimit && current.alert100SentAt === null;

    this.aiQuotas.set(key, {
      ...current,
      usedCount: nextUsed,
      alert80SentAt: hit80Threshold ? nowIso : current.alert80SentAt,
      alert100SentAt: hit100Threshold ? nowIso : current.alert100SentAt,
      updatedAt: nowIso,
    });

    return {
      acquired: true,
      usedCount: nextUsed,
      quotaLimit: effectiveLimit,
      hit80Threshold,
      hit100Threshold,
    };
  }

  async releaseAiQuota(tenantId: string, billingMonth: string): Promise<void> {
    const key = this.quotaKey(tenantId, billingMonth);
    const current = this.aiQuotas.get(key);
    if (!current || current.usedCount <= 0) {
      return;
    }
    this.aiQuotas.set(key, {
      ...current,
      usedCount: current.usedCount - 1,
      updatedAt: new Date().toISOString(),
    });
  }

  async recordAiTokens(
    tenantId: string,
    billingMonth: string,
    quotaLimit: number,
    inputTokens: number,
    outputTokens: number,
  ): Promise<void> {
    const key = this.quotaKey(tenantId, billingMonth);
    const current = await this.getAiQuota(tenantId, billingMonth, quotaLimit);
    this.aiQuotas.set(key, {
      ...current,
      totalInputTokens: current.totalInputTokens + Math.max(0, inputTokens),
      totalOutputTokens: current.totalOutputTokens + Math.max(0, outputTokens),
      updatedAt: new Date().toISOString(),
    });
  }

  async setAiQuotaLimit(
    tenantId: string,
    billingMonth: string,
    quotaLimit: number,
  ): Promise<AiUsageQuotaRecord> {
    const key = this.quotaKey(tenantId, billingMonth);
    const current = await this.getAiQuota(tenantId, billingMonth, quotaLimit);
    const updated: AiUsageQuotaRecord = {
      ...current,
      quotaLimit,
      updatedAt: new Date().toISOString(),
    };
    this.aiQuotas.set(key, updated);
    return updated;
  }

  // ---- Audit Logs (Append-Only) ----

  async appendAuditLog(entry: AuditLogEntryDto): Promise<void> {
    this.auditLogs.push(Object.freeze({ ...entry }));
  }

  async listAuditLogs(
    tenantId: string | null,
    limit: number = 100,
  ): Promise<ReadonlyArray<AuditLogEntryDto>> {
    const filtered =
      tenantId === null
        ? this.auditLogs
        : this.auditLogs.filter((entry) => entry.tenantId === tenantId);
    return filtered.slice(-limit);
  }
}
