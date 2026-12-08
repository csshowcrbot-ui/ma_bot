import crypto from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  PLAN_QUOTA_DEFAULTS,
  type AuditLevel,
  type AuditLogEntryDto,
  type AuditStatus,
  type BookingAddonSnapshotDto,
  type BookingSource,
  type BookingStatus,
  type BusinessHourDto,
  type DataSensitivityLevel,
  type DayOfWeek,
  type DeliveryChannel,
  type MessageDirection,
  type ReminderStatus,
  type SenderType,
  type ServiceType,
  type SlotIntervalMinutes,
  type TenantPlan,
  type TenantStatus,
  type UserRole,
} from '@contracts/api';
import { AppError } from '@/lib/http/response';
import { decryptField } from '@/lib/security/crypto';
import { maskSecretTail } from '@/lib/security/pii';
import type {
  AiUsageQuotaRecord,
  BlockedSlotRecord,
  BookingRecord,
  BookMateRepository,
  ConversationLogRecord,
  CustomerRecord,
  QuotaAcquireResult,
  ReminderJobRecord,
  ServiceRecord,
  TenantLineConfigRecord,
  TenantRecord,
} from '@/lib/db/repository';

// ============================================================================
// Strongly-Typed PostgreSQL Row Definitions (Zero `any`, matches contracts/schema.sql)
// ============================================================================

interface TenantRow {
  readonly id: string;
  readonly owner_user_id: string;
  readonly name: string;
  readonly slug: string;
  readonly timezone: string;
  readonly plan: TenantPlan;
  readonly status: TenantStatus;
  readonly max_staff_slots: number;
  readonly reminder_enabled: boolean;
  readonly reminder_hours_before: number;
  readonly payment_notice: string | null;
  readonly faq_knowledge: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface TenantLineConfigRow {
  readonly id: string;
  readonly tenant_id: string;
  readonly channel_id: string;
  readonly liff_id: string | null;
  readonly channel_secret_encrypted: string;
  readonly channel_access_token_encrypted: string;
  readonly key_version: string;
  readonly bot_user_id: string | null;
  readonly bot_display_name: string | null;
  readonly webhook_verified_at: string | null;
  readonly is_active: boolean;
  readonly created_at: string;
  readonly updated_at: string;
}

interface ServiceRow {
  readonly id: string;
  readonly tenant_id: string;
  readonly service_type: ServiceType;
  readonly name: string;
  readonly description: string | null;
  readonly price_twd: number;
  readonly duration_minutes: number;
  readonly buffer_minutes: number;
  readonly requires_removal_option: boolean;
  readonly sort_order: number;
  readonly is_active: boolean;
  readonly created_at: string;
  readonly updated_at: string;
}

interface BusinessHourRow {
  readonly day_of_week: number;
  readonly is_closed: boolean;
  readonly open_time: string;
  readonly close_time: string;
  readonly slot_interval_minutes: number;
}

interface BlockedSlotRow {
  readonly id: string;
  readonly tenant_id: string;
  readonly staff_slot_index: number | null;
  readonly start_at: string;
  readonly end_at: string;
  readonly reason: string | null;
  readonly created_at: string;
}

interface CustomerRow {
  readonly id: string;
  readonly tenant_id: string;
  readonly line_user_id: string;
  readonly display_name: string;
  readonly phone_encrypted: string | null;
  readonly phone_masked: string | null;
  readonly notes: string | null;
  readonly tags: ReadonlyArray<string> | null;
  readonly human_takeover_until: string | null;
  readonly human_takeover_reason: string | null;
  readonly no_show_count: number;
  readonly created_at: string;
  readonly updated_at: string;
}

interface BookingRow {
  readonly id: string;
  readonly tenant_id: string;
  readonly customer_id: string;
  readonly service_id: string;
  readonly addon_service_ids: ReadonlyArray<string> | null;
  readonly addon_snapshots: ReadonlyArray<BookingAddonSnapshotDto> | null;
  readonly staff_slot_index: number;
  readonly start_at: string;
  readonly end_at: string;
  readonly total_duration_minutes: number;
  readonly status: BookingStatus;
  readonly source: BookingSource;
  readonly service_name_snapshot: string;
  readonly price_twd_snapshot: number;
  readonly customer_note: string | null;
  readonly merchant_note: string | null;
  readonly idempotency_key: string | null;
  readonly confirmed_at: string | null;
  readonly cancelled_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface ConversationLogRow {
  readonly id: string;
  readonly tenant_id: string;
  readonly customer_id: string;
  readonly line_event_id: string | null;
  readonly direction: MessageDirection;
  readonly sender_type: SenderType;
  readonly delivery_channel: DeliveryChannel;
  readonly content_redacted: string;
  readonly ai_intent: string | null;
  readonly tool_calls_json: Readonly<Record<string, unknown>> | null;
  readonly token_input: number;
  readonly token_output: number;
  readonly latency_ms: number | null;
  readonly created_at: string;
}

interface ReminderJobRow {
  readonly id: string;
  readonly tenant_id: string;
  readonly booking_id: string;
  readonly reminder_type: string;
  readonly scheduled_at: string;
  readonly status: ReminderStatus;
  readonly retry_count: number;
  readonly last_error: string | null;
  readonly sent_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface AiUsageQuotaRow {
  readonly id: string;
  readonly tenant_id: string;
  readonly billing_month: string;
  readonly quota_limit: number;
  readonly used_count: number;
  readonly total_input_tokens: number;
  readonly total_output_tokens: number;
  readonly alert_80_sent_at: string | null;
  readonly alert_100_sent_at: string | null;
  readonly updated_at: string;
}

interface AuditLogRow {
  readonly id: string;
  readonly tenant_id: string | null;
  readonly level: AuditLevel;
  readonly actor_user_id: string | null;
  readonly actor_role: UserRole | 'SYSTEM';
  readonly action: string;
  readonly status: AuditStatus;
  readonly resource_type: string;
  readonly resource_id: string | null;
  readonly sensitivity_level: DataSensitivityLevel;
  readonly request_id: string | null;
  readonly http_method: string | null;
  readonly endpoint: string | null;
  readonly details: Readonly<Record<string, string | number | boolean | null>> | null;
  readonly created_at: string;
}

interface PostgrestLikeError {
  readonly code?: string;
  readonly message?: string;
}

// ============================================================================
// Row Mappers (snake_case <-> camelCase)
// ============================================================================

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function mapTenant(row: TenantRow): TenantRecord {
  return {
    id: row.id,
    ownerUserId: row.owner_user_id,
    name: row.name,
    slug: row.slug,
    timezone: row.timezone,
    plan: row.plan,
    status: row.status,
    maxStaffSlots: row.max_staff_slots,
    reminderEnabled: row.reminder_enabled,
    reminderHoursBefore: row.reminder_hours_before,
    paymentNotice: row.payment_notice,
    faqKnowledge: row.faq_knowledge,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapLineConfig(row: TenantLineConfigRow): TenantLineConfigRecord {
  let tokenMasked: string | null = '****';
  try {
    const decrypted = decryptField(
      row.channel_access_token_encrypted,
      `${row.tenant_id}:channel_access_token`,
    );
    tokenMasked = maskSecretTail(decrypted) ?? '****';
  } catch {
    tokenMasked = '****';
  }

  return {
    id: row.id,
    tenantId: row.tenant_id,
    channelId: row.channel_id,
    liffId: row.liff_id,
    channelSecretEncrypted: row.channel_secret_encrypted,
    channelAccessTokenEncrypted: row.channel_access_token_encrypted,
    tokenMasked,
    botUserId: row.bot_user_id,
    botDisplayName: row.bot_display_name,
    webhookVerifiedAt: row.webhook_verified_at,
    isActive: row.is_active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapService(row: ServiceRow): ServiceRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    serviceType: row.service_type,
    name: row.name,
    description: row.description,
    priceTwd: row.price_twd,
    durationMinutes: row.duration_minutes,
    bufferMinutes: row.buffer_minutes,
    requiresRemovalOption: row.requires_removal_option,
    sortOrder: row.sort_order,
    isActive: row.is_active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function normalizeTimeHm(pgTime: string): string {
  return pgTime.length >= 5 ? pgTime.slice(0, 5) : pgTime;
}

function mapBusinessHour(row: BusinessHourRow): BusinessHourDto {
  const interval =
    row.slot_interval_minutes === 15 ||
    row.slot_interval_minutes === 30 ||
    row.slot_interval_minutes === 60
      ? (row.slot_interval_minutes as SlotIntervalMinutes)
      : 30;
  return {
    dayOfWeek: row.day_of_week as DayOfWeek,
    isClosed: row.is_closed,
    openTime: normalizeTimeHm(row.open_time),
    closeTime: normalizeTimeHm(row.close_time),
    slotIntervalMinutes: interval,
  };
}

function createDefaultBusinessHours(): ReadonlyArray<BusinessHourDto> {
  const days: ReadonlyArray<DayOfWeek> = [0, 1, 2, 3, 4, 5, 6];
  return days.map((dayOfWeek) => ({
    dayOfWeek,
    isClosed: dayOfWeek === 0,
    openTime: '10:00',
    closeTime: '20:00',
    slotIntervalMinutes: 30 as SlotIntervalMinutes,
  }));
}

function mapBlockedSlot(row: BlockedSlotRow): BlockedSlotRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    staffSlotIndex: row.staff_slot_index,
    startAt: row.start_at,
    endAt: row.end_at,
    reason: row.reason,
    createdAt: row.created_at,
  };
}

function mapCustomer(
  row: CustomerRow,
  lastLog?: { readonly preview: string; readonly createdAt: string },
): CustomerRecord {
  const tags = row.tags ?? [];
  const takeoverActive =
    row.human_takeover_until !== null &&
    Date.parse(row.human_takeover_until) > Date.now();
  const needsAttention =
    tags.includes('需人工接手') ||
    (takeoverActive && row.human_takeover_reason !== null);

  return {
    id: row.id,
    tenantId: row.tenant_id,
    lineUserId: row.line_user_id,
    displayName: row.display_name,
    phoneEncrypted: row.phone_encrypted,
    phoneMasked: row.phone_masked,
    notes: row.notes,
    tags,
    humanTakeoverUntil: row.human_takeover_until,
    humanTakeoverReason: row.human_takeover_reason,
    needsAttention,
    noShowCount: row.no_show_count,
    lastMessagePreview: lastLog?.preview ?? null,
    lastInteractionAt: lastLog?.createdAt ?? row.updated_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapBooking(row: BookingRow): BookingRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    customerId: row.customer_id,
    serviceId: row.service_id,
    addonServiceIds: row.addon_service_ids ?? [],
    addonSnapshots: row.addon_snapshots ?? [],
    staffSlotIndex: row.staff_slot_index,
    startAt: row.start_at,
    endAt: row.end_at,
    totalDurationMinutes: row.total_duration_minutes,
    status: row.status,
    source: row.source,
    serviceNameSnapshot: row.service_name_snapshot,
    priceTwdSnapshot: row.price_twd_snapshot,
    customerNote: row.customer_note,
    merchantNote: row.merchant_note,
    idempotencyKey: row.idempotency_key,
    confirmedAt: row.confirmed_at,
    cancelledAt: row.cancelled_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapConversationLog(row: ConversationLogRow): ConversationLogRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    customerId: row.customer_id,
    lineEventId: row.line_event_id,
    direction: row.direction,
    senderType: row.sender_type,
    deliveryChannel: row.delivery_channel,
    contentRedacted: row.content_redacted,
    aiIntent: row.ai_intent,
    toolCallsJson: row.tool_calls_json,
    tokenInput: row.token_input,
    tokenOutput: row.token_output,
    latencyMs: row.latency_ms,
    createdAt: row.created_at,
  };
}

function mapReminderJob(row: ReminderJobRow): ReminderJobRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    bookingId: row.booking_id,
    reminderType: row.reminder_type,
    scheduledAt: row.scheduled_at,
    status: row.status,
    retryCount: row.retry_count,
    lastError: row.last_error,
    sentAt: row.sent_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapAiQuota(row: AiUsageQuotaRow): AiUsageQuotaRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    billingMonth: row.billing_month,
    quotaLimit: row.quota_limit,
    usedCount: row.used_count,
    totalInputTokens: Number(row.total_input_tokens),
    totalOutputTokens: Number(row.total_output_tokens),
    alert80SentAt: row.alert_80_sent_at,
    alert100SentAt: row.alert_100_sent_at,
    updatedAt: row.updated_at,
  };
}

function mapAuditLog(row: AuditLogRow): AuditLogEntryDto {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    level: row.level,
    actorUserId: row.actor_user_id,
    actorRole: row.actor_role,
    action: row.action,
    status: row.status,
    resourceType: row.resource_type,
    resourceId: row.resource_id,
    sensitivityLevel: row.sensitivity_level,
    requestId: row.request_id,
    httpMethod: row.http_method,
    endpoint: row.endpoint,
    details: row.details ?? {},
    createdAt: row.created_at,
  };
}

function throwDbError(error: PostgrestLikeError, context: string): never {
  if (error.code === '23P01') {
    throw new AppError(
      'BOOKING_SLOT_CONFLICT',
      409,
      '此時段剛剛已被預約，請選擇其他可用時段。',
    );
  }
  throw new AppError(
    'INTERNAL_SERVER_ERROR',
    500,
    `資料庫操作失敗（${context}），請稍後再試。`,
  );
}

// ============================================================================
// Supabase PostgreSQL Repository Implementation (ADR-005)
// ============================================================================

export class SupabaseRepository implements BookMateRepository {
  private readonly client: SupabaseClient;

  constructor(supabaseUrl: string, serviceRoleKey: string) {
    this.client = createClient(supabaseUrl, serviceRoleKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });
  }

  // ---- Tenants ----

  async getTenantById(tenantId: string): Promise<TenantRecord | null> {
    if (!UUID_REGEX.test(tenantId)) {
      return null;
    }
    const { data, error } = await this.client
      .from('tenants')
      .select('*')
      .eq('id', tenantId)
      .maybeSingle();

    if (error) throwDbError(error, 'getTenantById');
    return data ? mapTenant(data as TenantRow) : null;
  }

  async getTenantByIdOrSlug(idOrSlug: string): Promise<TenantRecord | null> {
    if (UUID_REGEX.test(idOrSlug)) {
      const byId = await this.getTenantById(idOrSlug);
      if (byId) return byId;
    }
    const { data, error } = await this.client
      .from('tenants')
      .select('*')
      .eq('slug', idOrSlug)
      .maybeSingle();

    if (error) throwDbError(error, 'getTenantByIdOrSlug');
    return data ? mapTenant(data as TenantRow) : null;
  }

  async listAllTenants(): Promise<ReadonlyArray<TenantRecord>> {
    const { data, error } = await this.client
      .from('tenants')
      .select('*')
      .order('created_at', { ascending: true });

    if (error) throwDbError(error, 'listAllTenants');
    return ((data ?? []) as TenantRow[]).map(mapTenant);
  }

  async createTenant(tenant: TenantRecord): Promise<TenantRecord> {
    const { data, error } = await this.client
      .from('tenants')
      .insert({
        id: tenant.id,
        owner_user_id: tenant.ownerUserId,
        name: tenant.name,
        slug: tenant.slug,
        timezone: tenant.timezone,
        plan: tenant.plan,
        status: tenant.status,
        max_staff_slots: tenant.maxStaffSlots,
        reminder_enabled: tenant.reminderEnabled,
        reminder_hours_before: tenant.reminderHoursBefore,
        payment_notice: tenant.paymentNotice,
        faq_knowledge: tenant.faqKnowledge,
      })
      .select('*')
      .single();

    if (error) throwDbError(error, 'createTenant');

    // Seed default 7-day business hours (Sun closed, Mon-Sat 10:00-20:00, 30 min interval)
    const defaultHours = createDefaultBusinessHours().map((h) => ({
      tenant_id: tenant.id,
      day_of_week: h.dayOfWeek,
      is_closed: h.isClosed,
      open_time: h.openTime,
      close_time: h.closeTime,
      slot_interval_minutes: h.slotIntervalMinutes,
    }));

    const { error: bhError } = await this.client
      .from('business_hours')
      .upsert(defaultHours, { onConflict: 'tenant_id,day_of_week' });

    if (bhError) throwDbError(bhError, 'createTenant.businessHours');

    return mapTenant(data as TenantRow);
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
    const updatePayload: Record<string, unknown> = {};
    if (patch.name !== undefined) updatePayload['name'] = patch.name;
    if (patch.plan !== undefined) updatePayload['plan'] = patch.plan;
    if (patch.status !== undefined) updatePayload['status'] = patch.status;
    if (patch.maxStaffSlots !== undefined)
      updatePayload['max_staff_slots'] = patch.maxStaffSlots;
    if (patch.reminderEnabled !== undefined)
      updatePayload['reminder_enabled'] = patch.reminderEnabled;
    if (patch.reminderHoursBefore !== undefined)
      updatePayload['reminder_hours_before'] = patch.reminderHoursBefore;
    if (patch.paymentNotice !== undefined)
      updatePayload['payment_notice'] = patch.paymentNotice;
    if (patch.faqKnowledge !== undefined)
      updatePayload['faq_knowledge'] = patch.faqKnowledge;

    const { data, error } = await this.client
      .from('tenants')
      .update(updatePayload)
      .eq('id', tenantId)
      .select('*')
      .maybeSingle();

    if (error) throwDbError(error, 'updateTenant');
    return data ? mapTenant(data as TenantRow) : null;
  }

  // ---- LINE Config ----

  async getLineConfig(tenantId: string): Promise<TenantLineConfigRecord | null> {
    const { data, error } = await this.client
      .from('tenant_line_configs')
      .select('*')
      .eq('tenant_id', tenantId)
      .maybeSingle();

    if (error) throwDbError(error, 'getLineConfig');
    return data ? mapLineConfig(data as TenantLineConfigRow) : null;
  }

  async upsertLineConfig(
    config: TenantLineConfigRecord,
  ): Promise<TenantLineConfigRecord> {
    const { data, error } = await this.client
      .from('tenant_line_configs')
      .upsert(
        {
          id: config.id,
          tenant_id: config.tenantId,
          channel_id: config.channelId,
          liff_id: config.liffId,
          channel_secret_encrypted: config.channelSecretEncrypted,
          channel_access_token_encrypted: config.channelAccessTokenEncrypted,
          key_version: 'v1',
          bot_user_id: config.botUserId,
          bot_display_name: config.botDisplayName,
          webhook_verified_at: config.webhookVerifiedAt,
          is_active: config.isActive,
        },
        { onConflict: 'tenant_id' },
      )
      .select('*')
      .single();

    if (error) throwDbError(error, 'upsertLineConfig');
    return mapLineConfig(data as TenantLineConfigRow);
  }

  async markWebhookVerified(tenantId: string, verifiedAt: string): Promise<void> {
    const { error } = await this.client
      .from('tenant_line_configs')
      .update({ webhook_verified_at: verifiedAt })
      .eq('tenant_id', tenantId);

    if (error) throwDbError(error, 'markWebhookVerified');
  }

  // ---- Services ----

  async listServices(
    tenantId: string,
    options?: { readonly includeInactive?: boolean },
  ): Promise<ReadonlyArray<ServiceRecord>> {
    let query = this.client
      .from('services')
      .select('*')
      .eq('tenant_id', tenantId);

    if (!options?.includeInactive) {
      query = query.eq('is_active', true);
    }

    const { data, error } = await query
      .order('sort_order', { ascending: true })
      .order('name', { ascending: true });

    if (error) throwDbError(error, 'listServices');
    return ((data ?? []) as ServiceRow[]).map(mapService);
  }

  async getServiceById(
    tenantId: string,
    serviceId: string,
  ): Promise<ServiceRecord | null> {
    const { data, error } = await this.client
      .from('services')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('id', serviceId)
      .maybeSingle();

    if (error) throwDbError(error, 'getServiceById');
    return data ? mapService(data as ServiceRow) : null;
  }

  async createService(service: ServiceRecord): Promise<ServiceRecord> {
    const { data, error } = await this.client
      .from('services')
      .insert({
        id: service.id,
        tenant_id: service.tenantId,
        service_type: service.serviceType,
        name: service.name,
        description: service.description,
        price_twd: service.priceTwd,
        duration_minutes: service.durationMinutes,
        buffer_minutes: service.bufferMinutes,
        requires_removal_option: service.requiresRemovalOption,
        sort_order: service.sortOrder,
        is_active: service.isActive,
      })
      .select('*')
      .single();

    if (error) throwDbError(error, 'createService');
    return mapService(data as ServiceRow);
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
    const updatePayload: Record<string, unknown> = {};
    if (patch.serviceType !== undefined)
      updatePayload['service_type'] = patch.serviceType;
    if (patch.name !== undefined) updatePayload['name'] = patch.name;
    if (patch.description !== undefined)
      updatePayload['description'] = patch.description;
    if (patch.priceTwd !== undefined)
      updatePayload['price_twd'] = patch.priceTwd;
    if (patch.durationMinutes !== undefined)
      updatePayload['duration_minutes'] = patch.durationMinutes;
    if (patch.bufferMinutes !== undefined)
      updatePayload['buffer_minutes'] = patch.bufferMinutes;
    if (patch.requiresRemovalOption !== undefined)
      updatePayload['requires_removal_option'] = patch.requiresRemovalOption;
    if (patch.sortOrder !== undefined)
      updatePayload['sort_order'] = patch.sortOrder;
    if (patch.isActive !== undefined)
      updatePayload['is_active'] = patch.isActive;

    const { data, error } = await this.client
      .from('services')
      .update(updatePayload)
      .eq('tenant_id', tenantId)
      .eq('id', serviceId)
      .select('*')
      .maybeSingle();

    if (error) throwDbError(error, 'updateService');
    return data ? mapService(data as ServiceRow) : null;
  }

  async deleteService(
    tenantId: string,
    serviceId: string,
  ): Promise<{ readonly deleted: boolean; readonly softDeleted: boolean }> {
    const existing = await this.getServiceById(tenantId, serviceId);
    if (!existing) {
      return { deleted: false, softDeleted: false };
    }

    // Check if referenced by any booking (as main service or addon)
    const { data: mainRefs, error: refErr1 } = await this.client
      .from('bookings')
      .select('id')
      .eq('tenant_id', tenantId)
      .eq('service_id', serviceId)
      .limit(1);

    if (refErr1) throwDbError(refErr1, 'deleteService.checkMainRefs');

    const { data: addonRefs, error: refErr2 } = await this.client
      .from('bookings')
      .select('id')
      .eq('tenant_id', tenantId)
      .contains('addon_service_ids', [serviceId])
      .limit(1);

    if (refErr2) throwDbError(refErr2, 'deleteService.checkAddonRefs');

    const hasReferences =
      (mainRefs && mainRefs.length > 0) || (addonRefs && addonRefs.length > 0);

    if (hasReferences) {
      const { error: softErr } = await this.client
        .from('services')
        .update({ is_active: false })
        .eq('tenant_id', tenantId)
        .eq('id', serviceId);

      if (softErr) throwDbError(softErr, 'deleteService.softDelete');
      return { deleted: true, softDeleted: true };
    }

    const { error: hardErr } = await this.client
      .from('services')
      .delete()
      .eq('tenant_id', tenantId)
      .eq('id', serviceId);

    if (hardErr) {
      if (hardErr.code === '23503') {
        const { error: fallbackErr } = await this.client
          .from('services')
          .update({ is_active: false })
          .eq('tenant_id', tenantId)
          .eq('id', serviceId);
        if (fallbackErr) throwDbError(fallbackErr, 'deleteService.fallbackSoft');
        return { deleted: true, softDeleted: true };
      }
      throwDbError(hardErr, 'deleteService.hardDelete');
    }

    return { deleted: true, softDeleted: false };
  }

  // ---- Business Hours ----

  async getBusinessHours(
    tenantId: string,
  ): Promise<ReadonlyArray<BusinessHourDto>> {
    const { data, error } = await this.client
      .from('business_hours')
      .select('day_of_week, is_closed, open_time, close_time, slot_interval_minutes')
      .eq('tenant_id', tenantId)
      .order('day_of_week', { ascending: true });

    if (error) throwDbError(error, 'getBusinessHours');
    const rows = (data ?? []) as BusinessHourRow[];
    if (rows.length === 0) {
      return createDefaultBusinessHours();
    }
    return rows.map(mapBusinessHour);
  }

  async replaceBusinessHours(
    tenantId: string,
    hours: ReadonlyArray<BusinessHourDto>,
  ): Promise<ReadonlyArray<BusinessHourDto>> {
    const rows = hours.map((h) => ({
      tenant_id: tenantId,
      day_of_week: h.dayOfWeek,
      is_closed: h.isClosed,
      open_time: h.openTime,
      close_time: h.closeTime,
      slot_interval_minutes: h.slotIntervalMinutes,
    }));

    const { data, error } = await this.client
      .from('business_hours')
      .upsert(rows, { onConflict: 'tenant_id,day_of_week' })
      .select('day_of_week, is_closed, open_time, close_time, slot_interval_minutes')
      .order('day_of_week', { ascending: true });

    if (error) throwDbError(error, 'replaceBusinessHours');
    return ((data ?? []) as BusinessHourRow[]).map(mapBusinessHour);
  }

  // ---- Blocked Slots ----

  async listBlockedSlots(
    tenantId: string,
    fromIso: string,
    toIso: string,
  ): Promise<ReadonlyArray<BlockedSlotRecord>> {
    const { data, error } = await this.client
      .from('blocked_slots')
      .select('*')
      .eq('tenant_id', tenantId)
      .lt('start_at', toIso)
      .gt('end_at', fromIso)
      .order('start_at', { ascending: true });

    if (error) throwDbError(error, 'listBlockedSlots');
    return ((data ?? []) as BlockedSlotRow[]).map(mapBlockedSlot);
  }

  async createBlockedSlot(slot: BlockedSlotRecord): Promise<BlockedSlotRecord> {
    const { data, error } = await this.client
      .from('blocked_slots')
      .insert({
        id: slot.id,
        tenant_id: slot.tenantId,
        staff_slot_index: slot.staffSlotIndex,
        start_at: slot.startAt,
        end_at: slot.endAt,
        reason: slot.reason,
      })
      .select('*')
      .single();

    if (error) throwDbError(error, 'createBlockedSlot');
    return mapBlockedSlot(data as BlockedSlotRow);
  }

  async deleteBlockedSlot(tenantId: string, slotId: string): Promise<boolean> {
    const { data, error } = await this.client
      .from('blocked_slots')
      .delete()
      .eq('tenant_id', tenantId)
      .eq('id', slotId)
      .select('id');

    if (error) throwDbError(error, 'deleteBlockedSlot');
    return (data ?? []).length > 0;
  }

  // ---- Customers ----

  async getCustomerById(
    tenantId: string,
    customerId: string,
  ): Promise<CustomerRecord | null> {
    const { data, error } = await this.client
      .from('customers')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('id', customerId)
      .maybeSingle();

    if (error) throwDbError(error, 'getCustomerById');
    return data ? mapCustomer(data as CustomerRow) : null;
  }

  async getCustomerByLineUserId(
    tenantId: string,
    lineUserId: string,
  ): Promise<CustomerRecord | null> {
    const { data, error } = await this.client
      .from('customers')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('line_user_id', lineUserId)
      .maybeSingle();

    if (error) throwDbError(error, 'getCustomerByLineUserId');
    return data ? mapCustomer(data as CustomerRow) : null;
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
    const { data, error } = await this.client
      .from('customers')
      .select('*')
      .eq('tenant_id', tenantId)
      .order('updated_at', { ascending: false });

    if (error) throwDbError(error, 'listCustomers');

    const rows = (data ?? []) as CustomerRow[];

    // Fetch latest conversation log per customer to populate preview/lastInteractionAt
    const lastLogByCustomer = new Map<
      string,
      { readonly preview: string; readonly createdAt: string }
    >();
    if (rows.length > 0) {
      const { data: logsData } = await this.client
        .from('conversation_logs')
        .select('customer_id, content_redacted, created_at')
        .eq('tenant_id', tenantId)
        .order('created_at', { ascending: false })
        .limit(500);

      for (const l of (logsData ?? []) as ReadonlyArray<{
        readonly customer_id: string;
        readonly content_redacted: string;
        readonly created_at: string;
      }>) {
        if (!lastLogByCustomer.has(l.customer_id)) {
          lastLogByCustomer.set(l.customer_id, {
            preview: l.content_redacted.slice(0, 80),
            createdAt: l.created_at,
          });
        }
      }
    }

    const nowMs = (options?.now ?? new Date()).getTime();
    const searchLower = options?.search?.trim().toLowerCase();

    return rows
      .map((row) => mapCustomer(row, lastLogByCustomer.get(row.id)))
      .filter((c) => {
        if (options?.takeoverOnly) {
          const active =
            c.humanTakeoverUntil !== null &&
            Date.parse(c.humanTakeoverUntil) > nowMs;
          if (!active) return false;
        }
        if (options?.needsAttentionOnly && !c.needsAttention) {
          return false;
        }
        if (searchLower && searchLower.length > 0) {
          const hay = `${c.displayName} ${c.phoneMasked ?? ''} ${c.notes ?? ''} ${c.tags.join(' ')}`.toLowerCase();
          if (!hay.includes(searchLower)) return false;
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
      const updated = await this.updateCustomer(customer.tenantId, existing.id, {
        displayName: customer.displayName || existing.displayName,
        phoneEncrypted: customer.phoneEncrypted ?? existing.phoneEncrypted,
        phoneMasked: customer.phoneMasked ?? existing.phoneMasked,
        notes: customer.notes ?? existing.notes,
      });
      return updated ?? existing;
    }

    const { data, error } = await this.client
      .from('customers')
      .insert({
        id: customer.id,
        tenant_id: customer.tenantId,
        line_user_id: customer.lineUserId,
        display_name: customer.displayName,
        phone_encrypted: customer.phoneEncrypted,
        phone_masked: customer.phoneMasked,
        notes: customer.notes,
        tags: [...customer.tags],
        human_takeover_until: customer.humanTakeoverUntil,
        human_takeover_reason: customer.humanTakeoverReason,
        no_show_count: customer.noShowCount,
      })
      .select('*')
      .single();

    if (error) throwDbError(error, 'upsertCustomer');
    return mapCustomer(data as CustomerRow);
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
    const updatePayload: Record<string, unknown> = {};
    if (patch.displayName !== undefined)
      updatePayload['display_name'] = patch.displayName;
    if (patch.phoneEncrypted !== undefined)
      updatePayload['phone_encrypted'] = patch.phoneEncrypted;
    if (patch.phoneMasked !== undefined)
      updatePayload['phone_masked'] = patch.phoneMasked;
    if (patch.notes !== undefined) updatePayload['notes'] = patch.notes;
    if (patch.tags !== undefined) updatePayload['tags'] = [...patch.tags];
    if (patch.humanTakeoverUntil !== undefined)
      updatePayload['human_takeover_until'] = patch.humanTakeoverUntil;
    if (patch.humanTakeoverReason !== undefined)
      updatePayload['human_takeover_reason'] = patch.humanTakeoverReason;
    if (patch.noShowCount !== undefined)
      updatePayload['no_show_count'] = patch.noShowCount;

    // Persist needsAttention flag cleanly via tags when column is not separate
    if (patch.needsAttention !== undefined && patch.tags === undefined) {
      const current = await this.getCustomerById(tenantId, customerId);
      if (current) {
        const tagSet = new Set(current.tags);
        if (patch.needsAttention) {
          tagSet.add('需人工接手');
        } else {
          tagSet.delete('需人工接手');
        }
        updatePayload['tags'] = Array.from(tagSet);
      }
    }

    if (Object.keys(updatePayload).length === 0) {
      return this.getCustomerById(tenantId, customerId);
    }

    const { data, error } = await this.client
      .from('customers')
      .update(updatePayload)
      .eq('tenant_id', tenantId)
      .eq('id', customerId)
      .select('*')
      .maybeSingle();

    if (error) throwDbError(error, 'updateCustomer');
    return data ? mapCustomer(data as CustomerRow) : null;
  }

  // ---- Bookings (Atomic + GiST Exclusion Constraint 23P01) ----

  async getBookingById(
    tenantId: string,
    bookingId: string,
  ): Promise<BookingRecord | null> {
    const { data, error } = await this.client
      .from('bookings')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('id', bookingId)
      .maybeSingle();

    if (error) throwDbError(error, 'getBookingById');
    return data ? mapBooking(data as BookingRow) : null;
  }

  async findBookingByIdempotencyKey(
    tenantId: string,
    idempotencyKey: string,
  ): Promise<BookingRecord | null> {
    const { data, error } = await this.client
      .from('bookings')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('idempotency_key', idempotencyKey)
      .maybeSingle();

    if (error) throwDbError(error, 'findBookingByIdempotencyKey');
    return data ? mapBooking(data as BookingRow) : null;
  }

  async listBookingsInRange(
    tenantId: string,
    fromIso: string,
    toIso: string,
    status?: BookingStatus,
  ): Promise<ReadonlyArray<BookingRecord>> {
    let query = this.client
      .from('bookings')
      .select('*')
      .eq('tenant_id', tenantId)
      .lt('start_at', toIso)
      .gt('end_at', fromIso);

    if (status) {
      query = query.eq('status', status);
    }

    const { data, error } = await query.order('start_at', { ascending: true });
    if (error) throwDbError(error, 'listBookingsInRange');
    return ((data ?? []) as BookingRow[]).map(mapBooking);
  }

  async listCustomerBookings(
    tenantId: string,
    customerId: string,
  ): Promise<ReadonlyArray<BookingRecord>> {
    const { data, error } = await this.client
      .from('bookings')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('customer_id', customerId)
      .order('start_at', { ascending: true });

    if (error) throwDbError(error, 'listCustomerBookings');
    return ((data ?? []) as BookingRow[]).map(mapBooking);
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

    const { data, error } = await this.client
      .from('bookings')
      .insert({
        id: booking.id,
        tenant_id: booking.tenantId,
        customer_id: booking.customerId,
        service_id: booking.serviceId,
        addon_service_ids: [...booking.addonServiceIds],
        addon_snapshots: [...booking.addonSnapshots],
        staff_slot_index: booking.staffSlotIndex,
        start_at: booking.startAt,
        end_at: booking.endAt,
        total_duration_minutes: booking.totalDurationMinutes,
        status: booking.status,
        source: booking.source,
        service_name_snapshot: booking.serviceNameSnapshot,
        price_twd_snapshot: booking.priceTwdSnapshot,
        customer_note: booking.customerNote,
        merchant_note: booking.merchantNote,
        idempotency_key: booking.idempotencyKey,
        confirmed_at: booking.confirmedAt,
        cancelled_at: booking.cancelledAt,
      })
      .select('*')
      .single();

    if (error) {
      if (error.code === '23P01') {
        throw new AppError(
          'BOOKING_SLOT_CONFLICT',
          409,
          '此時段剛剛已被預約，請選擇其他可用時段。',
        );
      }
      if (error.code === '23505' && booking.idempotencyKey) {
        const existing = await this.findBookingByIdempotencyKey(
          booking.tenantId,
          booking.idempotencyKey,
        );
        if (existing) {
          return existing;
        }
      }
      throwDbError(error, 'insertBookingAtomic');
    }

    return mapBooking(data as BookingRow);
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
    _checkOverlap: boolean = false,
  ): Promise<BookingRecord | null> {
    const updatePayload: Record<string, unknown> = {};
    if (patch.status !== undefined) updatePayload['status'] = patch.status;
    if (patch.startAt !== undefined) updatePayload['start_at'] = patch.startAt;
    if (patch.endAt !== undefined) updatePayload['end_at'] = patch.endAt;
    if (patch.staffSlotIndex !== undefined)
      updatePayload['staff_slot_index'] = patch.staffSlotIndex;
    if (patch.merchantNote !== undefined)
      updatePayload['merchant_note'] = patch.merchantNote;
    if (patch.confirmedAt !== undefined)
      updatePayload['confirmed_at'] = patch.confirmedAt;
    if (patch.cancelledAt !== undefined)
      updatePayload['cancelled_at'] = patch.cancelledAt;

    const { data, error } = await this.client
      .from('bookings')
      .update(updatePayload)
      .eq('tenant_id', tenantId)
      .eq('id', bookingId)
      .select('*')
      .maybeSingle();

    if (error) {
      if (error.code === '23P01') {
        throw new AppError(
          'BOOKING_SLOT_CONFLICT',
          409,
          '此時段剛剛已被預約，請選擇其他可用時段。',
        );
      }
      throwDbError(error, 'updateBookingAtomic');
    }

    return data ? mapBooking(data as BookingRow) : null;
  }

  // ---- Conversation Logs & Rate Limiting ----

  async appendConversationLog(
    log: ConversationLogRecord,
  ): Promise<ConversationLogRecord> {
    const { data, error } = await this.client
      .from('conversation_logs')
      .insert({
        id: log.id,
        tenant_id: log.tenantId,
        customer_id: log.customerId,
        line_event_id: log.lineEventId,
        direction: log.direction,
        sender_type: log.senderType,
        delivery_channel: log.deliveryChannel,
        content_redacted: log.contentRedacted,
        ai_intent: log.aiIntent,
        tool_calls_json: log.toolCallsJson,
        token_input: log.tokenInput,
        token_output: log.tokenOutput,
        latency_ms: log.latencyMs,
        created_at: log.createdAt,
      })
      .select('*')
      .single();

    if (error) throwDbError(error, 'appendConversationLog');
    return mapConversationLog(data as ConversationLogRow);
  }

  async listRecentConversationLogs(
    tenantId: string,
    customerId: string,
    limit: number,
    sinceIso?: string,
  ): Promise<ReadonlyArray<ConversationLogRecord>> {
    let query = this.client
      .from('conversation_logs')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('customer_id', customerId);

    if (sinceIso) {
      query = query.gte('created_at', sinceIso);
    }

    const { data, error } = await query
      .order('created_at', { ascending: false })
      .limit(limit);

    if (error) throwDbError(error, 'listRecentConversationLogs');
    return ((data ?? []) as ConversationLogRow[])
      .map(mapConversationLog)
      .reverse();
  }

  async countCustomerInboundMessagesSince(
    tenantId: string,
    customerId: string,
    sinceIso: string,
  ): Promise<number> {
    const { count, error } = await this.client
      .from('conversation_logs')
      .select('id', { count: 'exact', head: true })
      .eq('tenant_id', tenantId)
      .eq('customer_id', customerId)
      .eq('direction', 'INBOUND')
      .gte('created_at', sinceIso);

    if (error) throwDbError(error, 'countCustomerInboundMessagesSince');
    return count ?? 0;
  }

  async countCustomerPushMessagesSince(
    tenantId: string,
    customerId: string,
    sinceIso: string,
  ): Promise<number> {
    const { count, error } = await this.client
      .from('conversation_logs')
      .select('id', { count: 'exact', head: true })
      .eq('tenant_id', tenantId)
      .eq('customer_id', customerId)
      .eq('direction', 'OUTBOUND')
      .eq('delivery_channel', 'PUSH')
      .gte('created_at', sinceIso);

    if (error) throwDbError(error, 'countCustomerPushMessagesSince');
    return count ?? 0;
  }

  async countTenantAiConversationsInRange(
    tenantId: string,
    fromIso: string,
    toIso: string,
  ): Promise<number> {
    const { count, error } = await this.client
      .from('conversation_logs')
      .select('id', { count: 'exact', head: true })
      .eq('tenant_id', tenantId)
      .eq('direction', 'OUTBOUND')
      .eq('sender_type', 'AI')
      .gte('created_at', fromIso)
      .lt('created_at', toIso);

    if (error) throwDbError(error, 'countTenantAiConversationsInRange');
    return count ?? 0;
  }

  // ---- Webhook Event Deduplication (processed_webhook_events) ----

  async claimWebhookEvent(
    tenantId: string,
    webhookEventId: string,
    ttlMs: number = 15 * 60 * 1000,
    nowMs: number = Date.now(),
  ): Promise<boolean> {
    const receivedAt = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + ttlMs).toISOString();

    const { error } = await this.client
      .from('processed_webhook_events')
      .insert({
        tenant_id: tenantId,
        webhook_event_id: webhookEventId,
        event_type: 'webhook',
        received_at: receivedAt,
        expires_at: expiresAt,
      });

    if (error) {
      if (error.code === '23505') {
        return false;
      }
      throwDbError(error, 'claimWebhookEvent');
    }

    return true;
  }

  // ---- Reminder Jobs ----

  async upsertReminderJob(job: ReminderJobRecord): Promise<ReminderJobRecord> {
    const { data, error } = await this.client
      .from('reminder_jobs')
      .upsert(
        {
          id: job.id,
          tenant_id: job.tenantId,
          booking_id: job.bookingId,
          reminder_type: job.reminderType,
          scheduled_at: job.scheduledAt,
          status: job.status,
          retry_count: job.retryCount,
          last_error: job.lastError,
          sent_at: job.sentAt,
        },
        { onConflict: 'booking_id,reminder_type' },
      )
      .select('*')
      .single();

    if (error) throwDbError(error, 'upsertReminderJob');
    return mapReminderJob(data as ReminderJobRow);
  }

  async skipPendingRemindersForBooking(
    tenantId: string,
    bookingId: string,
  ): Promise<number> {
    const { data, error } = await this.client
      .from('reminder_jobs')
      .update({ status: 'SKIPPED' })
      .eq('tenant_id', tenantId)
      .eq('booking_id', bookingId)
      .in('status', ['PENDING', 'FAILED'])
      .select('id');

    if (error) throwDbError(error, 'skipPendingRemindersForBooking');
    return (data ?? []).length;
  }

  async claimDueReminders(
    nowIso: string,
    limit: number,
  ): Promise<ReadonlyArray<ReminderJobRecord>> {
    const { data: candidates, error: selectErr } = await this.client
      .from('reminder_jobs')
      .select('id')
      .in('status', ['PENDING', 'FAILED'])
      .lt('retry_count', 3)
      .lte('scheduled_at', nowIso)
      .order('scheduled_at', { ascending: true })
      .limit(limit);

    if (selectErr) throwDbError(selectErr, 'claimDueReminders.select');
    const ids = ((candidates ?? []) as ReadonlyArray<{ readonly id: string }>).map(
      (r) => r.id,
    );
    if (ids.length === 0) {
      return [];
    }

    const { data: claimed, error: updateErr } = await this.client
      .from('reminder_jobs')
      .update({ status: 'PROCESSING' })
      .in('id', ids)
      .in('status', ['PENDING', 'FAILED'])
      .select('*');

    if (updateErr) throwDbError(updateErr, 'claimDueReminders.update');
    return ((claimed ?? []) as ReminderJobRow[]).map(mapReminderJob);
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
    const updatePayload: Record<string, unknown> = {};
    if (patch.status !== undefined) updatePayload['status'] = patch.status;
    if (patch.retryCount !== undefined)
      updatePayload['retry_count'] = patch.retryCount;
    if (patch.lastError !== undefined)
      updatePayload['last_error'] = patch.lastError;
    if (patch.sentAt !== undefined) updatePayload['sent_at'] = patch.sentAt;
    if (patch.scheduledAt !== undefined)
      updatePayload['scheduled_at'] = patch.scheduledAt;

    const { data, error } = await this.client
      .from('reminder_jobs')
      .update(updatePayload)
      .eq('tenant_id', tenantId)
      .eq('id', jobId)
      .select('*')
      .maybeSingle();

    if (error) throwDbError(error, 'updateReminderJob');
    return data ? mapReminderJob(data as ReminderJobRow) : null;
  }

  async listReminderJobsForBooking(
    tenantId: string,
    bookingId: string,
  ): Promise<ReadonlyArray<ReminderJobRecord>> {
    const { data, error } = await this.client
      .from('reminder_jobs')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('booking_id', bookingId);

    if (error) throwDbError(error, 'listReminderJobsForBooking');
    return ((data ?? []) as ReminderJobRow[]).map(mapReminderJob);
  }

  // ---- AI Usage Quotas ----

  async getAiQuota(
    tenantId: string,
    billingMonth: string,
    defaultQuotaLimit: number = PLAN_QUOTA_DEFAULTS.BASIC.monthlyAiQuota,
  ): Promise<AiUsageQuotaRecord> {
    const { data: existing, error: selErr } = await this.client
      .from('ai_usage_quotas')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('billing_month', billingMonth)
      .maybeSingle();

    if (selErr) throwDbError(selErr, 'getAiQuota.select');
    if (existing) {
      return mapAiQuota(existing as AiUsageQuotaRow);
    }

    const { data: inserted, error: insErr } = await this.client
      .from('ai_usage_quotas')
      .upsert(
        {
          id: crypto.randomUUID(),
          tenant_id: tenantId,
          billing_month: billingMonth,
          quota_limit: defaultQuotaLimit,
          used_count: 0,
          total_input_tokens: 0,
          total_output_tokens: 0,
        },
        { onConflict: 'tenant_id,billing_month', ignoreDuplicates: true },
      )
      .select('*')
      .maybeSingle();

    if (insErr) throwDbError(insErr, 'getAiQuota.insert');
    if (inserted) {
      return mapAiQuota(inserted as AiUsageQuotaRow);
    }

    // Re-fetch if concurrent insert won
    const { data: refetched, error: refetchErr } = await this.client
      .from('ai_usage_quotas')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('billing_month', billingMonth)
      .single();

    if (refetchErr) throwDbError(refetchErr, 'getAiQuota.refetch');
    return mapAiQuota(refetched as AiUsageQuotaRow);
  }

  async tryAcquireAiQuota(
    tenantId: string,
    billingMonth: string,
    quotaLimit: number,
  ): Promise<QuotaAcquireResult> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const current = await this.getAiQuota(tenantId, billingMonth, quotaLimit);
      const effectiveLimit = current.quotaLimit;
      const nowIso = new Date().toISOString();

      if (current.usedCount >= effectiveLimit) {
        const hit100Threshold = current.alert100SentAt === null;
        if (hit100Threshold) {
          await this.client
            .from('ai_usage_quotas')
            .update({ alert_100_sent_at: nowIso })
            .eq('tenant_id', tenantId)
            .eq('billing_month', billingMonth)
            .is('alert_100_sent_at', null);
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
      const hit100Threshold =
        nextUsed >= effectiveLimit && current.alert100SentAt === null;

      const updatePayload: Record<string, unknown> = {
        used_count: nextUsed,
      };
      if (hit80Threshold) updatePayload['alert_80_sent_at'] = nowIso;
      if (hit100Threshold) updatePayload['alert_100_sent_at'] = nowIso;

      // Optimistic CAS update prevents exceeding quotaLimit under concurrency
      const { data: updated, error } = await this.client
        .from('ai_usage_quotas')
        .update(updatePayload)
        .eq('tenant_id', tenantId)
        .eq('billing_month', billingMonth)
        .eq('used_count', current.usedCount)
        .lt('used_count', effectiveLimit)
        .select('*')
        .maybeSingle();

      if (error) throwDbError(error, 'tryAcquireAiQuota.update');
      if (updated) {
        return {
          acquired: true,
          usedCount: nextUsed,
          quotaLimit: effectiveLimit,
          hit80Threshold,
          hit100Threshold,
        };
      }
    }

    const latest = await this.getAiQuota(tenantId, billingMonth, quotaLimit);
    return {
      acquired: false,
      usedCount: latest.usedCount,
      quotaLimit: latest.quotaLimit,
      hit80Threshold: false,
      hit100Threshold: false,
    };
  }

  async releaseAiQuota(tenantId: string, billingMonth: string): Promise<void> {
    const current = await this.getAiQuota(tenantId, billingMonth);
    if (current.usedCount <= 0) {
      return;
    }
    const { error } = await this.client
      .from('ai_usage_quotas')
      .update({ used_count: Math.max(0, current.usedCount - 1) })
      .eq('tenant_id', tenantId)
      .eq('billing_month', billingMonth)
      .eq('used_count', current.usedCount);

    if (error) throwDbError(error, 'releaseAiQuota');
  }

  async recordAiTokens(
    tenantId: string,
    billingMonth: string,
    quotaLimit: number,
    inputTokens: number,
    outputTokens: number,
  ): Promise<void> {
    const current = await this.getAiQuota(tenantId, billingMonth, quotaLimit);
    const { error } = await this.client
      .from('ai_usage_quotas')
      .update({
        total_input_tokens: current.totalInputTokens + Math.max(0, inputTokens),
        total_output_tokens:
          current.totalOutputTokens + Math.max(0, outputTokens),
      })
      .eq('tenant_id', tenantId)
      .eq('billing_month', billingMonth);

    if (error) throwDbError(error, 'recordAiTokens');
  }

  async setAiQuotaLimit(
    tenantId: string,
    billingMonth: string,
    quotaLimit: number,
  ): Promise<AiUsageQuotaRecord> {
    await this.getAiQuota(tenantId, billingMonth, quotaLimit);
    const { data, error } = await this.client
      .from('ai_usage_quotas')
      .update({ quota_limit: quotaLimit })
      .eq('tenant_id', tenantId)
      .eq('billing_month', billingMonth)
      .select('*')
      .single();

    if (error) throwDbError(error, 'setAiQuotaLimit');
    return mapAiQuota(data as AiUsageQuotaRow);
  }

  // ---- Audit Logs (Append-Only — NO update or delete methods) ----

  async appendAuditLog(entry: AuditLogEntryDto): Promise<void> {
    const { error } = await this.client.from('audit_logs').insert({
      id: entry.id,
      tenant_id: entry.tenantId,
      level: entry.level,
      actor_user_id: entry.actorUserId,
      actor_role: entry.actorRole,
      action: entry.action,
      status: entry.status,
      resource_type: entry.resourceType,
      resource_id: entry.resourceId,
      sensitivity_level: entry.sensitivityLevel,
      request_id: entry.requestId,
      http_method: entry.httpMethod,
      endpoint: entry.endpoint,
      details: entry.details,
      created_at: entry.createdAt,
    });

    if (error) throwDbError(error, 'appendAuditLog');
  }

  async listAuditLogs(
    tenantId: string | null,
    limit: number = 100,
  ): Promise<ReadonlyArray<AuditLogEntryDto>> {
    let query = this.client.from('audit_logs').select('*');
    if (tenantId !== null) {
      query = query.eq('tenant_id', tenantId);
    }

    const { data, error } = await query
      .order('created_at', { ascending: false })
      .limit(limit);

    if (error) throwDbError(error, 'listAuditLogs');
    return ((data ?? []) as AuditLogRow[]).map(mapAuditLog).reverse();
  }
}
