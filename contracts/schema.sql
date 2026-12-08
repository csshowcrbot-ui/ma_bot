-- ============================================================================
-- BookMate AI (美約助手 AI) — Frozen PostgreSQL 16 Database Schema & RLS DDL
-- Version: v1.0 (Contracts Frozen — TASK-006)
-- Governance: Aligned with SDD_SYSTEM.md, SDD_SECURITY.md, SDD_UI.md, ADR-001..005
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Extensions
-- ----------------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- ----------------------------------------------------------------------------
-- 2. Enum Types
-- ----------------------------------------------------------------------------
DO $$ BEGIN
  CREATE TYPE tenant_plan AS ENUM ('BASIC', 'PRO');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE tenant_status AS ENUM ('TRIAL', 'ACTIVE', 'SUSPENDED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ADR-003: Distinguish single-select main services from multi-select add-ons
DO $$ BEGIN
  CREATE TYPE service_type AS ENUM ('MAIN', 'ADDON');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ADR-001: Canonical 6-state booking lifecycle
DO $$ BEGIN
  CREATE TYPE booking_status AS ENUM (
    'PENDING',
    'CONFIRMED',
    'RESCHEDULE_REQUESTED',
    'CANCELLED',
    'COMPLETED',
    'NO_SHOW'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE booking_source AS ENUM ('LIFF', 'MANUAL', 'AI_ASSISTED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE message_direction AS ENUM ('INBOUND', 'OUTBOUND');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE sender_type AS ENUM ('CUSTOMER', 'AI', 'MERCHANT', 'SYSTEM');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE delivery_channel AS ENUM ('REPLY', 'PUSH', 'NONE');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE reminder_status AS ENUM ('PENDING', 'PROCESSING', 'SENT', 'SKIPPED', 'FAILED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE audit_level AS ENUM ('INFO', 'WARN', 'CRITICAL');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE audit_status AS ENUM ('SUCCESS', 'FAILURE', 'BLOCKED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ----------------------------------------------------------------------------
-- 3. Security & Utility Helper Functions
-- ----------------------------------------------------------------------------

-- Standard updated_at trigger function
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

-- ADR-002 & ADR-004: Resolve current tenant_id ONLY from transaction-local
-- setting (SET LOCAL app.current_tenant_id) or JWT app_metadata.tenant_id.
-- NEVER reads user_metadata.
CREATE OR REPLACE FUNCTION app_current_tenant_id()
RETURNS UUID
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  v_local_tenant TEXT;
  v_jwt_tenant TEXT;
BEGIN
  v_local_tenant := NULLIF(current_setting('app.current_tenant_id', TRUE), '');
  IF v_local_tenant IS NOT NULL THEN
    RETURN v_local_tenant::UUID;
  END IF;

  BEGIN
    v_jwt_tenant := NULLIF((auth.jwt() -> 'app_metadata' ->> 'tenant_id'), '');
  EXCEPTION WHEN undefined_function THEN
    v_jwt_tenant := NULL;
  END;

  IF v_jwt_tenant IS NOT NULL THEN
    RETURN v_jwt_tenant::UUID;
  END IF;

  RETURN NULL;
END;
$$;

-- Resolve current role ONLY from transaction-local setting or JWT app_metadata.role.
CREATE OR REPLACE FUNCTION app_current_role()
RETURNS TEXT
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  v_local_role TEXT;
  v_jwt_role TEXT;
BEGIN
  v_local_role := NULLIF(current_setting('app.current_role', TRUE), '');
  IF v_local_role IS NOT NULL THEN
    RETURN v_local_role;
  END IF;

  BEGIN
    v_jwt_role := NULLIF((auth.jwt() -> 'app_metadata' ->> 'role'), '');
  EXCEPTION WHEN undefined_function THEN
    v_jwt_role := NULL;
  END;

  RETURN COALESCE(v_jwt_role, '');
END;
$$;

-- Append-only guard for audit_logs (SDD_SECURITY.md §5.3)
CREATE OR REPLACE FUNCTION prevent_audit_log_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only; UPDATE and DELETE are prohibited';
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. Core Tables (12 Tables — ADR-002)
-- ----------------------------------------------------------------------------

-- 4.1 tenants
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

CREATE INDEX IF NOT EXISTS idx_tenants_owner_user_id ON tenants (owner_user_id);
CREATE INDEX IF NOT EXISTS idx_tenants_status ON tenants (status);

DROP TRIGGER IF EXISTS trg_tenants_updated_at ON tenants;
CREATE TRIGGER trg_tenants_updated_at
  BEFORE UPDATE ON tenants
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 4.2 tenant_line_configs (L4 encrypted credentials — never exposed directly to browser)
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

CREATE INDEX IF NOT EXISTS idx_tenant_line_configs_tenant_id ON tenant_line_configs (tenant_id);

DROP TRIGGER IF EXISTS trg_tenant_line_configs_updated_at ON tenant_line_configs;
CREATE TRIGGER trg_tenant_line_configs_updated_at
  BEFORE UPDATE ON tenant_line_configs
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 4.3 services (ADR-003: supports MAIN and ADDON service_type)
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

CREATE INDEX IF NOT EXISTS idx_services_tenant_active
  ON services (tenant_id, is_active, service_type, sort_order);

DROP TRIGGER IF EXISTS trg_services_updated_at ON services;
CREATE TRIGGER trg_services_updated_at
  BEFORE UPDATE ON services
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 4.4 business_hours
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

DROP TRIGGER IF EXISTS trg_business_hours_updated_at ON business_hours;
CREATE TRIGGER trg_business_hours_updated_at
  BEFORE UPDATE ON business_hours
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 4.5 blocked_slots
CREATE TABLE IF NOT EXISTS blocked_slots (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  staff_slot_index SMALLINT NULL CHECK (staff_slot_index IS NULL OR staff_slot_index BETWEEN 1 AND 3),
  start_at         TIMESTAMPTZ NOT NULL,
  end_at           TIMESTAMPTZ NOT NULL CHECK (end_at > start_at),
  reason           VARCHAR(160) NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_blocked_slots_tenant_range
  ON blocked_slots USING gist (tenant_id, tstzrange(start_at, end_at, '[)'));

-- 4.6 customers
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

CREATE INDEX IF NOT EXISTS idx_customers_tenant_takeover
  ON customers (tenant_id, human_takeover_until)
  WHERE human_takeover_until IS NOT NULL;

DROP TRIGGER IF EXISTS trg_customers_updated_at ON customers;
CREATE TRIGGER trg_customers_updated_at
  BEFORE UPDATE ON customers
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 4.7 bookings (with ADR-003 add-on support & GiST anti-overbooking exclusion)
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

CREATE INDEX IF NOT EXISTS idx_bookings_customer_upcoming
  ON bookings (tenant_id, customer_id, start_at)
  WHERE status IN ('PENDING', 'CONFIRMED', 'RESCHEDULE_REQUESTED');

DROP TRIGGER IF EXISTS trg_bookings_updated_at ON bookings;
CREATE TRIGGER trg_bookings_updated_at
  BEFORE UPDATE ON bookings
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 4.8 conversation_logs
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

CREATE UNIQUE INDEX IF NOT EXISTS uq_conv_logs_tenant_line_event
  ON conversation_logs (tenant_id, line_event_id)
  WHERE line_event_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_conv_logs_rate_limit
  ON conversation_logs (tenant_id, customer_id, created_at DESC)
  WHERE direction = 'INBOUND';

CREATE INDEX IF NOT EXISTS idx_conv_logs_history
  ON conversation_logs (tenant_id, customer_id, created_at DESC);

-- 4.9 reminder_jobs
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

DROP TRIGGER IF EXISTS trg_reminder_jobs_updated_at ON reminder_jobs;
CREATE TRIGGER trg_reminder_jobs_updated_at
  BEFORE UPDATE ON reminder_jobs
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 4.10 ai_usage_quotas
CREATE TABLE IF NOT EXISTS ai_usage_quotas (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  billing_month       CHAR(7) NOT NULL CHECK (billing_month ~ '^\d{4}-\d{2}$'),
  quota_limit         INTEGER NOT NULL CHECK (quota_limit >= 0),
  used_count          INTEGER NOT NULL DEFAULT 0 CHECK (used_count >= 0),
  total_input_tokens  BIGINT NOT NULL DEFAULT 0 CHECK (total_input_tokens >= 0),
  total_output_tokens BIGINT NOT NULL DEFAULT 0 CHECK (total_output_tokens >= 0),
  alert_80_sent_at    TIMESTAMPTZ NULL,
  alert_100_sent_at   TIMESTAMPTZ NULL,
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_ai_usage_quotas_tenant_month UNIQUE (tenant_id, billing_month)
);

DROP TRIGGER IF EXISTS trg_ai_usage_quotas_updated_at ON ai_usage_quotas;
CREATE TRIGGER trg_ai_usage_quotas_updated_at
  BEFORE UPDATE ON ai_usage_quotas
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 4.11 processed_webhook_events (SDD_SECURITY.md §2.1 — Replay Protection & Idempotency)
CREATE TABLE IF NOT EXISTS processed_webhook_events (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  webhook_event_id VARCHAR(128) NOT NULL,
  event_type       VARCHAR(32) NOT NULL,
  received_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at       TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '15 minutes'),
  CONSTRAINT uq_processed_webhook_events_tenant_event UNIQUE (tenant_id, webhook_event_id)
);

CREATE INDEX IF NOT EXISTS idx_processed_webhook_events_expires
  ON processed_webhook_events (expires_at);

-- 4.12 audit_logs (SDD_SECURITY.md §5.3 — Append-Only Security & Business Audit Trail)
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

CREATE INDEX IF NOT EXISTS idx_audit_logs_action_created
  ON audit_logs (action, created_at DESC);

DROP TRIGGER IF EXISTS trg_audit_logs_append_only ON audit_logs;
CREATE TRIGGER trg_audit_logs_append_only
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION prevent_audit_log_mutation();

-- ----------------------------------------------------------------------------
-- 5. Atomic Booking RPC (Concurrency Control & Anti-Overbooking)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION create_booking_atomic(
  p_tenant_id         UUID,
  p_customer_id       UUID,
  p_service_id        UUID,
  p_start_at          TIMESTAMPTZ,
  p_addon_service_ids UUID[] DEFAULT '{}',
  p_source            booking_source DEFAULT 'LIFF',
  p_customer_note     TEXT DEFAULT NULL,
  p_merchant_note     TEXT DEFAULT NULL,
  p_idempotency_key   VARCHAR(128) DEFAULT NULL
)
RETURNS bookings
LANGUAGE plpgsql
AS $$
DECLARE
  v_tenant           tenants%ROWTYPE;
  v_main_service     services%ROWTYPE;
  v_existing         bookings%ROWTYPE;
  v_booking          bookings%ROWTYPE;
  v_local_start      TIMESTAMP;
  v_local_end        TIMESTAMP;
  v_local_date       DATE;
  v_day_of_week      SMALLINT;
  v_bh               business_hours%ROWTYPE;
  v_addon_count      INTEGER := 0;
  v_addon_duration   INTEGER := 0;
  v_addon_price      INTEGER := 0;
  v_addon_snapshots  JSONB := '[]'::jsonb;
  v_total_duration   SMALLINT;
  v_total_price      INTEGER;
  v_end_at           TIMESTAMPTZ;
  v_slot_idx         SMALLINT;
  v_chosen_slot      SMALLINT := NULL;
  v_reminder_at      TIMESTAMPTZ;
  v_dedup_addons     UUID[];
BEGIN
  -- 1. Validate tenant
  SELECT * INTO v_tenant
  FROM tenants
  WHERE id = p_tenant_id
    AND status IN ('TRIAL', 'ACTIVE');

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RESOURCE_NOT_FOUND: tenant not found or inactive'
      USING ERRCODE = 'P0002';
  END IF;

  -- 2. Acquire transaction-scoped advisory lock for (tenant, local_date)
  v_local_start := p_start_at AT TIME ZONE v_tenant.timezone;
  v_local_date := v_local_start::DATE;
  PERFORM pg_advisory_xact_lock(hashtext(p_tenant_id::TEXT || ':' || v_local_date::TEXT));

  -- 3. Idempotency check
  IF p_idempotency_key IS NOT NULL THEN
    SELECT * INTO v_existing
    FROM bookings
    WHERE tenant_id = p_tenant_id
      AND idempotency_key = p_idempotency_key;

    IF FOUND THEN
      RETURN v_existing;
    END IF;
  END IF;

  -- 4. Validate main service
  SELECT * INTO v_main_service
  FROM services
  WHERE id = p_service_id
    AND tenant_id = p_tenant_id
    AND is_active = TRUE
    AND service_type = 'MAIN';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RESOURCE_NOT_FOUND: active main service not found'
      USING ERRCODE = 'P0002';
  END IF;

  -- 5. Validate and snapshot add-on services (ADR-003)
  SELECT COALESCE(array_agg(DISTINCT u), '{}') INTO v_dedup_addons
  FROM unnest(COALESCE(p_addon_service_ids, '{}')) AS u;

  IF cardinality(v_dedup_addons) > 0 THEN
    SELECT
      COUNT(*),
      COALESCE(SUM(duration_minutes), 0),
      COALESCE(SUM(price_twd), 0),
      COALESCE(
        jsonb_agg(
          jsonb_build_object(
            'serviceId', id,
            'name', name,
            'priceTwd', price_twd,
            'durationMinutes', duration_minutes
          )
          ORDER BY sort_order, name
        ),
        '[]'::jsonb
      )
    INTO v_addon_count, v_addon_duration, v_addon_price, v_addon_snapshots
    FROM services
    WHERE tenant_id = p_tenant_id
      AND id = ANY(v_dedup_addons)
      AND is_active = TRUE
      AND service_type = 'ADDON';

    IF v_addon_count <> cardinality(v_dedup_addons) THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: one or more addon services are invalid or inactive'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  -- 6. Compute total duration, price, and end_at (including main buffer_minutes)
  v_total_duration := (v_main_service.duration_minutes + v_addon_duration)::SMALLINT;
  v_total_price := v_main_service.price_twd + v_addon_price;
  v_end_at := p_start_at + make_interval(mins => v_total_duration + v_main_service.buffer_minutes);
  v_local_end := v_end_at AT TIME ZONE v_tenant.timezone;

  -- 7. Validate business hours (must stay within same local business day)
  v_day_of_week := EXTRACT(DOW FROM v_local_start)::SMALLINT;

  SELECT * INTO v_bh
  FROM business_hours
  WHERE tenant_id = p_tenant_id
    AND day_of_week = v_day_of_week;

  IF NOT FOUND
     OR v_bh.is_closed = TRUE
     OR v_local_end::DATE <> v_local_date
     OR v_local_start::TIME < v_bh.open_time
     OR v_local_end::TIME > v_bh.close_time THEN
    RAISE EXCEPTION 'BOOKING_SLOT_CONFLICT: requested slot is outside business hours'
      USING ERRCODE = '23P01';
  END IF;

  -- 8. Check full-store blocked slots
  IF EXISTS (
    SELECT 1
    FROM blocked_slots
    WHERE tenant_id = p_tenant_id
      AND staff_slot_index IS NULL
      AND tstzrange(start_at, end_at, '[)') && tstzrange(p_start_at, v_end_at, '[)')
  ) THEN
    RAISE EXCEPTION 'BOOKING_SLOT_CONFLICT: store is closed during requested slot'
      USING ERRCODE = '23P01';
  END IF;

  -- 9. Scan available staff_slot_index (1..max_staff_slots)
  FOR v_slot_idx IN 1..v_tenant.max_staff_slots LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM blocked_slots
      WHERE tenant_id = p_tenant_id
        AND staff_slot_index = v_slot_idx
        AND tstzrange(start_at, end_at, '[)') && tstzrange(p_start_at, v_end_at, '[)')
    ) AND NOT EXISTS (
      SELECT 1
      FROM bookings
      WHERE tenant_id = p_tenant_id
        AND staff_slot_index = v_slot_idx
        AND status IN ('PENDING', 'CONFIRMED', 'RESCHEDULE_REQUESTED')
        AND tstzrange(start_at, end_at, '[)') && tstzrange(p_start_at, v_end_at, '[)')
    ) THEN
      v_chosen_slot := v_slot_idx;
      EXIT;
    END IF;
  END LOOP;

  IF v_chosen_slot IS NULL THEN
    RAISE EXCEPTION 'BOOKING_SLOT_CONFLICT: no available staff slot'
      USING ERRCODE = '23P01';
  END IF;

  -- 10. Insert booking (also guarded by GiST constraint no_overlapping_active_bookings)
  INSERT INTO bookings (
    tenant_id,
    customer_id,
    service_id,
    addon_service_ids,
    addon_snapshots,
    staff_slot_index,
    start_at,
    end_at,
    total_duration_minutes,
    status,
    source,
    service_name_snapshot,
    price_twd_snapshot,
    customer_note,
    merchant_note,
    idempotency_key
  )
  VALUES (
    p_tenant_id,
    p_customer_id,
    p_service_id,
    v_dedup_addons,
    v_addon_snapshots,
    v_chosen_slot,
    p_start_at,
    v_end_at,
    v_total_duration,
    'PENDING',
    p_source,
    v_main_service.name,
    v_total_price,
    p_customer_note,
    p_merchant_note,
    p_idempotency_key
  )
  RETURNING * INTO v_booking;

  -- 11. Schedule pre-visit reminder job if enabled and scheduled time is in the future
  IF v_tenant.reminder_enabled = TRUE THEN
    v_reminder_at := p_start_at - make_interval(hours => v_tenant.reminder_hours_before);
    IF v_reminder_at > NOW() THEN
      INSERT INTO reminder_jobs (
        tenant_id,
        booking_id,
        reminder_type,
        scheduled_at,
        status
      )
      VALUES (
        p_tenant_id,
        v_booking.id,
        'PRE_VISIT_24H',
        v_reminder_at,
        'PENDING'
      )
      ON CONFLICT (booking_id, reminder_type) DO NOTHING;
    END IF;
  END IF;

  RETURN v_booking;
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. Row-Level Security (ENABLE + FORCE RLS on ALL 12 Tables — ADR-002 / SEC-02)
-- ----------------------------------------------------------------------------

ALTER TABLE tenants                  ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants                  FORCE ROW LEVEL SECURITY;

ALTER TABLE tenant_line_configs      ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_line_configs      FORCE ROW LEVEL SECURITY;

ALTER TABLE services                 ENABLE ROW LEVEL SECURITY;
ALTER TABLE services                 FORCE ROW LEVEL SECURITY;

ALTER TABLE business_hours           ENABLE ROW LEVEL SECURITY;
ALTER TABLE business_hours           FORCE ROW LEVEL SECURITY;

ALTER TABLE blocked_slots            ENABLE ROW LEVEL SECURITY;
ALTER TABLE blocked_slots            FORCE ROW LEVEL SECURITY;

ALTER TABLE customers                ENABLE ROW LEVEL SECURITY;
ALTER TABLE customers                FORCE ROW LEVEL SECURITY;

ALTER TABLE bookings                 ENABLE ROW LEVEL SECURITY;
ALTER TABLE bookings                 FORCE ROW LEVEL SECURITY;

ALTER TABLE conversation_logs        ENABLE ROW LEVEL SECURITY;
ALTER TABLE conversation_logs        FORCE ROW LEVEL SECURITY;

ALTER TABLE reminder_jobs            ENABLE ROW LEVEL SECURITY;
ALTER TABLE reminder_jobs            FORCE ROW LEVEL SECURITY;

ALTER TABLE ai_usage_quotas          ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_usage_quotas          FORCE ROW LEVEL SECURITY;

ALTER TABLE processed_webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE processed_webhook_events FORCE ROW LEVEL SECURITY;

ALTER TABLE audit_logs               ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs               FORCE ROW LEVEL SECURITY;

-- 6.1 tenants policies
DROP POLICY IF EXISTS tenants_isolation_select ON tenants;
CREATE POLICY tenants_isolation_select ON tenants
  FOR SELECT
  USING (id = app_current_tenant_id() OR app_current_role() = 'SYS_ADMIN');

DROP POLICY IF EXISTS tenants_isolation_update ON tenants;
CREATE POLICY tenants_isolation_update ON tenants
  FOR UPDATE
  USING (id = app_current_tenant_id() OR app_current_role() = 'SYS_ADMIN')
  WITH CHECK (id = app_current_tenant_id() OR app_current_role() = 'SYS_ADMIN');

DROP POLICY IF EXISTS tenants_isolation_insert ON tenants;
CREATE POLICY tenants_isolation_insert ON tenants
  FOR INSERT
  WITH CHECK (app_current_role() IN ('SYS_ADMIN', 'SERVICE_ROLE') OR id = app_current_tenant_id());

-- 6.2 tenant_line_configs policies (Server-side transaction context ONLY; never direct browser PostgREST)
DROP POLICY IF EXISTS tenant_line_configs_server_only ON tenant_line_configs;
CREATE POLICY tenant_line_configs_server_only ON tenant_line_configs
  FOR ALL
  USING (
    NULLIF(current_setting('app.current_tenant_id', TRUE), '') IS NOT NULL
    AND tenant_id = current_setting('app.current_tenant_id', TRUE)::UUID
  )
  WITH CHECK (
    NULLIF(current_setting('app.current_tenant_id', TRUE), '') IS NOT NULL
    AND tenant_id = current_setting('app.current_tenant_id', TRUE)::UUID
  );

-- 6.3 Standard tenant_id isolation policies
DROP POLICY IF EXISTS services_tenant_isolation ON services;
CREATE POLICY services_tenant_isolation ON services
  FOR ALL
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

DROP POLICY IF EXISTS business_hours_tenant_isolation ON business_hours;
CREATE POLICY business_hours_tenant_isolation ON business_hours
  FOR ALL
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

DROP POLICY IF EXISTS blocked_slots_tenant_isolation ON blocked_slots;
CREATE POLICY blocked_slots_tenant_isolation ON blocked_slots
  FOR ALL
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

DROP POLICY IF EXISTS customers_tenant_isolation ON customers;
CREATE POLICY customers_tenant_isolation ON customers
  FOR ALL
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

DROP POLICY IF EXISTS bookings_tenant_isolation ON bookings;
CREATE POLICY bookings_tenant_isolation ON bookings
  FOR ALL
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

DROP POLICY IF EXISTS conversation_logs_tenant_isolation ON conversation_logs;
CREATE POLICY conversation_logs_tenant_isolation ON conversation_logs
  FOR ALL
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

DROP POLICY IF EXISTS reminder_jobs_tenant_isolation ON reminder_jobs;
CREATE POLICY reminder_jobs_tenant_isolation ON reminder_jobs
  FOR ALL
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

DROP POLICY IF EXISTS ai_usage_quotas_tenant_isolation ON ai_usage_quotas;
CREATE POLICY ai_usage_quotas_tenant_isolation ON ai_usage_quotas
  FOR ALL
  USING (tenant_id = app_current_tenant_id() OR app_current_role() = 'SYS_ADMIN')
  WITH CHECK (tenant_id = app_current_tenant_id() OR app_current_role() = 'SYS_ADMIN');

DROP POLICY IF EXISTS processed_webhook_events_tenant_isolation ON processed_webhook_events;
CREATE POLICY processed_webhook_events_tenant_isolation ON processed_webhook_events
  FOR ALL
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

-- 6.4 audit_logs policies (Append-Only: SELECT + INSERT only; UPDATE/DELETE blocked by RLS + Trigger)
DROP POLICY IF EXISTS audit_logs_select_policy ON audit_logs;
CREATE POLICY audit_logs_select_policy ON audit_logs
  FOR SELECT
  USING (
    app_current_role() = 'SYS_ADMIN'
    OR (tenant_id IS NOT NULL AND tenant_id = app_current_tenant_id())
  );

DROP POLICY IF EXISTS audit_logs_insert_policy ON audit_logs;
CREATE POLICY audit_logs_insert_policy ON audit_logs
  FOR INSERT
  WITH CHECK (
    app_current_role() IN ('SYS_ADMIN', 'SERVICE_ROLE')
    OR tenant_id IS NULL
    OR tenant_id = app_current_tenant_id()
  );

-- 6.5 Revoke direct browser PostgREST access to L4 encrypted credentials table (if Supabase roles exist)
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE tenant_line_configs FROM anon;
    REVOKE UPDATE, DELETE ON TABLE audit_logs FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE tenant_line_configs FROM authenticated;
    REVOKE UPDATE, DELETE ON TABLE audit_logs FROM authenticated;
  END IF;
END $$;
