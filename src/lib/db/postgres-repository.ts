import crypto from 'node:crypto';
import { Pool, type PoolConfig } from 'pg';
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
// Exported Auth User Record (for standalone PostgreSQL Auth)
// ============================================================================

export interface PostgresAuthUserRecord {
  readonly id: string;
  readonly email: string;
  readonly passwordSalt: string;
  readonly passwordHash: string;
  readonly role: 'MERCHANT_OWNER' | 'SYS_ADMIN';
  readonly tenantId: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

// ============================================================================
// Strongly-Typed PostgreSQL Row Definitions (Zero `any`)
// ============================================================================

interface PgErrorLike {
  readonly code?: string;
  readonly message?: string;
}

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
  readonly created_at: Date | string;
  readonly updated_at: Date | string;
}

interface AuthUserRow {
  readonly id: string;
  readonly email: string;
  readonly password_salt: string;
  readonly password_hash: string;
  readonly role: 'MERCHANT_OWNER' | 'SYS_ADMIN';
  readonly tenant_id: string;
  readonly created_at: Date | string;
  readonly updated_at: Date | string;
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
  readonly webhook_verified_at: Date | string | null;
  readonly is_active: boolean;
  readonly created_at: Date | string;
  readonly updated_at: Date | string;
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
  readonly created_at: Date | string;
  readonly updated_at: Date | string;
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
  readonly start_at: Date | string;
  readonly end_at: Date | string;
  readonly reason: string | null;
  readonly created_at: Date | string;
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
  readonly human_takeover_until: Date | string | null;
  readonly human_takeover_reason: string | null;
  readonly no_show_count: number;
  readonly created_at: Date | string;
  readonly updated_at: Date | string;
}

interface BookingRow {
  readonly id: string;
  readonly tenant_id: string;
  readonly customer_id: string;
  readonly service_id: string;
  readonly addon_service_ids: ReadonlyArray<string> | null;
  readonly addon_snapshots: ReadonlyArray<BookingAddonSnapshotDto> | null;
  readonly staff_slot_index: number;
  readonly start_at: Date | string;
  readonly end_at: Date | string;
  readonly total_duration_minutes: number;
  readonly status: BookingStatus;
  readonly source: BookingSource;
  readonly service_name_snapshot: string;
  readonly price_twd_snapshot: number;
  readonly customer_note: string | null;
  readonly merchant_note: string | null;
  readonly idempotency_key: string | null;
  readonly confirmed_at: Date | string | null;
  readonly cancelled_at: Date | string | null;
  readonly created_at: Date | string;
  readonly updated_at: Date | string;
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
  readonly created_at: Date | string;
}

interface ReminderJobRow {
  readonly id: string;
  readonly tenant_id: string;
  readonly booking_id: string;
  readonly reminder_type: string;
  readonly scheduled_at: Date | string;
  readonly status: ReminderStatus;
  readonly retry_count: number;
  readonly last_error: string | null;
  readonly sent_at: Date | string | null;
  readonly created_at: Date | string;
  readonly updated_at: Date | string;
}

interface AiUsageQuotaRow {
  readonly id: string;
  readonly tenant_id: string;
  readonly billing_month: string;
  readonly quota_limit: number;
  readonly used_count: number;
  readonly total_input_tokens: string | number;
  readonly total_output_tokens: string | number;
  readonly alert_80_sent_at: Date | string | null;
  readonly alert_100_sent_at: Date | string | null;
  readonly updated_at: Date | string;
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
  readonly created_at: Date | string;
}

// ============================================================================
// Helpers & Mappers
// ============================================================================

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : val;
}

function toIsoOrNull(val: Date | string | null): string | null {
  if (val === null) return null;
  return val instanceof Date ? val.toISOString() : val;
}

function getPgErrorCode(err: unknown): string | undefined {
  if (err && typeof err === 'object' && 'code' in err) {
    const code = (err as PgErrorLike).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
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

function normalizeTimeHm(pgTime: string): string {
  return pgTime.length >= 5 ? pgTime.slice(0, 5) : pgTime;
}

function mapTenant(row: TenantRow): TenantRecord {
  return {
    id: row.id,
    ownerUserId: row.owner_user_id,
    name: row.name,
    slug: row.slug,
    timezone: row.timezone,
    plan: row.plan,
    status: row.status,
    maxStaffSlots: Number(row.max_staff_slots),
    reminderEnabled: row.reminder_enabled,
    reminderHoursBefore: Number(row.reminder_hours_before),
    paymentNotice: row.payment_notice,
    faqKnowledge: row.faq_knowledge,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapAuthUser(row: AuthUserRow): PostgresAuthUserRecord {
  return {
    id: row.id,
    email: row.email,
    passwordSalt: row.password_salt,
    passwordHash: row.password_hash,
    role: row.role,
    tenantId: row.tenant_id,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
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
    webhookVerifiedAt: toIsoOrNull(row.webhook_verified_at),
    isActive: row.is_active,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapService(row: ServiceRow): ServiceRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    serviceType: row.service_type,
    name: row.name,
    description: row.description,
    priceTwd: Number(row.price_twd),
    durationMinutes: Number(row.duration_minutes),
    bufferMinutes: Number(row.buffer_minutes),
    requiresRemovalOption: row.requires_removal_option,
    sortOrder: Number(row.sort_order),
    isActive: row.is_active,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapBusinessHour(row: BusinessHourRow): BusinessHourDto {
  const intervalNum = Number(row.slot_interval_minutes);
  const interval =
    intervalNum === 15 || intervalNum === 30 || intervalNum === 60
      ? (intervalNum as SlotIntervalMinutes)
      : 30;
  return {
    dayOfWeek: Number(row.day_of_week) as DayOfWeek,
    isClosed: row.is_closed,
    openTime: normalizeTimeHm(row.open_time),
    closeTime: normalizeTimeHm(row.close_time),
    slotIntervalMinutes: interval,
  };
}

function mapBlockedSlot(row: BlockedSlotRow): BlockedSlotRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    staffSlotIndex:
      row.staff_slot_index === null ? null : Number(row.staff_slot_index),
    startAt: toIso(row.start_at),
    endAt: toIso(row.end_at),
    reason: row.reason,
    createdAt: toIso(row.created_at),
  };
}

function mapCustomer(
  row: CustomerRow,
  lastLog?: { readonly preview: string; readonly createdAt: string },
): CustomerRecord {
  const tags = row.tags ?? [];
  const takeoverUntil = toIsoOrNull(row.human_takeover_until);
  const takeoverActive =
    takeoverUntil !== null && Date.parse(takeoverUntil) > Date.now();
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
    humanTakeoverUntil: takeoverUntil,
    humanTakeoverReason: row.human_takeover_reason,
    needsAttention,
    noShowCount: Number(row.no_show_count),
    lastMessagePreview: lastLog?.preview ?? null,
    lastInteractionAt: lastLog?.createdAt ?? toIso(row.updated_at),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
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
    staffSlotIndex: Number(row.staff_slot_index),
    startAt: toIso(row.start_at),
    endAt: toIso(row.end_at),
    totalDurationMinutes: Number(row.total_duration_minutes),
    status: row.status,
    source: row.source,
    serviceNameSnapshot: row.service_name_snapshot,
    priceTwdSnapshot: Number(row.price_twd_snapshot),
    customerNote: row.customer_note,
    merchantNote: row.merchant_note,
    idempotencyKey: row.idempotency_key,
    confirmedAt: toIsoOrNull(row.confirmed_at),
    cancelledAt: toIsoOrNull(row.cancelled_at),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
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
    tokenInput: Number(row.token_input),
    tokenOutput: Number(row.token_output),
    latencyMs: row.latency_ms === null ? null : Number(row.latency_ms),
    createdAt: toIso(row.created_at),
  };
}

function mapReminderJob(row: ReminderJobRow): ReminderJobRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    bookingId: row.booking_id,
    reminderType: row.reminder_type,
    scheduledAt: toIso(row.scheduled_at),
    status: row.status,
    retryCount: Number(row.retry_count),
    lastError: row.last_error,
    sentAt: toIsoOrNull(row.sent_at),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapAiQuota(row: AiUsageQuotaRow): AiUsageQuotaRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    billingMonth: row.billing_month,
    quotaLimit: Number(row.quota_limit),
    usedCount: Number(row.used_count),
    totalInputTokens: Number(row.total_input_tokens),
    totalOutputTokens: Number(row.total_output_tokens),
    alert80SentAt: toIsoOrNull(row.alert_80_sent_at),
    alert100SentAt: toIsoOrNull(row.alert_100_sent_at),
    updatedAt: toIso(row.updated_at),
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
    createdAt: toIso(row.created_at),
  };
}

// ============================================================================
// Idempotent Bootstrap DDL (Standalone PostgreSQL 16 — No Supabase Auth Dep)
// ============================================================================

const BOOTSTRAP_SCHEMA_SQL = `
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS btree_gist;

DO $$ BEGIN CREATE TYPE tenant_plan AS ENUM ('BASIC', 'PRO'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE tenant_status AS ENUM ('TRIAL', 'ACTIVE', 'SUSPENDED'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE service_type AS ENUM ('MAIN', 'ADDON'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE booking_status AS ENUM ('PENDING', 'CONFIRMED', 'RESCHEDULE_REQUESTED', 'CANCELLED', 'COMPLETED', 'NO_SHOW'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE booking_source AS ENUM ('LIFF', 'MANUAL', 'AI_ASSISTED'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE message_direction AS ENUM ('INBOUND', 'OUTBOUND'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE sender_type AS ENUM ('CUSTOMER', 'AI', 'MERCHANT', 'SYSTEM'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE delivery_channel AS ENUM ('REPLY', 'PUSH', 'NONE'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE reminder_status AS ENUM ('PENDING', 'PROCESSING', 'SENT', 'SKIPPED', 'FAILED'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE audit_level AS ENUM ('INFO', 'WARN', 'CRITICAL'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE audit_status AS ENUM ('SUCCESS', 'FAILURE', 'BLOCKED'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION prevent_audit_log_mutation()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only; UPDATE and DELETE are prohibited';
END;
$$;

CREATE TABLE IF NOT EXISTS tenants (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id         UUID NOT NULL UNIQUE,
  name                  VARCHAR(120) NOT NULL,
  slug                  VARCHAR(80) NOT NULL UNIQUE,
  timezone              VARCHAR(64) NOT NULL DEFAULT 'Asia/Taipei',
  plan                  tenant_plan NOT NULL DEFAULT 'BASIC',
  status                tenant_status NOT NULL DEFAULT 'TRIAL',
  max_staff_slots       SMALLINT NOT NULL DEFAULT 1 CHECK (max_staff_slots BETWEEN 1 AND 3),
  reminder_enabled      BOOLEAN NOT NULL DEFAULT TRUE,
  reminder_hours_before SMALLINT NOT NULL DEFAULT 24 CHECK (reminder_hours_before BETWEEN 1 AND 72),
  payment_notice        TEXT NULL,
  faq_knowledge         TEXT NULL CHECK (faq_knowledge IS NULL OR char_length(faq_knowledge) <= 3000),
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS auth_users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email         VARCHAR(255) NOT NULL UNIQUE,
  password_salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role          VARCHAR(32) NOT NULL DEFAULT 'MERCHANT_OWNER',
  tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS tenant_line_configs (
  id                              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                       UUID NOT NULL UNIQUE REFERENCES tenants(id) ON DELETE CASCADE,
  channel_id                      VARCHAR(64) NOT NULL,
  liff_id                         VARCHAR(64) NULL,
  channel_secret_encrypted        TEXT NOT NULL,
  channel_access_token_encrypted  TEXT NOT NULL,
  key_version                     VARCHAR(16) NOT NULL DEFAULT 'v1',
  bot_user_id                     VARCHAR(64) NULL,
  bot_display_name                VARCHAR(120) NULL,
  webhook_verified_at             TIMESTAMPTZ NULL,
  is_active                       BOOLEAN NOT NULL DEFAULT TRUE,
  created_at                      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at                      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS services (
  id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id               UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  service_type            service_type NOT NULL DEFAULT 'MAIN',
  name                    VARCHAR(120) NOT NULL,
  description             TEXT NULL,
  price_twd               INTEGER NOT NULL CHECK (price_twd BETWEEN 0 AND 99999),
  duration_minutes        SMALLINT NOT NULL CHECK (duration_minutes BETWEEN 15 AND 480 AND duration_minutes % 15 = 0),
  buffer_minutes          SMALLINT NOT NULL DEFAULT 0 CHECK (buffer_minutes BETWEEN 0 AND 120),
  requires_removal_option BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order              SMALLINT NOT NULL DEFAULT 0,
  is_active               BOOLEAN NOT NULL DEFAULT TRUE,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS business_hours (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  day_of_week           SMALLINT NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),
  is_closed             BOOLEAN NOT NULL DEFAULT FALSE,
  open_time             TIME NOT NULL DEFAULT '10:00',
  close_time            TIME NOT NULL DEFAULT '20:00',
  slot_interval_minutes SMALLINT NOT NULL DEFAULT 30 CHECK (slot_interval_minutes IN (15, 30, 60)),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_business_hours_tenant_day UNIQUE (tenant_id, day_of_week),
  CONSTRAINT chk_business_hours_range CHECK (is_closed = TRUE OR open_time < close_time)
);

CREATE TABLE IF NOT EXISTS blocked_slots (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  staff_slot_index SMALLINT NULL CHECK (staff_slot_index IS NULL OR staff_slot_index BETWEEN 1 AND 3),
  start_at         TIMESTAMPTZ NOT NULL,
  end_at           TIMESTAMPTZ NOT NULL CHECK (end_at > start_at),
  reason           VARCHAR(160) NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS customers (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  line_user_id          VARCHAR(64) NOT NULL,
  display_name          VARCHAR(120) NOT NULL,
  phone_encrypted       TEXT NULL,
  phone_masked          VARCHAR(20) NULL,
  notes                 TEXT NULL,
  tags                  TEXT[] NOT NULL DEFAULT '{}',
  human_takeover_until  TIMESTAMPTZ NULL,
  human_takeover_reason VARCHAR(200) NULL,
  no_show_count         INTEGER NOT NULL DEFAULT 0 CHECK (no_show_count >= 0),
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_customers_tenant_line_user UNIQUE (tenant_id, line_user_id)
);

CREATE TABLE IF NOT EXISTS bookings (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id              UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  customer_id            UUID NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  service_id             UUID NOT NULL REFERENCES services(id) ON DELETE RESTRICT,
  addon_service_ids      UUID[] NOT NULL DEFAULT '{}',
  addon_snapshots        JSONB NOT NULL DEFAULT '[]'::jsonb,
  staff_slot_index       SMALLINT NOT NULL DEFAULT 1 CHECK (staff_slot_index BETWEEN 1 AND 3),
  start_at               TIMESTAMPTZ NOT NULL,
  end_at                 TIMESTAMPTZ NOT NULL CHECK (end_at > start_at),
  total_duration_minutes SMALLINT NOT NULL CHECK (total_duration_minutes BETWEEN 15 AND 600),
  status                 booking_status NOT NULL DEFAULT 'PENDING',
  source                 booking_source NOT NULL DEFAULT 'LIFF',
  service_name_snapshot  VARCHAR(120) NOT NULL,
  price_twd_snapshot     INTEGER NOT NULL CHECK (price_twd_snapshot >= 0),
  customer_note          TEXT NULL CHECK (customer_note IS NULL OR char_length(customer_note) <= 200),
  merchant_note          TEXT NULL,
  idempotency_key        VARCHAR(128) NULL,
  confirmed_at           TIMESTAMPTZ NULL,
  cancelled_at           TIMESTAMPTZ NULL,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT no_overlapping_active_bookings
    EXCLUDE USING gist (
      tenant_id WITH =,
      staff_slot_index WITH =,
      tstzrange(start_at, end_at, '[)') WITH &&
    )
    WHERE (status IN ('PENDING', 'CONFIRMED', 'RESCHEDULE_REQUESTED'))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_bookings_tenant_idempotency
  ON bookings (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_bookings_tenant_start
  ON bookings (tenant_id, start_at DESC);

CREATE TABLE IF NOT EXISTS conversation_logs (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  customer_id      UUID NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  line_event_id    VARCHAR(128) NULL,
  direction        message_direction NOT NULL,
  sender_type      sender_type NOT NULL,
  delivery_channel delivery_channel NOT NULL DEFAULT 'NONE',
  content_redacted TEXT NOT NULL,
  ai_intent        VARCHAR(64) NULL,
  tool_calls_json  JSONB NULL,
  token_input      INTEGER NOT NULL DEFAULT 0 CHECK (token_input >= 0),
  token_output     INTEGER NOT NULL DEFAULT 0 CHECK (token_output >= 0),
  latency_ms       INTEGER NULL CHECK (latency_ms IS NULL OR latency_ms >= 0),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_conv_logs_history
  ON conversation_logs (tenant_id, customer_id, created_at DESC);

CREATE TABLE IF NOT EXISTS reminder_jobs (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  booking_id    UUID NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  reminder_type VARCHAR(32) NOT NULL DEFAULT 'PRE_VISIT_24H',
  scheduled_at  TIMESTAMPTZ NOT NULL,
  status        reminder_status NOT NULL DEFAULT 'PENDING',
  retry_count   SMALLINT NOT NULL DEFAULT 0 CHECK (retry_count BETWEEN 0 AND 5),
  last_error    TEXT NULL,
  sent_at       TIMESTAMPTZ NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_reminder_jobs_booking_type UNIQUE (booking_id, reminder_type)
);

CREATE INDEX IF NOT EXISTS idx_reminder_jobs_due
  ON reminder_jobs (status, scheduled_at)
  WHERE status IN ('PENDING', 'FAILED');

CREATE TABLE IF NOT EXISTS ai_usage_quotas (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  billing_month       CHAR(7) NOT NULL CHECK (billing_month ~ '^\\d{4}-\\d{2}$'),
  quota_limit         INTEGER NOT NULL CHECK (quota_limit >= 0),
  used_count          INTEGER NOT NULL DEFAULT 0 CHECK (used_count >= 0),
  total_input_tokens  BIGINT NOT NULL DEFAULT 0 CHECK (total_input_tokens >= 0),
  total_output_tokens BIGINT NOT NULL DEFAULT 0 CHECK (total_output_tokens >= 0),
  alert_80_sent_at    TIMESTAMPTZ NULL,
  alert_100_sent_at   TIMESTAMPTZ NULL,
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_ai_usage_quotas_tenant_month UNIQUE (tenant_id, billing_month)
);

CREATE TABLE IF NOT EXISTS processed_webhook_events (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  webhook_event_id VARCHAR(128) NOT NULL,
  event_type       VARCHAR(32) NOT NULL DEFAULT 'webhook',
  received_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at       TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '15 minutes'),
  CONSTRAINT uq_processed_webhook_events_tenant_event UNIQUE (tenant_id, webhook_event_id)
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         UUID NULL REFERENCES tenants(id) ON DELETE SET NULL,
  level             audit_level NOT NULL DEFAULT 'INFO',
  actor_user_id     VARCHAR(128) NULL,
  actor_role        VARCHAR(32) NOT NULL,
  action            VARCHAR(80) NOT NULL,
  status            audit_status NOT NULL,
  resource_type     VARCHAR(64) NOT NULL,
  resource_id       VARCHAR(128) NULL,
  sensitivity_level VARCHAR(4) NOT NULL DEFAULT 'L2' CHECK (sensitivity_level IN ('L1', 'L2', 'L3', 'L4')),
  source_ip         INET NULL,
  request_id        VARCHAR(128) NULL,
  http_method       VARCHAR(10) NULL,
  endpoint          VARCHAR(255) NULL,
  details           JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_tenant_created
  ON audit_logs (tenant_id, created_at DESC);

DROP TRIGGER IF EXISTS trg_audit_logs_append_only ON audit_logs;
CREATE TRIGGER trg_audit_logs_append_only
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION prevent_audit_log_mutation();
`;

function buildPoolConfig(connectionString: string): PoolConfig {
  const pgSslMode = (process.env.PGSSLMODE ?? '').trim().toLowerCase();
  let useSsl = false;

  if (pgSslMode === 'disable') {
    useSsl = false;
  } else if (
    pgSslMode === 'require' ||
    pgSslMode === 'verify-ca' ||
    pgSslMode === 'verify-full'
  ) {
    useSsl = true;
  } else {
    try {
      const parsed = new URL(connectionString);
      const sslParam = parsed.searchParams.get('sslmode')?.toLowerCase();
      const host = parsed.hostname.toLowerCase();
      const isLocalOrInternal =
        host === 'localhost' ||
        host === '127.0.0.1' ||
        host === '::1' ||
        host.endsWith('.railway.internal');
      useSsl = sslParam !== 'disable' && !isLocalOrInternal;
    } catch {
      useSsl = false;
    }
  }

  return {
    connectionString,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    ...(useSsl ? { ssl: { rejectUnauthorized: false } } : {}),
  };
}

// ============================================================================
// Native PostgreSQL Repository Implementation (Railway Postgres)
// ============================================================================

export class PostgresRepository implements BookMateRepository {
  private readonly pool: Pool;
  private schemaReadyPromise: Promise<void> | null = null;

  constructor(connectionString: string) {
    this.pool = new Pool(buildPoolConfig(connectionString));
  }

  /**
   * Idempotently bootstrap all extensions, enums, tables, indexes, and triggers once per process.
   */
  async ensureSchema(): Promise<void> {
    if (!this.schemaReadyPromise) {
      this.schemaReadyPromise = this.pool
        .query(BOOTSTRAP_SCHEMA_SQL)
        .then(() => undefined)
        .catch((err: unknown) => {
          this.schemaReadyPromise = null;
          throw err;
        });
    }
    return this.schemaReadyPromise;
  }

  // ---- Standalone Auth User Methods ----

  async hasAuthUserEmail(email: string): Promise<boolean> {
    await this.ensureSchema();
    const res = await this.pool.query<{ readonly exists: boolean }>(
      'SELECT EXISTS(SELECT 1 FROM auth_users WHERE LOWER(email) = LOWER($1)) AS exists',
      [email.trim()],
    );
    return res.rows[0]?.exists === true;
  }

  async findAuthUserByEmail(
    email: string,
  ): Promise<PostgresAuthUserRecord | null> {
    await this.ensureSchema();
    const res = await this.pool.query<AuthUserRow>(
      'SELECT * FROM auth_users WHERE LOWER(email) = LOWER($1) LIMIT 1',
      [email.trim()],
    );
    const row = res.rows[0];
    return row ? mapAuthUser(row) : null;
  }

  /**
   * Atomically register a new tenant, default 7-day business hours, and auth_users record
   * inside a single PostgreSQL transaction (ROLLBACK on failure).
   */
  async registerTenantWithAuthUser(params: {
    readonly tenant: TenantRecord;
    readonly email: string;
    readonly passwordSalt: string;
    readonly passwordHash: string;
    readonly role: 'MERCHANT_OWNER';
  }): Promise<PostgresAuthUserRecord> {
    await this.ensureSchema();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const { tenant } = params;
      await client.query(
        `INSERT INTO tenants (
           id, owner_user_id, name, slug, timezone, plan, status,
           max_staff_slots, reminder_enabled, reminder_hours_before,
           payment_notice, faq_knowledge
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
          tenant.id,
          tenant.ownerUserId,
          tenant.name,
          tenant.slug,
          tenant.timezone,
          tenant.plan,
          tenant.status,
          tenant.maxStaffSlots,
          tenant.reminderEnabled,
          tenant.reminderHoursBefore,
          tenant.paymentNotice,
          tenant.faqKnowledge,
        ],
      );

      for (const h of createDefaultBusinessHours()) {
        await client.query(
          `INSERT INTO business_hours (
             tenant_id, day_of_week, is_closed, open_time, close_time, slot_interval_minutes
           ) VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (tenant_id, day_of_week) DO NOTHING`,
          [
            tenant.id,
            h.dayOfWeek,
            h.isClosed,
            h.openTime,
            h.closeTime,
            h.slotIntervalMinutes,
          ],
        );
      }

      const authRes = await client.query<AuthUserRow>(
        `INSERT INTO auth_users (
           id, email, password_salt, password_hash, role, tenant_id
         ) VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING *`,
        [
          tenant.ownerUserId,
          params.email.trim().toLowerCase(),
          params.passwordSalt,
          params.passwordHash,
          params.role,
          tenant.id,
        ],
      );

      await client.query('COMMIT');
      const created = authRes.rows[0];
      if (!created) {
        throw new AppError('INTERNAL_SERVER_ERROR', 500, '帳號建立失敗。');
      }
      return mapAuthUser(created);
    } catch (err) {
      await client.query('ROLLBACK');
      if (getPgErrorCode(err) === '23505') {
        throw new AppError(
          'VALIDATION_ERROR',
          409,
          '此 Email 已被註冊，請改用登入。',
        );
      }
      if (err instanceof AppError) {
        throw err;
      }
      throw new AppError(
        'INTERNAL_SERVER_ERROR',
        500,
        '建立工作室帳號時發生資料庫錯誤，請稍後再試。',
      );
    } finally {
      client.release();
    }
  }

  // ---- Tenants ----

  async getTenantById(tenantId: string): Promise<TenantRecord | null> {
    if (!UUID_REGEX.test(tenantId)) {
      return null;
    }
    await this.ensureSchema();
    const res = await this.pool.query<TenantRow>(
      'SELECT * FROM tenants WHERE id = $1 LIMIT 1',
      [tenantId],
    );
    const row = res.rows[0];
    return row ? mapTenant(row) : null;
  }

  async getTenantByIdOrSlug(idOrSlug: string): Promise<TenantRecord | null> {
    await this.ensureSchema();
    if (UUID_REGEX.test(idOrSlug)) {
      const byId = await this.getTenantById(idOrSlug);
      if (byId) return byId;
    }
    const res = await this.pool.query<TenantRow>(
      'SELECT * FROM tenants WHERE slug = $1 LIMIT 1',
      [idOrSlug],
    );
    const row = res.rows[0];
    return row ? mapTenant(row) : null;
  }

  async listAllTenants(): Promise<ReadonlyArray<TenantRecord>> {
    await this.ensureSchema();
    const res = await this.pool.query<TenantRow>(
      'SELECT * FROM tenants ORDER BY created_at ASC',
    );
    return res.rows.map(mapTenant);
  }

  async createTenant(tenant: TenantRecord): Promise<TenantRecord> {
    await this.ensureSchema();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const res = await client.query<TenantRow>(
        `INSERT INTO tenants (
           id, owner_user_id, name, slug, timezone, plan, status,
           max_staff_slots, reminder_enabled, reminder_hours_before,
           payment_notice, faq_knowledge
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         RETURNING *`,
        [
          tenant.id,
          tenant.ownerUserId,
          tenant.name,
          tenant.slug,
          tenant.timezone,
          tenant.plan,
          tenant.status,
          tenant.maxStaffSlots,
          tenant.reminderEnabled,
          tenant.reminderHoursBefore,
          tenant.paymentNotice,
          tenant.faqKnowledge,
        ],
      );

      for (const h of createDefaultBusinessHours()) {
        await client.query(
          `INSERT INTO business_hours (
             tenant_id, day_of_week, is_closed, open_time, close_time, slot_interval_minutes
           ) VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (tenant_id, day_of_week) DO NOTHING`,
          [
            tenant.id,
            h.dayOfWeek,
            h.isClosed,
            h.openTime,
            h.closeTime,
            h.slotIntervalMinutes,
          ],
        );
      }

      await client.query('COMMIT');
      const row = res.rows[0];
      if (!row) {
        throw new AppError('INTERNAL_SERVER_ERROR', 500, '租戶建立失敗。');
      }
      return mapTenant(row);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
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
    await this.ensureSchema();
    const sets: string[] = [];
    const values: unknown[] = [tenantId];

    const addField = (col: string, val: unknown): void => {
      values.push(val);
      sets.push(`${col} = $${values.length}`);
    };

    if (patch.name !== undefined) addField('name', patch.name);
    if (patch.plan !== undefined) addField('plan', patch.plan);
    if (patch.status !== undefined) addField('status', patch.status);
    if (patch.maxStaffSlots !== undefined)
      addField('max_staff_slots', patch.maxStaffSlots);
    if (patch.reminderEnabled !== undefined)
      addField('reminder_enabled', patch.reminderEnabled);
    if (patch.reminderHoursBefore !== undefined)
      addField('reminder_hours_before', patch.reminderHoursBefore);
    if (patch.paymentNotice !== undefined)
      addField('payment_notice', patch.paymentNotice);
    if (patch.faqKnowledge !== undefined)
      addField('faq_knowledge', patch.faqKnowledge);

    if (sets.length === 0) {
      return this.getTenantById(tenantId);
    }

    sets.push('updated_at = NOW()');
    const res = await this.pool.query<TenantRow>(
      `UPDATE tenants SET ${sets.join(', ')} WHERE id = $1 RETURNING *`,
      values,
    );
    const row = res.rows[0];
    return row ? mapTenant(row) : null;
  }

  // ---- LINE Config ----

  async getLineConfig(tenantId: string): Promise<TenantLineConfigRecord | null> {
    await this.ensureSchema();
    const res = await this.pool.query<TenantLineConfigRow>(
      'SELECT * FROM tenant_line_configs WHERE tenant_id = $1 LIMIT 1',
      [tenantId],
    );
    const row = res.rows[0];
    return row ? mapLineConfig(row) : null;
  }

  async upsertLineConfig(
    config: TenantLineConfigRecord,
  ): Promise<TenantLineConfigRecord> {
    await this.ensureSchema();
    const res = await this.pool.query<TenantLineConfigRow>(
      `INSERT INTO tenant_line_configs (
         id, tenant_id, channel_id, liff_id,
         channel_secret_encrypted, channel_access_token_encrypted,
         key_version, bot_user_id, bot_display_name, webhook_verified_at, is_active
       ) VALUES ($1, $2, $3, $4, $5, $6, 'v1', $7, $8, $9, $10)
       ON CONFLICT (tenant_id) DO UPDATE SET
         channel_id = EXCLUDED.channel_id,
         liff_id = EXCLUDED.liff_id,
         channel_secret_encrypted = EXCLUDED.channel_secret_encrypted,
         channel_access_token_encrypted = EXCLUDED.channel_access_token_encrypted,
         bot_user_id = EXCLUDED.bot_user_id,
         bot_display_name = EXCLUDED.bot_display_name,
         webhook_verified_at = EXCLUDED.webhook_verified_at,
         is_active = EXCLUDED.is_active,
         updated_at = NOW()
       RETURNING *`,
      [
        config.id,
        config.tenantId,
        config.channelId,
        config.liffId,
        config.channelSecretEncrypted,
        config.channelAccessTokenEncrypted,
        config.botUserId,
        config.botDisplayName,
        config.webhookVerifiedAt,
        config.isActive,
      ],
    );
    const row = res.rows[0];
    if (!row) {
      throw new AppError('INTERNAL_SERVER_ERROR', 500, 'LINE 設定儲存失敗。');
    }
    return mapLineConfig(row);
  }

  async markWebhookVerified(tenantId: string, verifiedAt: string): Promise<void> {
    await this.ensureSchema();
    await this.pool.query(
      'UPDATE tenant_line_configs SET webhook_verified_at = $2, updated_at = NOW() WHERE tenant_id = $1',
      [tenantId, verifiedAt],
    );
  }

  // ---- Services ----

  async listServices(
    tenantId: string,
    options?: { readonly includeInactive?: boolean },
  ): Promise<ReadonlyArray<ServiceRecord>> {
    await this.ensureSchema();
    const includeInactive = options?.includeInactive ?? false;
    const res = includeInactive
      ? await this.pool.query<ServiceRow>(
          'SELECT * FROM services WHERE tenant_id = $1 ORDER BY sort_order ASC, name ASC',
          [tenantId],
        )
      : await this.pool.query<ServiceRow>(
          'SELECT * FROM services WHERE tenant_id = $1 AND is_active = TRUE ORDER BY sort_order ASC, name ASC',
          [tenantId],
        );
    return res.rows.map(mapService);
  }

  async getServiceById(
    tenantId: string,
    serviceId: string,
  ): Promise<ServiceRecord | null> {
    await this.ensureSchema();
    const res = await this.pool.query<ServiceRow>(
      'SELECT * FROM services WHERE tenant_id = $1 AND id = $2 LIMIT 1',
      [tenantId, serviceId],
    );
    const row = res.rows[0];
    return row ? mapService(row) : null;
  }

  async createService(service: ServiceRecord): Promise<ServiceRecord> {
    await this.ensureSchema();
    const res = await this.pool.query<ServiceRow>(
      `INSERT INTO services (
         id, tenant_id, service_type, name, description, price_twd,
         duration_minutes, buffer_minutes, requires_removal_option, sort_order, is_active
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING *`,
      [
        service.id,
        service.tenantId,
        service.serviceType,
        service.name,
        service.description,
        service.priceTwd,
        service.durationMinutes,
        service.bufferMinutes,
        service.requiresRemovalOption,
        service.sortOrder,
        service.isActive,
      ],
    );
    const row = res.rows[0];
    if (!row) {
      throw new AppError('INTERNAL_SERVER_ERROR', 500, '服務建立失敗。');
    }
    return mapService(row);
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
    await this.ensureSchema();
    const sets: string[] = [];
    const values: unknown[] = [tenantId, serviceId];

    const addField = (col: string, val: unknown): void => {
      values.push(val);
      sets.push(`${col} = $${values.length}`);
    };

    if (patch.serviceType !== undefined)
      addField('service_type', patch.serviceType);
    if (patch.name !== undefined) addField('name', patch.name);
    if (patch.description !== undefined)
      addField('description', patch.description);
    if (patch.priceTwd !== undefined) addField('price_twd', patch.priceTwd);
    if (patch.durationMinutes !== undefined)
      addField('duration_minutes', patch.durationMinutes);
    if (patch.bufferMinutes !== undefined)
      addField('buffer_minutes', patch.bufferMinutes);
    if (patch.requiresRemovalOption !== undefined)
      addField('requires_removal_option', patch.requiresRemovalOption);
    if (patch.sortOrder !== undefined) addField('sort_order', patch.sortOrder);
    if (patch.isActive !== undefined) addField('is_active', patch.isActive);

    if (sets.length === 0) {
      return this.getServiceById(tenantId, serviceId);
    }

    sets.push('updated_at = NOW()');
    const res = await this.pool.query<ServiceRow>(
      `UPDATE services SET ${sets.join(', ')} WHERE tenant_id = $1 AND id = $2 RETURNING *`,
      values,
    );
    const row = res.rows[0];
    return row ? mapService(row) : null;
  }

  async deleteService(
    tenantId: string,
    serviceId: string,
  ): Promise<{ readonly deleted: boolean; readonly softDeleted: boolean }> {
    await this.ensureSchema();
    const existing = await this.getServiceById(tenantId, serviceId);
    if (!existing) {
      return { deleted: false, softDeleted: false };
    }

    const refRes = await this.pool.query<{ readonly exists: boolean }>(
      `SELECT EXISTS(
         SELECT 1 FROM bookings
         WHERE tenant_id = $1
           AND (service_id = $2 OR $2::uuid = ANY(addon_service_ids))
       ) AS exists`,
      [tenantId, serviceId],
    );

    if (refRes.rows[0]?.exists === true) {
      await this.pool.query(
        'UPDATE services SET is_active = FALSE, updated_at = NOW() WHERE tenant_id = $1 AND id = $2',
        [tenantId, serviceId],
      );
      return { deleted: true, softDeleted: true };
    }

    try {
      await this.pool.query(
        'DELETE FROM services WHERE tenant_id = $1 AND id = $2',
        [tenantId, serviceId],
      );
      return { deleted: true, softDeleted: false };
    } catch (err) {
      if (getPgErrorCode(err) === '23503') {
        await this.pool.query(
          'UPDATE services SET is_active = FALSE, updated_at = NOW() WHERE tenant_id = $1 AND id = $2',
          [tenantId, serviceId],
        );
        return { deleted: true, softDeleted: true };
      }
      throw err;
    }
  }

  // ---- Business Hours ----

  async getBusinessHours(
    tenantId: string,
  ): Promise<ReadonlyArray<BusinessHourDto>> {
    await this.ensureSchema();
    const res = await this.pool.query<BusinessHourRow>(
      `SELECT day_of_week, is_closed, open_time::text, close_time::text, slot_interval_minutes
       FROM business_hours
       WHERE tenant_id = $1
       ORDER BY day_of_week ASC`,
      [tenantId],
    );
    if (res.rows.length === 0) {
      return createDefaultBusinessHours();
    }
    return res.rows.map(mapBusinessHour);
  }

  async replaceBusinessHours(
    tenantId: string,
    hours: ReadonlyArray<BusinessHourDto>,
  ): Promise<ReadonlyArray<BusinessHourDto>> {
    await this.ensureSchema();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      for (const h of hours) {
        await client.query(
          `INSERT INTO business_hours (
             tenant_id, day_of_week, is_closed, open_time, close_time, slot_interval_minutes, updated_at
           ) VALUES ($1, $2, $3, $4, $5, $6, NOW())
           ON CONFLICT (tenant_id, day_of_week) DO UPDATE SET
             is_closed = EXCLUDED.is_closed,
             open_time = EXCLUDED.open_time,
             close_time = EXCLUDED.close_time,
             slot_interval_minutes = EXCLUDED.slot_interval_minutes,
             updated_at = NOW()`,
          [
            tenantId,
            h.dayOfWeek,
            h.isClosed,
            h.openTime,
            h.closeTime,
            h.slotIntervalMinutes,
          ],
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
    return this.getBusinessHours(tenantId);
  }

  // ---- Blocked Slots ----

  async listBlockedSlots(
    tenantId: string,
    fromIso: string,
    toIso: string,
  ): Promise<ReadonlyArray<BlockedSlotRecord>> {
    await this.ensureSchema();
    const res = await this.pool.query<BlockedSlotRow>(
      `SELECT * FROM blocked_slots
       WHERE tenant_id = $1 AND start_at < $3 AND end_at > $2
       ORDER BY start_at ASC`,
      [tenantId, fromIso, toIso],
    );
    return res.rows.map(mapBlockedSlot);
  }

  async createBlockedSlot(slot: BlockedSlotRecord): Promise<BlockedSlotRecord> {
    await this.ensureSchema();
    const res = await this.pool.query<BlockedSlotRow>(
      `INSERT INTO blocked_slots (id, tenant_id, staff_slot_index, start_at, end_at, reason)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [
        slot.id,
        slot.tenantId,
        slot.staffSlotIndex,
        slot.startAt,
        slot.endAt,
        slot.reason,
      ],
    );
    const row = res.rows[0];
    if (!row) {
      throw new AppError('INTERNAL_SERVER_ERROR', 500, '公休時段建立失敗。');
    }
    return mapBlockedSlot(row);
  }

  async deleteBlockedSlot(tenantId: string, slotId: string): Promise<boolean> {
    await this.ensureSchema();
    const res = await this.pool.query(
      'DELETE FROM blocked_slots WHERE tenant_id = $1 AND id = $2',
      [tenantId, slotId],
    );
    return (res.rowCount ?? 0) > 0;
  }

  // ---- Customers ----

  async getCustomerById(
    tenantId: string,
    customerId: string,
  ): Promise<CustomerRecord | null> {
    await this.ensureSchema();
    const res = await this.pool.query<CustomerRow>(
      'SELECT * FROM customers WHERE tenant_id = $1 AND id = $2 LIMIT 1',
      [tenantId, customerId],
    );
    const row = res.rows[0];
    return row ? mapCustomer(row) : null;
  }

  async getCustomerByLineUserId(
    tenantId: string,
    lineUserId: string,
  ): Promise<CustomerRecord | null> {
    await this.ensureSchema();
    const res = await this.pool.query<CustomerRow>(
      'SELECT * FROM customers WHERE tenant_id = $1 AND line_user_id = $2 LIMIT 1',
      [tenantId, lineUserId],
    );
    const row = res.rows[0];
    return row ? mapCustomer(row) : null;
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
    await this.ensureSchema();
    const custRes = await this.pool.query<CustomerRow>(
      'SELECT * FROM customers WHERE tenant_id = $1 ORDER BY updated_at DESC',
      [tenantId],
    );

    const lastLogByCustomer = new Map<
      string,
      { readonly preview: string; readonly createdAt: string }
    >();

    if (custRes.rows.length > 0) {
      const logRes = await this.pool.query<{
        readonly customer_id: string;
        readonly content_redacted: string;
        readonly created_at: Date | string;
      }>(
        `SELECT DISTINCT ON (customer_id) customer_id, content_redacted, created_at
         FROM conversation_logs
         WHERE tenant_id = $1
         ORDER BY customer_id, created_at DESC`,
        [tenantId],
      );
      for (const l of logRes.rows) {
        lastLogByCustomer.set(l.customer_id, {
          preview: l.content_redacted.slice(0, 80),
          createdAt: toIso(l.created_at),
        });
      }
    }

    const nowMs = (options?.now ?? new Date()).getTime();
    const searchLower = options?.search?.trim().toLowerCase();

    return custRes.rows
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
    await this.ensureSchema();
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

    const res = await this.pool.query<CustomerRow>(
      `INSERT INTO customers (
         id, tenant_id, line_user_id, display_name,
         phone_encrypted, phone_masked, notes, tags,
         human_takeover_until, human_takeover_reason, no_show_count
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING *`,
      [
        customer.id,
        customer.tenantId,
        customer.lineUserId,
        customer.displayName,
        customer.phoneEncrypted,
        customer.phoneMasked,
        customer.notes,
        [...customer.tags],
        customer.humanTakeoverUntil,
        customer.humanTakeoverReason,
        customer.noShowCount,
      ],
    );
    const row = res.rows[0];
    if (!row) {
      throw new AppError('INTERNAL_SERVER_ERROR', 500, '顧客建立失敗。');
    }
    return mapCustomer(row);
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
    await this.ensureSchema();
    const sets: string[] = [];
    const values: unknown[] = [tenantId, customerId];

    const addField = (col: string, val: unknown): void => {
      values.push(val);
      sets.push(`${col} = $${values.length}`);
    };

    if (patch.displayName !== undefined)
      addField('display_name', patch.displayName);
    if (patch.phoneEncrypted !== undefined)
      addField('phone_encrypted', patch.phoneEncrypted);
    if (patch.phoneMasked !== undefined)
      addField('phone_masked', patch.phoneMasked);
    if (patch.notes !== undefined) addField('notes', patch.notes);
    if (patch.tags !== undefined) addField('tags', [...patch.tags]);
    if (patch.humanTakeoverUntil !== undefined)
      addField('human_takeover_until', patch.humanTakeoverUntil);
    if (patch.humanTakeoverReason !== undefined)
      addField('human_takeover_reason', patch.humanTakeoverReason);
    if (patch.noShowCount !== undefined)
      addField('no_show_count', patch.noShowCount);

    if (patch.needsAttention !== undefined && patch.tags === undefined) {
      const current = await this.getCustomerById(tenantId, customerId);
      if (current) {
        const tagSet = new Set(current.tags);
        if (patch.needsAttention) {
          tagSet.add('需人工接手');
        } else {
          tagSet.delete('需人工接手');
        }
        addField('tags', Array.from(tagSet));
      }
    }

    if (sets.length === 0) {
      return this.getCustomerById(tenantId, customerId);
    }

    sets.push('updated_at = NOW()');
    const res = await this.pool.query<CustomerRow>(
      `UPDATE customers SET ${sets.join(', ')} WHERE tenant_id = $1 AND id = $2 RETURNING *`,
      values,
    );
    const row = res.rows[0];
    return row ? mapCustomer(row) : null;
  }

  // ---- Bookings (Atomic + GiST Exclusion Constraint 23P01) ----

  async getBookingById(
    tenantId: string,
    bookingId: string,
  ): Promise<BookingRecord | null> {
    await this.ensureSchema();
    const res = await this.pool.query<BookingRow>(
      'SELECT * FROM bookings WHERE tenant_id = $1 AND id = $2 LIMIT 1',
      [tenantId, bookingId],
    );
    const row = res.rows[0];
    return row ? mapBooking(row) : null;
  }

  async findBookingByIdempotencyKey(
    tenantId: string,
    idempotencyKey: string,
  ): Promise<BookingRecord | null> {
    await this.ensureSchema();
    const res = await this.pool.query<BookingRow>(
      'SELECT * FROM bookings WHERE tenant_id = $1 AND idempotency_key = $2 LIMIT 1',
      [tenantId, idempotencyKey],
    );
    const row = res.rows[0];
    return row ? mapBooking(row) : null;
  }

  async listBookingsInRange(
    tenantId: string,
    fromIso: string,
    toIso: string,
    status?: BookingStatus,
  ): Promise<ReadonlyArray<BookingRecord>> {
    await this.ensureSchema();
    const res = status
      ? await this.pool.query<BookingRow>(
          `SELECT * FROM bookings
           WHERE tenant_id = $1 AND start_at < $3 AND end_at > $2 AND status = $4
           ORDER BY start_at ASC`,
          [tenantId, fromIso, toIso, status],
        )
      : await this.pool.query<BookingRow>(
          `SELECT * FROM bookings
           WHERE tenant_id = $1 AND start_at < $3 AND end_at > $2
           ORDER BY start_at ASC`,
          [tenantId, fromIso, toIso],
        );
    return res.rows.map(mapBooking);
  }

  async listCustomerBookings(
    tenantId: string,
    customerId: string,
  ): Promise<ReadonlyArray<BookingRecord>> {
    await this.ensureSchema();
    const res = await this.pool.query<BookingRow>(
      'SELECT * FROM bookings WHERE tenant_id = $1 AND customer_id = $2 ORDER BY start_at ASC',
      [tenantId, customerId],
    );
    return res.rows.map(mapBooking);
  }

  async insertBookingAtomic(booking: BookingRecord): Promise<BookingRecord> {
    await this.ensureSchema();
    if (booking.idempotencyKey) {
      const existing = await this.findBookingByIdempotencyKey(
        booking.tenantId,
        booking.idempotencyKey,
      );
      if (existing) {
        return existing;
      }
    }

    try {
      const res = await this.pool.query<BookingRow>(
        `INSERT INTO bookings (
           id, tenant_id, customer_id, service_id, addon_service_ids, addon_snapshots,
           staff_slot_index, start_at, end_at, total_duration_minutes,
           status, source, service_name_snapshot, price_twd_snapshot,
           customer_note, merchant_note, idempotency_key, confirmed_at, cancelled_at
         ) VALUES (
           $1, $2, $3, $4, $5::uuid[], $6::jsonb,
           $7, $8, $9, $10,
           $11, $12, $13, $14,
           $15, $16, $17, $18, $19
         )
         RETURNING *`,
        [
          booking.id,
          booking.tenantId,
          booking.customerId,
          booking.serviceId,
          [...booking.addonServiceIds],
          JSON.stringify(booking.addonSnapshots),
          booking.staffSlotIndex,
          booking.startAt,
          booking.endAt,
          booking.totalDurationMinutes,
          booking.status,
          booking.source,
          booking.serviceNameSnapshot,
          booking.priceTwdSnapshot,
          booking.customerNote,
          booking.merchantNote,
          booking.idempotencyKey,
          booking.confirmedAt,
          booking.cancelledAt,
        ],
      );
      const row = res.rows[0];
      if (!row) {
        throw new AppError('INTERNAL_SERVER_ERROR', 500, '預約建立失敗。');
      }
      return mapBooking(row);
    } catch (err) {
      const code = getPgErrorCode(err);
      if (code === '23P01') {
        throw new AppError(
          'BOOKING_SLOT_CONFLICT',
          409,
          '此時段剛剛已被預約，請選擇其他可用時段。',
        );
      }
      if (code === '23505' && booking.idempotencyKey) {
        const existing = await this.findBookingByIdempotencyKey(
          booking.tenantId,
          booking.idempotencyKey,
        );
        if (existing) {
          return existing;
        }
      }
      throw err;
    }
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
    await this.ensureSchema();
    const sets: string[] = [];
    const values: unknown[] = [tenantId, bookingId];

    const addField = (col: string, val: unknown): void => {
      values.push(val);
      sets.push(`${col} = $${values.length}`);
    };

    if (patch.status !== undefined) addField('status', patch.status);
    if (patch.startAt !== undefined) addField('start_at', patch.startAt);
    if (patch.endAt !== undefined) addField('end_at', patch.endAt);
    if (patch.staffSlotIndex !== undefined)
      addField('staff_slot_index', patch.staffSlotIndex);
    if (patch.merchantNote !== undefined)
      addField('merchant_note', patch.merchantNote);
    if (patch.confirmedAt !== undefined)
      addField('confirmed_at', patch.confirmedAt);
    if (patch.cancelledAt !== undefined)
      addField('cancelled_at', patch.cancelledAt);

    if (sets.length === 0) {
      return this.getBookingById(tenantId, bookingId);
    }

    sets.push('updated_at = NOW()');
    try {
      const res = await this.pool.query<BookingRow>(
        `UPDATE bookings SET ${sets.join(', ')} WHERE tenant_id = $1 AND id = $2 RETURNING *`,
        values,
      );
      const row = res.rows[0];
      return row ? mapBooking(row) : null;
    } catch (err) {
      if (getPgErrorCode(err) === '23P01') {
        throw new AppError(
          'BOOKING_SLOT_CONFLICT',
          409,
          '此時段剛剛已被預約，請選擇其他可用時段。',
        );
      }
      throw err;
    }
  }

  // ---- Conversation Logs & Rate Limiting ----

  async appendConversationLog(
    log: ConversationLogRecord,
  ): Promise<ConversationLogRecord> {
    await this.ensureSchema();
    const res = await this.pool.query<ConversationLogRow>(
      `INSERT INTO conversation_logs (
         id, tenant_id, customer_id, line_event_id, direction,
         sender_type, delivery_channel, content_redacted, ai_intent,
         tool_calls_json, token_input, token_output, latency_ms, created_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12, $13, $14)
       RETURNING *`,
      [
        log.id,
        log.tenantId,
        log.customerId,
        log.lineEventId,
        log.direction,
        log.senderType,
        log.deliveryChannel,
        log.contentRedacted,
        log.aiIntent,
        log.toolCallsJson ? JSON.stringify(log.toolCallsJson) : null,
        log.tokenInput,
        log.tokenOutput,
        log.latencyMs,
        log.createdAt,
      ],
    );
    const row = res.rows[0];
    if (!row) {
      throw new AppError('INTERNAL_SERVER_ERROR', 500, '對話紀錄寫入失敗。');
    }
    return mapConversationLog(row);
  }

  async listRecentConversationLogs(
    tenantId: string,
    customerId: string,
    limit: number,
    sinceIso?: string,
  ): Promise<ReadonlyArray<ConversationLogRecord>> {
    await this.ensureSchema();
    const res = sinceIso
      ? await this.pool.query<ConversationLogRow>(
          `SELECT * FROM conversation_logs
           WHERE tenant_id = $1 AND customer_id = $2 AND created_at >= $3
           ORDER BY created_at DESC
           LIMIT $4`,
          [tenantId, customerId, sinceIso, limit],
        )
      : await this.pool.query<ConversationLogRow>(
          `SELECT * FROM conversation_logs
           WHERE tenant_id = $1 AND customer_id = $2
           ORDER BY created_at DESC
           LIMIT $3`,
          [tenantId, customerId, limit],
        );
    return res.rows.map(mapConversationLog).reverse();
  }

  async countCustomerInboundMessagesSince(
    tenantId: string,
    customerId: string,
    sinceIso: string,
  ): Promise<number> {
    await this.ensureSchema();
    const res = await this.pool.query<{ readonly cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
       FROM conversation_logs
       WHERE tenant_id = $1 AND customer_id = $2 AND direction = 'INBOUND' AND created_at >= $3`,
      [tenantId, customerId, sinceIso],
    );
    return Number(res.rows[0]?.cnt ?? 0);
  }

  async countCustomerPushMessagesSince(
    tenantId: string,
    customerId: string,
    sinceIso: string,
  ): Promise<number> {
    await this.ensureSchema();
    const res = await this.pool.query<{ readonly cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
       FROM conversation_logs
       WHERE tenant_id = $1 AND customer_id = $2
         AND direction = 'OUTBOUND' AND delivery_channel = 'PUSH' AND created_at >= $3`,
      [tenantId, customerId, sinceIso],
    );
    return Number(res.rows[0]?.cnt ?? 0);
  }

  async countTenantAiConversationsInRange(
    tenantId: string,
    fromIso: string,
    toIso: string,
  ): Promise<number> {
    await this.ensureSchema();
    const res = await this.pool.query<{ readonly cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
       FROM conversation_logs
       WHERE tenant_id = $1 AND direction = 'OUTBOUND' AND sender_type = 'AI'
         AND created_at >= $2 AND created_at < $3`,
      [tenantId, fromIso, toIso],
    );
    return Number(res.rows[0]?.cnt ?? 0);
  }

  // ---- Webhook Event Deduplication ----

  async claimWebhookEvent(
    tenantId: string,
    webhookEventId: string,
    ttlMs: number = 15 * 60 * 1000,
    nowMs: number = Date.now(),
  ): Promise<boolean> {
    await this.ensureSchema();
    const receivedAt = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + ttlMs).toISOString();
    const res = await this.pool.query<{ readonly webhook_event_id: string }>(
      `INSERT INTO processed_webhook_events (tenant_id, webhook_event_id, event_type, received_at, expires_at)
       VALUES ($1, $2, 'webhook', $3, $4)
       ON CONFLICT (tenant_id, webhook_event_id) DO NOTHING
       RETURNING webhook_event_id`,
      [tenantId, webhookEventId, receivedAt, expiresAt],
    );
    return (res.rowCount ?? 0) > 0;
  }

  // ---- Reminder Jobs (FOR UPDATE SKIP LOCKED) ----

  async upsertReminderJob(job: ReminderJobRecord): Promise<ReminderJobRecord> {
    await this.ensureSchema();
    const res = await this.pool.query<ReminderJobRow>(
      `INSERT INTO reminder_jobs (
         id, tenant_id, booking_id, reminder_type, scheduled_at,
         status, retry_count, last_error, sent_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (booking_id, reminder_type) DO UPDATE SET
         scheduled_at = EXCLUDED.scheduled_at,
         status = EXCLUDED.status,
         retry_count = EXCLUDED.retry_count,
         last_error = EXCLUDED.last_error,
         sent_at = EXCLUDED.sent_at,
         updated_at = NOW()
       RETURNING *`,
      [
        job.id,
        job.tenantId,
        job.bookingId,
        job.reminderType,
        job.scheduledAt,
        job.status,
        job.retryCount,
        job.lastError,
        job.sentAt,
      ],
    );
    const row = res.rows[0];
    if (!row) {
      throw new AppError('INTERNAL_SERVER_ERROR', 500, '提醒任務排程失敗。');
    }
    return mapReminderJob(row);
  }

  async skipPendingRemindersForBooking(
    tenantId: string,
    bookingId: string,
  ): Promise<number> {
    await this.ensureSchema();
    const res = await this.pool.query(
      `UPDATE reminder_jobs
       SET status = 'SKIPPED', updated_at = NOW()
       WHERE tenant_id = $1 AND booking_id = $2 AND status IN ('PENDING', 'FAILED')`,
      [tenantId, bookingId],
    );
    return res.rowCount ?? 0;
  }

  async claimDueReminders(
    nowIso: string,
    limit: number,
  ): Promise<ReadonlyArray<ReminderJobRecord>> {
    await this.ensureSchema();
    const res = await this.pool.query<ReminderJobRow>(
      `UPDATE reminder_jobs
       SET status = 'PROCESSING', updated_at = NOW()
       WHERE id IN (
         SELECT r.id
         FROM reminder_jobs r
         WHERE r.status IN ('PENDING', 'FAILED')
           AND r.retry_count < 3
           AND r.scheduled_at <= $1
         ORDER BY r.scheduled_at ASC
         LIMIT $2
         FOR UPDATE OF r SKIP LOCKED
       )
       RETURNING *`,
      [nowIso, limit],
    );
    return res.rows.map(mapReminderJob);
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
    await this.ensureSchema();
    const sets: string[] = [];
    const values: unknown[] = [tenantId, jobId];

    const addField = (col: string, val: unknown): void => {
      values.push(val);
      sets.push(`${col} = $${values.length}`);
    };

    if (patch.status !== undefined) addField('status', patch.status);
    if (patch.retryCount !== undefined)
      addField('retry_count', patch.retryCount);
    if (patch.lastError !== undefined) addField('last_error', patch.lastError);
    if (patch.sentAt !== undefined) addField('sent_at', patch.sentAt);
    if (patch.scheduledAt !== undefined)
      addField('scheduled_at', patch.scheduledAt);

    if (sets.length === 0) {
      return null;
    }

    sets.push('updated_at = NOW()');
    const res = await this.pool.query<ReminderJobRow>(
      `UPDATE reminder_jobs SET ${sets.join(', ')} WHERE tenant_id = $1 AND id = $2 RETURNING *`,
      values,
    );
    const row = res.rows[0];
    return row ? mapReminderJob(row) : null;
  }

  async listReminderJobsForBooking(
    tenantId: string,
    bookingId: string,
  ): Promise<ReadonlyArray<ReminderJobRecord>> {
    await this.ensureSchema();
    const res = await this.pool.query<ReminderJobRow>(
      'SELECT * FROM reminder_jobs WHERE tenant_id = $1 AND booking_id = $2',
      [tenantId, bookingId],
    );
    return res.rows.map(mapReminderJob);
  }

  // ---- AI Usage Quotas (Atomic Upsert per SDD_SYSTEM.md §4.3) ----

  async getAiQuota(
    tenantId: string,
    billingMonth: string,
    defaultQuotaLimit: number = PLAN_QUOTA_DEFAULTS.BASIC.monthlyAiQuota,
  ): Promise<AiUsageQuotaRecord> {
    await this.ensureSchema();
    await this.pool.query(
      `INSERT INTO ai_usage_quotas (id, tenant_id, billing_month, quota_limit, used_count)
       VALUES ($1, $2, $3, $4, 0)
       ON CONFLICT (tenant_id, billing_month) DO NOTHING`,
      [crypto.randomUUID(), tenantId, billingMonth, defaultQuotaLimit],
    );
    const res = await this.pool.query<AiUsageQuotaRow>(
      'SELECT * FROM ai_usage_quotas WHERE tenant_id = $1 AND billing_month = $2 LIMIT 1',
      [tenantId, billingMonth],
    );
    const row = res.rows[0];
    if (!row) {
      throw new AppError('INTERNAL_SERVER_ERROR', 500, 'AI 額度紀錄查詢失敗。');
    }
    return mapAiQuota(row);
  }

  async tryAcquireAiQuota(
    tenantId: string,
    billingMonth: string,
    quotaLimit: number,
  ): Promise<QuotaAcquireResult> {
    await this.ensureSchema();
    const res = await this.pool.query<{
      readonly used_count: number;
      readonly quota_limit: number;
      readonly alert_80_sent_at: Date | string | null;
      readonly alert_100_sent_at: Date | string | null;
    }>(
      `INSERT INTO ai_usage_quotas (tenant_id, billing_month, quota_limit, used_count)
       VALUES ($1, $2, $3, 1)
       ON CONFLICT (tenant_id, billing_month) DO UPDATE
         SET used_count = ai_usage_quotas.used_count + 1,
             updated_at = NOW()
       WHERE ai_usage_quotas.used_count < ai_usage_quotas.quota_limit
       RETURNING used_count, quota_limit, alert_80_sent_at, alert_100_sent_at`,
      [tenantId, billingMonth, quotaLimit],
    );

    const acquiredRow = res.rows[0];
    if (!acquiredRow) {
      const current = await this.getAiQuota(tenantId, billingMonth, quotaLimit);
      const hit100Threshold = current.alert100SentAt === null;
      if (hit100Threshold) {
        await this.pool.query(
          `UPDATE ai_usage_quotas
           SET alert_100_sent_at = NOW(), updated_at = NOW()
           WHERE tenant_id = $1 AND billing_month = $2 AND alert_100_sent_at IS NULL`,
          [tenantId, billingMonth],
        );
      }
      return {
        acquired: false,
        usedCount: current.usedCount,
        quotaLimit: current.quotaLimit,
        hit80Threshold: false,
        hit100Threshold,
      };
    }

    const usedCount = Number(acquiredRow.used_count);
    const effectiveLimit = Number(acquiredRow.quota_limit);
    const ratio = effectiveLimit > 0 ? usedCount / effectiveLimit : 1;
    const hit80Threshold =
      ratio >= 0.8 && acquiredRow.alert_80_sent_at === null;
    const hit100Threshold =
      usedCount >= effectiveLimit && acquiredRow.alert_100_sent_at === null;

    if (hit80Threshold || hit100Threshold) {
      await this.pool.query(
        `UPDATE ai_usage_quotas
         SET alert_80_sent_at = CASE WHEN $3 THEN COALESCE(alert_80_sent_at, NOW()) ELSE alert_80_sent_at END,
             alert_100_sent_at = CASE WHEN $4 THEN COALESCE(alert_100_sent_at, NOW()) ELSE alert_100_sent_at END,
             updated_at = NOW()
         WHERE tenant_id = $1 AND billing_month = $2`,
        [tenantId, billingMonth, hit80Threshold, hit100Threshold],
      );
    }

    return {
      acquired: true,
      usedCount,
      quotaLimit: effectiveLimit,
      hit80Threshold,
      hit100Threshold,
    };
  }

  async releaseAiQuota(tenantId: string, billingMonth: string): Promise<void> {
    await this.ensureSchema();
    await this.pool.query(
      `UPDATE ai_usage_quotas
       SET used_count = GREATEST(0, used_count - 1), updated_at = NOW()
       WHERE tenant_id = $1 AND billing_month = $2`,
      [tenantId, billingMonth],
    );
  }

  async recordAiTokens(
    tenantId: string,
    billingMonth: string,
    quotaLimit: number,
    inputTokens: number,
    outputTokens: number,
  ): Promise<void> {
    await this.ensureSchema();
    await this.getAiQuota(tenantId, billingMonth, quotaLimit);
    await this.pool.query(
      `UPDATE ai_usage_quotas
       SET total_input_tokens = total_input_tokens + $3,
           total_output_tokens = total_output_tokens + $4,
           updated_at = NOW()
       WHERE tenant_id = $1 AND billing_month = $2`,
      [
        tenantId,
        billingMonth,
        Math.max(0, inputTokens),
        Math.max(0, outputTokens),
      ],
    );
  }

  async setAiQuotaLimit(
    tenantId: string,
    billingMonth: string,
    quotaLimit: number,
  ): Promise<AiUsageQuotaRecord> {
    await this.ensureSchema();
    await this.getAiQuota(tenantId, billingMonth, quotaLimit);
    const res = await this.pool.query<AiUsageQuotaRow>(
      `UPDATE ai_usage_quotas
       SET quota_limit = $3, updated_at = NOW()
       WHERE tenant_id = $1 AND billing_month = $2
       RETURNING *`,
      [tenantId, billingMonth, quotaLimit],
    );
    const row = res.rows[0];
    if (!row) {
      throw new AppError('INTERNAL_SERVER_ERROR', 500, '更新 AI 額度上限失敗。');
    }
    return mapAiQuota(row);
  }

  // ---- Audit Logs (Append-Only — NO update or delete methods) ----

  async appendAuditLog(entry: AuditLogEntryDto): Promise<void> {
    await this.ensureSchema();
    await this.pool.query(
      `INSERT INTO audit_logs (
         id, tenant_id, level, actor_user_id, actor_role,
         action, status, resource_type, resource_id, sensitivity_level,
         request_id, http_method, endpoint, details, created_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb, $15)`,
      [
        entry.id,
        entry.tenantId,
        entry.level,
        entry.actorUserId,
        entry.actorRole,
        entry.action,
        entry.status,
        entry.resourceType,
        entry.resourceId,
        entry.sensitivityLevel,
        entry.requestId,
        entry.httpMethod,
        entry.endpoint,
        JSON.stringify(entry.details),
        entry.createdAt,
      ],
    );
  }

  async listAuditLogs(
    tenantId: string | null,
    limit: number = 100,
  ): Promise<ReadonlyArray<AuditLogEntryDto>> {
    await this.ensureSchema();
    const res =
      tenantId === null
        ? await this.pool.query<AuditLogRow>(
            'SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT $1',
            [limit],
          )
        : await this.pool.query<AuditLogRow>(
            'SELECT * FROM audit_logs WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT $2',
            [tenantId, limit],
          );
    return res.rows.map(mapAuditLog).reverse();
  }
}
