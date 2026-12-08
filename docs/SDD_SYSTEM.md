# SDD_SYSTEM.md — 美約助手 AI（BookMate AI）系統架構設計規格書

> **版本**：v1.0 (MVP)  
> **建立日期**：2026-12-07  
> **作者角色**：Principal System Architect  
> **基準文件**：`PRD.md`（v1.0）、`AGENTS.md`  
> **目標**：以低成本多租戶 Serverless 架構（Zero-Burn）支撐台灣美業個人工作室之 LINE 24 小時 AI 自動預約、LIFF 快速預約與防爽約提醒服務。

---

## 1. 系統整體架構

### 1.1 技術棧選型與低成本設計原則

| 層級 | 選型技術 | 選型理由與成本控制策略 |
| :--- | :--- | :--- |
| **全端應用框架** | Next.js 15+ App Router (TypeScript) | 單一程式碼庫同時提供店家後台（SSR/CSR）、LIFF 預約頁與 REST API Route Handlers，減少維運與部署成本。 |
| **運算與託管** | Vercel Serverless / Cloudflare Workers (Node.js Compat) | 按量計費、零閒置成本；MVP 階段可運行於低階付費方案（$20/月內）並支撐數百租戶。 |
| **資料庫與認證** | Supabase (PostgreSQL 16 + Auth + RLS) | 原生支援 `btree_gist` 排他約束防超賣、Row Level Security（RLS）多租戶隔離與內建 Email/Google Auth，免自建 Auth 伺服器。 |
| **通訊與互動介面** | LINE Messaging API + LINE LIFF SDK v2 | 消費者免下載 App；透過「Reply API 優先」策略最大化免費對話額度。 |
| **AI 推論引擎** | Gemini 2.5 Flash（主）/ GPT-4o-mini（備援） | 具原生 Function Calling、繁體中文語意佳且極低單價；搭配租戶月額度與 Token 上限，單租戶月成本壓在 NT$30 以內。 |
| **排程引擎** | Vercel Cron / Cloudflare Cron Triggers | 零額外 MQ / Worker 主機費用，定時觸發 `/api/cron/reminders` 批次處理防爽約提醒。 |

### 1.2 系統整體架構圖（Mermaid）

```mermaid
flowchart TB
    subgraph External["外部通道與使用者端"]
        Customer["消費者 (LINE App)"]
        Merchant["店家管理者 (Mobile / Desktop Browser)"]
        Admin["平台管理員 (SYS_ADMIN)"]
        LinePlatform["LINE Platform (Messaging API / LIFF)"]
        LLM["輕量 LLM API (Gemini Flash / GPT-4o-mini)"]
        CronScheduler["排程觸發器 (Vercel / Cloudflare Cron)"]
    end

    subgraph App["Next.js App Router (Serverless / TypeScript)"]
        subgraph UI["前端介面層"]
            LiffApp["LIFF 兩步預約頁 (/liff/[tenantId])"]
            MerchantPortal["店家管理後台 (/dashboard/*)"]
            AdminPortal["平台維運後台 (/admin/*)"]
        end

        subgraph API["API Route Handlers"]
            WebhookAPI["多租戶 Webhook (/api/webhook/[tenantId])"]
            LiffAPI["LIFF 預約與空檔 API (/api/liff/*)"]
            MerchantAPI["店家 CRUD 與測試 API (/api/merchant/*)"]
            CronAPI["防爽約排程 API (/api/cron/reminders)"]
            AdminAPI["平台管理 API (/api/admin/*)"]
        end

        subgraph Core["核心領域服務層 (Domain Services)"]
            LineGateway["LINE Gateway (簽章驗證 / Reply 優先 / Push 節流)"]
            AIOrchestrator["AI 對話狀態機 (Function Calling / 額度控管 / 人工靜默)"]
            SlotEngine["時段計算與防超賣引擎 (Availability + Booking Tx)"]
            ReminderService["防爽約提醒排程服務"]
            CryptoModule["憑證與 PII 加解密模組 (AES-256-GCM)"]
        end
    end

    subgraph Data["Supabase 基礎設施"]
        SupaAuth["Supabase Auth (JWT / Email / Google)"]
        SupaDB[("PostgreSQL 16 + RLS + btree_gist")]
    end

    Customer <-->|"聊天 / Postback / LIFF"| LinePlatform
    LinePlatform -->|"Webhook POST + HMAC 簽章"| WebhookAPI
    LineGateway -->|"Reply API (優先免費) / Push API (受控)"| LinePlatform
    Customer -->|"開啟 LIFF WebView"| LiffApp
    LiffApp -->|"LIFF ID Token"| LiffAPI
    Merchant -->|"HTTPS + JWT"| MerchantPortal --> MerchantAPI
    Admin -->|"HTTPS + Admin JWT"| AdminPortal --> AdminAPI
    CronScheduler -->|"Bearer CRON_SECRET (每 15 分鐘)"| CronAPI

    WebhookAPI --> LineGateway
    WebhookAPI --> AIOrchestrator
    AIOrchestrator <-->|"Tool Calling / 對話生成"| LLM
    AIOrchestrator --> SlotEngine
    LiffAPI --> SlotEngine
    MerchantAPI --> SlotEngine
    MerchantAPI --> LineGateway
    CronAPI --> ReminderService --> LineGateway

    MerchantPortal -.->|"登入驗證"| SupaAuth
    MerchantAPI -.->|"驗證 JWT"| SupaAuth
    AdminAPI -.->|"驗證角色"| SupaAuth

    LineGateway --> CryptoModule
    SlotEngine --> SupaDB
    AIOrchestrator --> SupaDB
    ReminderService --> SupaDB
    MerchantAPI --> SupaDB
    AdminAPI --> SupaDB
```

### 1.3 模組職責邊界

- **`src/lib/line/`（LINE Gateway）**：負責 `X-Line-Signature` 驗簽、憑證解密、Reply/Push 路由決策、Flex Message 建構與錯誤重試。
- **`src/lib/ai/`（AI Orchestrator）**：封裝 LLM Provider 介面、System Prompt 組裝、Function Calling 工具派發、Rate Limit 檢查、額度原子扣減與 24 小時人工靜默判斷。
- **`src/lib/booking/`（Slot & Booking Engine）**：負責依據 `business_hours`、`blocked_slots` 與既有效 `bookings` 計算可用時段，以及執行防超賣交易寫入。
- **`src/lib/security/`（Crypto & Redaction）**：負責 LINE 憑證與顧客手機號碼的 AES-256-GCM 加解密，以及結構化日誌之 PII 脫敏遮罩。
- **`src/lib/db/`（Supabase Client & Repositories）**：嚴格區分「使用者上下文 Client（走 RLS）」與「Server Service Role Client（僅限 Webhook、LIFF、Cron 內部使用，且所有查詢必帶 `tenant_id` 過濾）」。

---

## 2. 完整資料庫 Schema 設計（PostgreSQL / Supabase）

### 2.1 設計通用規範

1. **主鍵型別**：全表統一使用 `UUID`（`DEFAULT gen_random_uuid()`），避免自增整數洩漏租戶規模與遭列舉（IDOR 防護）。
2. **多租戶隔離（Row-Level Multi-Tenancy）**：所有業務表皆具備 `tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE`；於 Supabase 啟用 **RLS（Row Level Security）**，店家後台透過使用者 JWT 自動過濾 `tenant_id`。
3. **時間與時區**：資料庫所有時間點一律使用 `TIMESTAMPTZ` 以 **UTC** 儲存；營業時間（`TIME`）搭配 `tenants.timezone`（預設 `Asia/Taipei`）於應用層換算。
4. **個資保護（PII）**：LINE 憑證（Secret / Access Token）與顧客手機號碼嚴禁明文儲存，一律使用 AES-256-GCM 加密儲存，並僅保留遮罩版本供列表顯示。

### 2.2 實體關聯圖（ER Diagram）

```mermaid
erDiagram
    tenants ||--o| tenant_line_configs : "has_one"
    tenants ||--o{ services : "offers"
    tenants ||--o{ business_hours : "defines"
    tenants ||--o{ blocked_slots : "blocks"
    tenants ||--o{ customers : "serves"
    tenants ||--o{ bookings : "owns"
    tenants ||--o{ conversation_logs : "records"
    tenants ||--o{ reminder_jobs : "schedules"
    tenants ||--o{ ai_usage_quotas : "tracks"

    customers ||--o{ bookings : "makes"
    customers ||--o{ conversation_logs : "sends_receives"
    services ||--o{ bookings : "booked_for"
    bookings ||--o{ reminder_jobs : "triggers"
```

### 2.3 核心資料表定義

> 註：正式 DDL 檔案將於人類核准規格後，於 `DESIGNING` 階段凍結至 `contracts/`。以下定義為唯一設計藍圖。

#### 2.3.1 必要 PostgreSQL 擴充功能與 Enum 型別

```sql
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TYPE tenant_plan AS ENUM ('BASIC', 'PRO');
CREATE TYPE tenant_status AS ENUM ('TRIAL', 'ACTIVE', 'SUSPENDED');
CREATE TYPE booking_status AS ENUM (
  'PENDING',              -- 已建立，待預約前確認
  'CONFIRMED',            -- 客人點擊準時赴約或店家手動確認
  'RESCHEDULE_REQUESTED', -- 客人點擊申請改期，待店家處理
  'CANCELLED',            -- 已取消（釋放時段）
  'COMPLETED',            -- 已完課/完作
  'NO_SHOW'               -- 爽約
);
CREATE TYPE booking_source AS ENUM ('LIFF', 'MANUAL', 'AI_ASSISTED');
CREATE TYPE message_direction AS ENUM ('INBOUND', 'OUTBOUND');
CREATE TYPE sender_type AS ENUM ('CUSTOMER', 'AI', 'MERCHANT', 'SYSTEM');
CREATE TYPE delivery_channel AS ENUM ('REPLY', 'PUSH', 'NONE');
CREATE TYPE reminder_status AS ENUM ('PENDING', 'PROCESSING', 'SENT', 'SKIPPED', 'FAILED');
```

#### 2.3.2 `tenants`（租戶／店家主檔）

| 欄位名稱 | 型別 | 約束 / 預設值 | 說明 |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | `PRIMARY KEY DEFAULT gen_random_uuid()` | 租戶唯一識別碼（亦作為 Webhook 路徑參數） |
| `owner_user_id` | `UUID` | `NOT NULL UNIQUE` | 關聯 `auth.users(id)`，店家主理人帳號 |
| `name` | `VARCHAR(120)` | `NOT NULL` | 店家／工作室名稱 |
| `slug` | `VARCHAR(80)` | `NOT NULL UNIQUE` | 短網址識別碼（小寫英數與連字號） |
| `timezone` | `VARCHAR(64)` | `NOT NULL DEFAULT 'Asia/Taipei'` | IANA 時區 |
| `plan` | `tenant_plan` | `NOT NULL DEFAULT 'BASIC'` | 訂閱方案（`BASIC`: 1人/1500則；`PRO`: 3人/5000則） |
| `status` | `tenant_status` | `NOT NULL DEFAULT 'TRIAL'` | 租戶營運狀態 |
| `max_staff_slots` | `SMALLINT` | `NOT NULL DEFAULT 1 CHECK (max_staff_slots BETWEEN 1 AND 3)` | 同時段最大可接待人數（設計師數） |
| `reminder_hours_before` | `SMALLINT` | `NOT NULL DEFAULT 24 CHECK (reminder_hours_before BETWEEN 1 AND 72)` | 防爽約提醒提前小時數 |
| `payment_notice` | `TEXT` | `NULL` | 付款方式說明（如匯款帳號/現場現金，MVP 不串金流） |
| `faq_knowledge` | `TEXT` | `NULL` | 店家自訂常見問題與注意事項（注入 AI Prompt，上限 3,000 字） |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | 建立時間 |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | 更新時間 |

- **索引**：`idx_tenants_owner_user_id (owner_user_id)`、`idx_tenants_status (status)`。

#### 2.3.3 `tenant_line_configs`（LINE OA 憑證與綁定設定）

| 欄位名稱 | 型別 | 約束 / 預設值 | 說明 |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | `PRIMARY KEY DEFAULT gen_random_uuid()` | 設定主鍵 |
| `tenant_id` | `UUID` | `NOT NULL UNIQUE REFERENCES tenants(id) ON DELETE CASCADE` | 1:1 對應租戶 |
| `channel_id` | `VARCHAR(64)` | `NOT NULL` | LINE Messaging API Channel ID |
| `liff_id` | `VARCHAR(64)` | `NULL` | 店家或平台共用 LIFF App ID |
| `channel_secret_encrypted` | `TEXT` | `NOT NULL` | AES-256-GCM 密文（`v1:<iv>:<tag>:<ciphertext>`） |
| `channel_access_token_encrypted` | `TEXT` | `NOT NULL` | AES-256-GCM 密文 |
| `bot_user_id` | `VARCHAR(64)` | `NULL` | 連線測試後回寫之 LINE Bot User ID |
| `bot_display_name` | `VARCHAR(120)` | `NULL` | 連線測試後回寫之 LINE OA 名稱 |
| `webhook_verified_at` | `TIMESTAMPTZ` | `NULL` | 最近一次 Webhook / 連線測試成功時間 |
| `is_active` | `BOOLEAN` | `NOT NULL DEFAULT TRUE` | 是否啟用 LINE 整合 |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | 建立時間 |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | 更新時間 |

- **索引**：`idx_tenant_line_configs_tenant_id (tenant_id)`。

#### 2.3.4 `services`（服務項目與價目表）

| 欄位名稱 | 型別 | 約束 / 預設值 | 說明 |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | `PRIMARY KEY DEFAULT gen_random_uuid()` | 服務主鍵 |
| `tenant_id` | `UUID` | `NOT NULL REFERENCES tenants(id) ON DELETE CASCADE` | 所屬租戶 |
| `name` | `VARCHAR(120)` | `NOT NULL` | 服務名稱（如「單色凝膠」、「單色凝膠+卸甲」） |
| `description` | `TEXT` | `NULL` | 服務說明與注意事項 |
| `price_twd` | `INTEGER` | `NOT NULL CHECK (price_twd >= 0)` | 價格（新台幣整數） |
| `duration_minutes` | `SMALLINT` | `NOT NULL CHECK (duration_minutes BETWEEN 15 AND 480)` | 服務所需分鐘數（建議 15 分鐘倍數） |
| `buffer_minutes` | `SMALLINT` | `NOT NULL DEFAULT 0 CHECK (buffer_minutes BETWEEN 0 AND 120)` | 服務後整理／消毒緩衝時間（計入佔用時段） |
| `requires_removal_option` | `BOOLEAN` | `NOT NULL DEFAULT FALSE` | 是否提示卸甲／前置加購選項 |
| `sort_order` | `SMALLINT` | `NOT NULL DEFAULT 0` | 顯示排序 |
| `is_active` | `BOOLEAN` | `NOT NULL DEFAULT TRUE` | 是否開放預約（軟刪除保留歷史預約關聯） |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | 建立時間 |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | 更新時間 |

- **索引**：`idx_services_tenant_active (tenant_id, is_active, sort_order)`。

#### 2.3.5 `business_hours`（每週固定營業時間）

| 欄位名稱 | 型別 | 約束 / 預設值 | 說明 |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | `PRIMARY KEY DEFAULT gen_random_uuid()` | 主鍵 |
| `tenant_id` | `UUID` | `NOT NULL REFERENCES tenants(id) ON DELETE CASCADE` | 所屬租戶 |
| `day_of_week` | `SMALLINT` | `NOT NULL CHECK (day_of_week BETWEEN 0 AND 6)` | 星期（0=週日, 1=週一 ... 6=週六） |
| `is_closed` | `BOOLEAN` | `NOT NULL DEFAULT FALSE` | 當日是否公休 |
| `open_time` | `TIME` | `NOT NULL DEFAULT '10:00'` | 開始營業時間（租戶當地時間） |
| `close_time` | `TIME` | `NOT NULL DEFAULT '20:00'` | 結束營業時間（約束：`is_closed = TRUE OR open_time < close_time`） |
| `slot_interval_minutes` | `SMALLINT` | `NOT NULL DEFAULT 30 CHECK (slot_interval_minutes IN (15, 30, 60))` | 可預約起始時間間隔（例如每 30 分鐘一格） |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | 更新時間 |

- **唯一約束**：`UNIQUE (tenant_id, day_of_week)`。

#### 2.3.6 `blocked_slots`（特定公休與封鎖時段）

| 欄位名稱 | 型別 | 約束 / 預設值 | 說明 |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | `PRIMARY KEY DEFAULT gen_random_uuid()` | 主鍵 |
| `tenant_id` | `UUID` | `NOT NULL REFERENCES tenants(id) ON DELETE CASCADE` | 所屬租戶 |
| `staff_slot_index` | `SMALLINT` | `NULL CHECK (staff_slot_index IS NULL OR staff_slot_index BETWEEN 1 AND 3)` | `NULL` 代表全店公休；指定數字代表特定設計師休假 |
| `start_at` | `TIMESTAMPTZ` | `NOT NULL` | 封鎖起始時間（UTC） |
| `end_at` | `TIMESTAMPTZ` | `NOT NULL CHECK (end_at > start_at)` | 封鎖結束時間（UTC） |
| `reason` | `VARCHAR(160)` | `NULL` | 公休原因（如「出國進修」、「內部清潔」） |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | 建立時間 |

- **索引**：`idx_blocked_slots_tenant_range ON blocked_slots USING gist (tenant_id, tstzrange(start_at, end_at, '[)'))`。

#### 2.3.7 `customers`（消費者主檔）

| 欄位名稱 | 型別 | 約束 / 預設值 | 說明 |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | `PRIMARY KEY DEFAULT gen_random_uuid()` | 消費者主鍵 |
| `tenant_id` | `UUID` | `NOT NULL REFERENCES tenants(id) ON DELETE CASCADE` | 所屬租戶（同一 LINE 用戶在不同店家獨立隔離） |
| `line_user_id` | `VARCHAR(64)` | `NOT NULL` | LINE User ID（`U...`），手動建立無 LINE 客人可使用 `MANUAL:<uuid>` |
| `display_name` | `VARCHAR(120)` | `NOT NULL` | LINE 顯示名稱或店家稱呼 |
| `phone_encrypted` | `TEXT` | `NULL` | AES-256-GCM 加密後手機號碼 |
| `phone_masked` | `VARCHAR(20)` | `NULL` | 遮罩手機（如 `0912-***-678`），供行事曆列表顯示 |
| `notes` | `TEXT` | `NULL` | 店家客情備註（過敏史、偏好款式） |
| `tags` | `TEXT[]` | `NOT NULL DEFAULT '{}'` | 客情標籤（如 `{"熟客", "易遲到"}`） |
| `human_takeover_until` | `TIMESTAMPTZ` | `NULL` | 人工接管靜默截止時間（大於 `NOW()` 時 AI 強制靜默） |
| `human_takeover_reason` | `VARCHAR(200)` | `NULL` | 觸發人工接管之原因摘要 |
| `no_show_count` | `INTEGER` | `NOT NULL DEFAULT 0` | 歷史爽約累計次數 |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | 建立時間 |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | 更新時間 |

- **唯一約束**：`UNIQUE (tenant_id, line_user_id)`。
- **索引**：`idx_customers_tenant_takeover (tenant_id, human_takeover_until) WHERE human_takeover_until IS NOT NULL`。

#### 2.3.8 `bookings`（預約訂單主表）

| 欄位名稱 | 型別 | 約束 / 預設值 | 說明 |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | `PRIMARY KEY DEFAULT gen_random_uuid()` | 預約訂單主鍵 |
| `tenant_id` | `UUID` | `NOT NULL REFERENCES tenants(id) ON DELETE CASCADE` | 所屬租戶 |
| `customer_id` | `UUID` | `NOT NULL REFERENCES customers(id) ON DELETE RESTRICT` | 預約消費者 |
| `service_id` | `UUID` | `NOT NULL REFERENCES services(id) ON DELETE RESTRICT` | 預約服務項目 |
| `staff_slot_index` | `SMALLINT` | `NOT NULL DEFAULT 1 CHECK (staff_slot_index BETWEEN 1 AND 3)` | 佔用之設計師軌位（基礎版固定 1） |
| `start_at` | `TIMESTAMPTZ` | `NOT NULL` | 預約開始時間（UTC） |
| `end_at` | `TIMESTAMPTZ` | `NOT NULL CHECK (end_at > start_at)` | 預約結束時間（含 `duration_minutes + buffer_minutes`） |
| `status` | `booking_status` | `NOT NULL DEFAULT 'PENDING'` | 預約狀態 |
| `source` | `booking_source` | `NOT NULL DEFAULT 'LIFF'` | 預約來源（LIFF / 店家手動 / AI 輔助） |
| `service_name_snapshot` | `VARCHAR(120)` | `NOT NULL` | 建立當下之服務名稱快照（防日後改名影響歷史） |
| `price_twd_snapshot` | `INTEGER` | `NOT NULL CHECK (price_twd_snapshot >= 0)` | 建立當下之價格快照 |
| `customer_note` | `TEXT` | `NULL` | 消費者備註（例如「需卸他店凝膠」） |
| `merchant_note` | `TEXT` | `NULL` | 店家內部備註（消費者不可見） |
| `idempotency_key` | `VARCHAR(128)` | `NULL` | 前端送出之冪等鍵（防連點重複下單） |
| `confirmed_at` | `TIMESTAMPTZ` | `NULL` | 客人確認赴約時間 |
| `cancelled_at` | `TIMESTAMPTZ` | `NULL` | 取消時間 |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | 建立時間 |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | 更新時間 |

- **防超賣核心約束（Database-Level Exclusion Constraint）**：
  ```sql
  ALTER TABLE bookings
    ADD CONSTRAINT no_overlapping_active_bookings
    EXCLUDE USING gist (
      tenant_id WITH =,
      staff_slot_index WITH =,
      tstzrange(start_at, end_at, '[)') WITH &&
    )
    WHERE (status IN ('PENDING', 'CONFIRMED', 'RESCHEDULE_REQUESTED'));
  ```
- **其他約束與索引**：
  - `UNIQUE (tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL`
  - `idx_bookings_tenant_start (tenant_id, start_at DESC)`（行事曆區間查詢）
  - `idx_bookings_customer_upcoming (tenant_id, customer_id, start_at) WHERE status IN ('PENDING', 'CONFIRMED', 'RESCHEDULE_REQUESTED')`

#### 2.3.9 `conversation_logs`（LINE 對話與 AI 互動稽核紀錄）

| 欄位名稱 | 型別 | 約束 / 預設值 | 說明 |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | `PRIMARY KEY DEFAULT gen_random_uuid()` | 紀錄主鍵 |
| `tenant_id` | `UUID` | `NOT NULL REFERENCES tenants(id) ON DELETE CASCADE` | 所屬租戶 |
| `customer_id` | `UUID` | `NOT NULL REFERENCES customers(id) ON DELETE CASCADE` | 對應消費者 |
| `line_event_id` | `VARCHAR(128)` | `NULL` | LINE Webhook `webhookEventId`（事件冪等去重鍵） |
| `direction` | `message_direction` | `NOT NULL` | `INBOUND`（收訊）/ `OUTBOUND`（發訊） |
| `sender_type` | `sender_type` | `NOT NULL` | `CUSTOMER` / `AI` / `MERCHANT` / `SYSTEM` |
| `delivery_channel` | `delivery_channel` | `NOT NULL DEFAULT 'NONE'` | `REPLY`（免費）/ `PUSH`（計費）/ `NONE`（收訊） |
| `content_redacted` | `TEXT` | `NOT NULL` | 已遮罩手機與敏感個資之對話內容摘要 |
| `ai_intent` | `VARCHAR(64)` | `NULL` | AI 識別意圖（如 `CHECK_AVAILABILITY`, `ASK_PRICE`, `COMPLAINT`） |
| `tool_calls_json` | `JSONB` | `NULL` | Function Calling 呼叫摘要（不含 PII） |
| `token_input` | `INTEGER` | `NOT NULL DEFAULT 0` | LLM Input Tokens |
| `token_output` | `INTEGER` | `NOT NULL DEFAULT 0` | LLM Output Tokens |
| `latency_ms` | `INTEGER` | `NULL` | 處理耗時（毫秒） |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | 建立時間 |

- **唯一約束與索引**：
  - `UNIQUE (tenant_id, line_event_id) WHERE line_event_id IS NOT NULL`（防止 LINE Webhook 重送重複扣額度或重複回覆）
  - `idx_conv_logs_rate_limit (tenant_id, customer_id, created_at DESC) WHERE direction = 'INBOUND'`（單一消費者 1 分鐘 5 次 Rate Limit 高速查詢）
  - `idx_conv_logs_history (tenant_id, customer_id, created_at DESC)`（撈取最近 6 則上下文）

#### 2.3.10 `reminder_jobs`（防爽約提醒排程表）

| 欄位名稱 | 型別 | 約束 / 預設值 | 說明 |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | `PRIMARY KEY DEFAULT gen_random_uuid()` | 任務主鍵 |
| `tenant_id` | `UUID` | `NOT NULL REFERENCES tenants(id) ON DELETE CASCADE` | 所屬租戶 |
| `booking_id` | `UUID` | `NOT NULL REFERENCES bookings(id) ON DELETE CASCADE` | 對應預約訂單 |
| `reminder_type` | `VARCHAR(32)` | `NOT NULL DEFAULT 'PRE_VISIT_24H'` | 提醒類型（保留未來擴充彈性） |
| `scheduled_at` | `TIMESTAMPTZ` | `NOT NULL` | 預計發送時間（`booking.start_at - tenant.reminder_hours_before`） |
| `status` | `reminder_status` | `NOT NULL DEFAULT 'PENDING'` | 任務狀態 |
| `retry_count` | `SMALLINT` | `NOT NULL DEFAULT 0` | 已重試次數（上限 3 次） |
| `last_error` | `TEXT` | `NULL` | 最近一次失敗錯誤代碼（不含憑證/PII） |
| `sent_at` | `TIMESTAMPTZ` | `NULL` | 實際推播完成時間 |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | 建立時間 |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | 更新時間 |

- **唯一約束與索引**：
  - `UNIQUE (booking_id, reminder_type)`（確保同一筆預約絕不重複推播防爽約訊息）
  - `idx_reminder_jobs_due (status, scheduled_at) WHERE status IN ('PENDING', 'FAILED')`（Cron 掃描專用部分索引）

#### 2.3.11 `ai_usage_quotas`（租戶月度 AI 額度控管表）

| 欄位名稱 | 型別 | 約束 / 預設值 | 說明 |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | `PRIMARY KEY DEFAULT gen_random_uuid()` | 主鍵 |
| `tenant_id` | `UUID` | `NOT NULL REFERENCES tenants(id) ON DELETE CASCADE` | 所屬租戶 |
| `billing_month` | `CHAR(7)` | `NOT NULL CHECK (billing_month ~ '^\d{4}-\d{2}$')` | 計費月份（如 `'2026-12'`，依租戶時區判定） |
| `quota_limit` | `INTEGER` | `NOT NULL` | 當月額度上限（`BASIC`: 1500、`PRO`: 5000） |
| `used_count` | `INTEGER` | `NOT NULL DEFAULT 0 CHECK (used_count >= 0)` | 當月已消耗 AI 回覆次數 |
| `total_input_tokens` | `BIGINT` | `NOT NULL DEFAULT 0` | 當月累計 Input Tokens |
| `total_output_tokens` | `BIGINT` | `NOT NULL DEFAULT 0` | 當月累計 Output Tokens |
| `alert_80_sent_at` | `TIMESTAMPTZ` | `NULL` | 達 80% 用量告警發送時間 |
| `alert_100_sent_at` | `TIMESTAMPTZ` | `NULL` | 達 100% 降級通知發送時間 |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | 更新時間 |

- **唯一約束**：`UNIQUE (tenant_id, billing_month)`。

---

### 2.4 防時段超賣機制（Concurrency Control 雙層防護）

為滿足 `PRD.md §5.1` 同一店家同一時段絕不超賣的要求，系統同時實施 **應用層交易鎖** 與 **資料庫引擎排他約束**：

1. **交易層序列化（PostgreSQL Function / RPC：`create_booking_atomic`）**：
   - 於單一 ACID Transaction 內執行：
     1. 取得同租戶、同日期之交易級諮詢鎖：`PERFORM pg_advisory_xact_lock(hashtext(p_tenant_id::text || ':' || p_local_date));`（交易結束自動釋放，無死鎖風險）。
     2. 檢查 `idempotency_key` 是否已存在；若存在則直接回傳原預約（確保重試安全）。
     3. 讀取 `services` 計算實際結束時間 `end_at = start_at + (duration_minutes + buffer_minutes) * interval '1 minute'`。
     4. 驗證 `[start_at, end_at)` 完全落在當日 `business_hours` 營業區間內（且 `is_closed = FALSE`）。
     5. 驗證 `[start_at, end_at)` 未與全店公休（`blocked_slots.staff_slot_index IS NULL`）重疊。
     6. 依序掃描 `staff_slot_index`（從 `1` 到 `tenants.max_staff_slots`），尋找第一個未與該軌位 `blocked_slots` 及有效 `bookings` 重疊的空軌位。
     7. 若無任何空軌位，立即回傳錯誤 `BOOKING_SLOT_CONFLICT`。
     8. `INSERT INTO bookings ...` 並同步於同交易內 `INSERT INTO reminder_jobs`（僅當 `scheduled_at > NOW()` 時排程）。
2. **資料庫底層保險（Exclusion Constraint）**：
   - 即使未來有任何腳本或 API 繞過 `advisory lock`，PostgreSQL 的 `no_overlapping_active_bookings` GiST 排他約束仍會直接阻擋重疊寫入並拋出 SQLSTATE `23P01`，由後端統一映射為 `HTTP 409 Conflict (BOOKING_SLOT_CONFLICT)`。
3. **取消與改期釋放**：
   - 當預約狀態變更為 `CANCELLED`、`COMPLETED` 或 `NO_SHOW` 時，該筆紀錄即離開 Exclusion Constraint 的 `WHERE` 範圍，時段即時釋放；同時將對應 `PENDING` 之 `reminder_jobs` 更新為 `SKIPPED`。

### 2.5 Supabase RLS 多租戶隔離原則

- 所有含 `tenant_id` 的表一律執行 `ALTER TABLE <table_name> ENABLE ROW LEVEL SECURITY;`。
- 店家後台存取透過使用者 JWT，套用統一策略：
  ```sql
  CREATE POLICY tenant_owner_isolation ON <table_name>
    USING (
      tenant_id IN (SELECT id FROM tenants WHERE owner_user_id = auth.uid())
    )
    WITH CHECK (
      tenant_id IN (SELECT id FROM tenants WHERE owner_user_id = auth.uid())
    );
  ```
- `tenant_line_configs` 之加密欄位（`channel_secret_encrypted`、`channel_access_token_encrypted`）禁止透過前端直接查詢 Supabase PostgREST，僅能由 Next.js Server Route Handler 使用 `service_role` 讀取與解密，且 API Response 永遠只回傳「是否已設定」或末 4 碼遮罩。

---

## 3. 核心 API 端點規格

### 3.1 通用協定與錯誤格式

- **Content-Type**：`application/json; charset=utf-8`
- **成功回應信封**：
  ```json
  {
    "ok": true,
    "data": { },
    "meta": { "traceId": "req_01J..." }
  }
  ```
- **失敗回應信封**（禁止暴露內部 Stack Trace 或 SQL 細節）：
  ```json
  {
    "ok": false,
    "error": {
      "code": "BOOKING_SLOT_CONFLICT",
      "message": "此時段剛剛已被預約，請選擇其他可用時段。",
      "details": null
    },
    "meta": { "traceId": "req_01J..." }
  }
  ```

#### 標準錯誤碼表

| HTTP Status | Error Code | 說明 |
| :--- | :--- | :--- |
| `400` | `VALIDATION_ERROR` | 請求參數格式或業務規則驗證失敗（如時間在過去、結束小於開始） |
| `401` | `UNAUTHORIZED` | 未提供或無效的 Supabase JWT / LIFF ID Token / Cron Secret / LINE Signature |
| `403` | `FORBIDDEN` | 已認證但無權存取目標 `tenantId` 或非 `SYS_ADMIN` |
| `404` | `RESOURCE_NOT_FOUND` | 租戶、服務或預約不存在 |
| `409` | `BOOKING_SLOT_CONFLICT` | 時段已被佔用或與公休時段衝突（防超賣） |
| `409` | `INVALID_STATE_TRANSITION` | 預約狀態不允許執行目標操作（如已取消訂單再次確認） |
| `422` | `LINE_CONFIG_INVALID` | LINE 憑證驗證失敗或目標 OA 未啟用 |
| `429` | `RATE_LIMIT_EXCEEDED` | 超過單一用戶或 IP 頻率限制 |
| `502` | `UPSTREAM_SERVICE_ERROR` | LINE API 或 LLM API 暫時異常（已記錄結構化日誌） |

---

### 3.2 多租戶 LINE Webhook 端點

| Method | Path | Auth | 說明 |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/webhook/[tenantId]` | `X-Line-Signature` (HMAC-SHA256) | 接收特定租戶之 LINE OA 事件（Text / Postback / Follow） |

- **處理流程與要求**：
  1. 以 `tenantId` 查詢 `tenant_line_configs`（需為 `is_active = TRUE`），解密 `channel_secret_encrypted`。
  2. 使用 raw request body 驗證 `X-Line-Signature`（常數時間比對）；驗證失敗立即回傳 `401`。
  3. 若 `events` 為空陣列（LINE Developers Console「Verify」按鈕測試），更新 `webhook_verified_at = NOW()` 並回傳 `200 OK`。
  4. 針對每筆事件以 `(tenant_id, webhookEventId)` 進行冪等檢查；已處理事件直接略過。
  5. **支援事件類型**：
     - `postback`：處理防爽約卡片回傳（`action=confirm_booking&bookingId=...`、`action=request_reschedule&bookingId=...`、`action=cancel_booking&bookingId=...`），立即更新 `bookings.status` 並透過 **免費 Reply API** 回傳結果卡片。
     - `message (type=text)`：交由 **AI 對話狀態機**（詳見第 4.2 節）處理並透過 **免費 Reply API** 回覆。
     - `follow`：建立/更新 `customers` 紀錄並以 **免費 Reply API** 回覆歡迎語與 LIFF 預約按鈕。
  6. **逾時控制**：LINE Webhook 要求快速回應 `200 OK`；單次事件 LLM 推論設定 8 秒逾時，若逾時則優雅降級回覆靜態 LIFF 預約卡片，避免觸發 LINE 平台重試風暴。

---

### 3.3 LIFF 消費者預約 API

> **認證機制**：
> - 唯讀查詢（`services`, `availability`）免登入，僅檢驗 `tenantId` 為有效 `ACTIVE`/`TRIAL` 租戶。
> - 寫入與個人預約查詢（`POST bookings`, `GET bookings/me`）須於 Header 攜帶 `Authorization: Bearer <LIFF_ID_TOKEN>`，後端呼叫 LINE `POST https://api.line.me/oauth2/v2.1/verify`（搭配該租戶 `channel_id`）驗證 `sub`（即 `line_user_id`），嚴禁信任前端直接傳入的 `lineUserId`。

| Method | Path | Auth | Request 摘要 | Response 摘要 |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/liff/[tenantId]/services` | Public | 無 | `{ tenant: { name, timezone, paymentNotice }, services: [{ id, name, description, priceTwd, durationMinutes, requiresRemovalOption }] }` |
| `GET` | `/api/liff/[tenantId]/availability` | Public | Query: `serviceId` (UUID), `date` (`YYYY-MM-DD`, 租戶當地日期) | `{ date, timezone, serviceDurationMinutes, slots: [{ startAt, endAt, localLabel: "14:00", available: true }] }`（僅回傳真實可用且未過期之時段） |
| `POST` | `/api/liff/[tenantId]/bookings` | LIFF ID Token | Body: `{ serviceId, startAt (ISO8601), phone, customerNote?, idempotencyKey }` | `201 Created`: `{ bookingId, status: "PENDING", startAt, endAt, serviceName, priceTwd, paymentNotice }`；衝突回傳 `409 BOOKING_SLOT_CONFLICT` |
| `GET` | `/api/liff/[tenantId]/bookings/me` | LIFF ID Token | Query: `scope=upcoming\|past` | `{ bookings: [{ id, serviceName, startAt, endAt, status, priceTwd }] }` |

---

### 3.4 店家管理後台 API

> **認證機制**：所有 `/api/merchant/*` 端點均須攜帶有效 Supabase Auth JWT（Cookie 或 Bearer Token），後端依 `auth.uid()` 解析唯一對應之 `tenant_id`，不接受由請求 Body 任意指定他店 `tenant_id`。

#### 3.4.1 租戶設定與 LINE 綁定／連線測試

| Method | Path | Request 摘要 | Response 摘要 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/merchant/tenant` | 無 | 租戶基本資料、方案、AI 額度摘要、`webhookUrl`（`/api/webhook/{tenantId}`） |
| `PATCH` | `/api/merchant/tenant` | `{ name?, reminderHoursBefore?, paymentNotice?, faqKnowledge? }` | 更新後租戶資料 |
| `GET` | `/api/merchant/line-config` | 無 | `{ configured: boolean, channelId, liffId, botDisplayName, webhookVerifiedAt, tokenMasked: "****abcd" }`（**永不回傳明文 Secret/Token**） |
| `PUT` | `/api/merchant/line-config` | `{ channelId, channelSecret, channelAccessToken, liffId? }` | 加密儲存並回傳 `{ configured: true, webhookUrl }` |
| `POST` | `/api/merchant/line-config/test` | 無（或選擇性傳入待測憑證） | 後端呼叫 LINE `GET /v2/bot/info` 與 `GET /v2/bot/channel/webhook/endpoint` 驗證憑證與 Webhook URL 設定是否一致，成功回傳 `{ ok: true, botUserId, botDisplayName, webhookMatched: boolean }`，失敗回傳 `422 LINE_CONFIG_INVALID` 並附明確修復指引 |

#### 3.4.2 服務項目、營業時間與公休封鎖

| Method | Path | Request 摘要 | Response 摘要 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/merchant/services` | Query: `includeInactive=false` | 服務清單陣列 |
| `POST` | `/api/merchant/services` | `{ name, description?, priceTwd, durationMinutes, bufferMinutes?, requiresRemovalOption?, sortOrder? }` | `201 Created` 新建服務 |
| `PATCH` | `/api/merchant/services/[serviceId]` | 局部更新欄位（含 `isActive` 停用） | 更新後服務 |
| `DELETE` | `/api/merchant/services/[serviceId]` | 無（若有歷史預約則執行軟刪除 `is_active = false`） | `{ deleted: true, softDeleted: boolean }` |
| `GET` | `/api/merchant/business-hours` | 無 | 週日到週六共 7 筆營業時間設定 |
| `PUT` | `/api/merchant/business-hours` | `{ hours: [{ dayOfWeek, isClosed, openTime, closeTime, slotIntervalMinutes }] }` | 批次覆寫 7 天營業時間 |
| `GET` | `/api/merchant/blocked-slots` | Query: `from`, `to` (ISO8601) | 區間內封鎖時段清單 |
| `POST` | `/api/merchant/blocked-slots` | `{ startAt, endAt, reason?, staffSlotIndex? }` | `201 Created`（建立前檢查該區間是否已有既有預約並回傳提示計數） |
| `DELETE` | `/api/merchant/blocked-slots/[slotId]` | 無 | `{ deleted: true }` |

#### 3.4.3 行事曆預約管理與手動開單

| Method | Path | Request 摘要 | Response 摘要 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/merchant/bookings` | Query: `from`, `to` (ISO8601), `status?` | 行事曆預約列表（含遮罩手機、顧客名稱、服務、狀態、是否人工接管中） |
| `POST` | `/api/merchant/bookings` | `{ serviceId, startAt, customerId? OR { displayName, phone? }, merchantNote?, idempotencyKey }` | 店家手動新增預約（走相同 `create_booking_atomic` 防撞單鎖，`source='MANUAL'`） |
| `PATCH` | `/api/merchant/bookings/[bookingId]` | `{ status?, startAt?, merchantNote?, notifyCustomer?: boolean }` | 異動狀態或改期（改期走防超賣鎖）；若 `notifyCustomer=true` 且客人有 LINE ID，透過受控 Push API 發送異動通知 |

#### 3.4.4 顧客管理、人工接管與營運儀表板

| Method | Path | Request 摘要 | Response 摘要 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/merchant/customers` | Query: `search?`, `takeoverOnly?: boolean`, `page?` | 顧客清單（含 `humanTakeoverActive`, `humanTakeoverUntil`, `noShowCount`） |
| `POST` | `/api/merchant/customers/[customerId]/takeover` | `{ mode: "ENABLE" \| "DISABLE", durationHours?: 24, reason? }` | 開啟 24 小時人工靜默（`human_takeover_until = NOW() + 24h`）或立即解除（設為 `NULL`） |
| `GET` | `/api/merchant/dashboard/metrics` | Query: `month=YYYY-MM`（預設當月） | `{ aiHandledConversations, totalBookings, confirmedBookings, confirmRatePercent, noShowCount, aiQuotaUsed, aiQuotaLimit }` |

---

### 3.5 防爽約排程 Cron API

| Method | Path | Auth | 說明 |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/cron/reminders` | `Authorization: Bearer <CRON_SECRET>` | 由 Vercel/Cloudflare Cron 每 15 分鐘觸發一次，掃描並發送到期提醒 |

- **批次認領與冪等處理流程**：
  1. 驗證 `CRON_SECRET`（常數時間比對）。
  2. 以 SQL 交易批次鎖定最多 50 筆到期任務（避免 Serverless 單次執行逾時）：
     ```sql
     UPDATE reminder_jobs
     SET status = 'PROCESSING', updated_at = NOW()
     WHERE id IN (
       SELECT r.id
       FROM reminder_jobs r
       JOIN bookings b ON b.id = r.booking_id
       WHERE r.status IN ('PENDING', 'FAILED')
         AND r.retry_count < 3
         AND r.scheduled_at <= NOW()
       ORDER BY r.scheduled_at ASC
       LIMIT 50
       FOR UPDATE OF r SKIP LOCKED
     )
     RETURNING *;
     ```
  3. 逐筆檢查對應預約狀態：
     - 若 `bookings.status != 'PENDING'`（例如客人已提前確認、已取消或預約已過期），將任務標記為 `SKIPPED`，**不浪費 Push 額度**。
     - 若顧客為手動建立無真實 LINE User ID（`MANUAL:...`），標記為 `SKIPPED`。
  4. 解密租戶 `channel_access_token_encrypted`，發送 **LINE Push Flex Message 提醒卡片**，內含兩個 Postback 按鈕：
     - `[準時赴約]` → `action=confirm_booking&bookingId=<id>`
     - `[申請改期/取消]` → `action=request_reschedule&bookingId=<id>`
  5. 成功則更新 `status = 'SENT', sent_at = NOW()` 並寫入 `conversation_logs`（`delivery_channel = 'PUSH'`）；失敗則 `retry_count = retry_count + 1`、將 `scheduled_at` 延後指數退避（5 分鐘 / 15 分鐘 / 45 分鐘）並標記 `FAILED`。
- **Response 摘要**：`{ claimed: 12, sent: 10, skipped: 2, failed: 0 }`。

---

### 3.6 平台管理員 API（MVP 維運必需）

| Method | Path | Auth | 說明 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/admin/tenants` | Supabase JWT (`role=SYS_ADMIN`) | 檢視全站租戶狀態、方案與當月 AI Token / 額度用量 |
| `PATCH` | `/api/admin/tenants/[tenantId]/plan` | Supabase JWT (`role=SYS_ADMIN`) | 開通／暫停租戶（`ACTIVE`/`SUSPENDED`）與切換方案（同步更新 `max_staff_slots` 與當月 `ai_usage_quotas.quota_limit`） |

---

## 4. 關鍵系統機制設計

### 4.1 LINE Reply API 優先與 Push API 節流規則

為落實 `PRD.md §2` 與 `§5.2` 的零燒錢與幫店家省訊息費策略，系統於 `LineMessageDispatcher` 強制執行以下路由規則：

| 互動場景 | 強制通道 | 費用 | 節流與實作說明 |
| :--- | :--- | :---: | :--- |
| 消費者傳訊問答（AI 回覆 / 靜態降級回覆） | **Reply API** | **免費** | 必須使用 Webhook 帶來的 `replyToken`（有效期 60 秒內），嚴禁改用 Push。 |
| 消費者點擊提醒卡片 `[準時赴約]` / `[申請改期]` | **Reply API** | **免費** | 透過 Postback Event 之 `replyToken` 即時回覆狀態更新卡片。 |
| 消費者加入好友（Follow Event） | **Reply API** | **免費** | 回覆歡迎訊息與 LIFF 快速預約按鈕。 |
| LIFF 頁面送出預約完成通知 | **LIFF `sendMessages()` → Reply API 優先** | **免費（優先）** | 前端於預約 API 成功後，若處於 LINE Client 內部瀏覽器且具備 `chat_message.write` 權限，優先由 LIFF 送出確認觸發語，由 Webhook 用免費 Reply API 回覆精美預約卡；僅於外部瀏覽器開啟 LIFF 時才降級為 1 則 Push API。 |
| 預約前 24 小時防爽約提醒 | **Push API** | 計費（高 ROI） | 受 `reminder_jobs UNIQUE(booking_id, reminder_type)` 保護，每筆預約嚴格最多 1 則；已確認或已取消之訂單自動 `SKIPPED`。 |
| 店家後台手動修改／取消預約通知 | **Push API（選擇性）** | 計費 | 需店家明確勾選「通知客人」才觸發，且受單一顧客每日 Push 軟上限（預設 3 則/日）保護，防止誤操作狂發。 |

---

### 4.2 AI 對話狀態機、Function Calling 與人工接管機制

#### 4.2.1 對話狀態機（Mermaid）

```mermaid
stateDiagram-v2
    [*] --> InboundReceived : "收到 LINE Text Event"
    InboundReceived --> Ignored : "重複 webhookEventId"
    InboundReceived --> HumanTakeoverSilent : "customers.human_takeover_until > NOW()"
    HumanTakeoverSilent --> [*] : "僅寫入 Log，不呼叫 LLM、不回覆"

    InboundReceived --> RateLimited : "近 60 秒該顧客訊息 > 5 則"
    RateLimited --> StaticReply : "不呼叫 LLM，Reply 靜態提示"

    InboundReceived --> QuotaCheck : "通過靜默與頻率檢查"
    QuotaCheck --> QuotaDegraded : "租戶當月 used_count >= quota_limit"
    QuotaDegraded --> StaticBookingCard : "不呼叫 LLM，Reply 價目與 LIFF 預約卡"

    QuotaCheck --> AIProcessing : "原子扣減額度 +1 成功"
    AIProcessing --> ToolExecution : "LLM 觸發 Function Calling"
    ToolExecution --> AIProcessing : "回傳真實空檔 / 服務資料"
    AIProcessing --> EscalateHuman : "觸發 request_human_takeover"
    EscalateHuman --> HumanTakeoverSilent : "設定 24h 靜默 + Reply 轉接提示"
    AIProcessing --> ReplyCustomer : "生成親切回覆 + LIFF Flex Card"

    StaticReply --> [*]
    StaticBookingCard --> [*]
    ReplyCustomer --> [*]
```

#### 4.2.2 Function Calling 工具合約（真實資料接地，杜絕幻覺）

LLM 僅被授權呼叫以下 4 個唯讀／升級工具，**嚴禁 LLM 自行推測空檔或直接寫入正式 `bookings` 表**（正式下單一律導向 LIFF 頁面或由客人點擊按鈕完成，確保手機驗證與防超賣）：

1. **`get_services_and_prices()`**
   - 用途：取得店家所有啟用中的服務名稱、價格、時長與注意事項。
2. **`check_available_slots(date: string, service_id?: string, time_preference?: 'morning' | 'afternoon' | 'evening')`**
   - 用途：呼叫 `SlotEngine` 計算指定日期（`YYYY-MM-DD`）之**真實可用時段**，回傳最多 8 個建議起始時間與預填該服務／日期的 LIFF Deep Link URL。
3. **`get_customer_upcoming_bookings()`**
   - 用途：查詢當前 LINE 消費者於本店尚未到期的預約紀錄（供客人詢問「我約幾點？」時準確回答）。
4. **`request_human_takeover(reason: string)`**
   - 用途：當客人提出客訴、特殊客製化報價（如傳圖詢價複雜美甲款式）、臨時緊急狀況或明確要求找真人時，由 AI 主動呼叫。
   - 副作用：設定 `customers.human_takeover_until = NOW() + INTERVAL '24 hours'`、記錄 `human_takeover_reason`，並於店家後台標記「待人工接手」警示，同時回覆客人「已為您通知老師，老師忙完會親自回覆您」。

#### 4.2.3 人工接管（Human Takeover 24 小時靜默）規則

- **靜默判定公式**：`isSilent = (customer.human_takeover_until !== null && customer.human_takeover_until > NOW())`。
- **進入方式**：
  1. AI 主動升級呼叫 `request_human_takeover`。
  2. 店家於後台點擊「暫停 AI（24 小時人工接管）」。
- **解除方式**：
  1. 滿 24 小時後自然過期，下一則訊息自動恢復 AI 接待。
  2. 店家於後台點擊「恢復 AI 自動回覆」，立即將 `human_takeover_until` 設為 `NULL`。
- **靜默期間行為**：所有進站訊息仍會寫入 `conversation_logs`（供店家追溯），但 **零 LLM 呼叫、零額度消耗、零自動回覆**。

---

### 4.3 AI 額度控管與防爆（Zero-Burn）機制

為確保單一租戶月 API 成本穩定壓在 **NT$30 以內**（對齊 `PRD.md §2` 與 `§5.3`）：

1. **第一道防線 — 單一消費者頻率限制（Anti-Spam）**：
   - 利用 `conversation_logs` 部分索引 `idx_conv_logs_rate_limit` 計算該 `(tenant_id, customer_id)` 過去 60 秒內的 `INBOUND` 訊息數。
   - 若 `>= 5` 則，立即攔截，不呼叫 LLM、不扣租戶月額度，僅回覆簡短靜態文字引導直接點擊 LIFF 預約按鈕。
2. **第二道防線 — 租戶月額度原子搶佔（Hard Cap）**：
   - 呼叫 LLM 前先執行原子 SQL（確保不存在併發超額）：
     ```sql
     INSERT INTO ai_usage_quotas (tenant_id, billing_month, quota_limit, used_count)
     VALUES ($1, $2, $3, 1)
     ON CONFLICT (tenant_id, billing_month) DO UPDATE
       SET used_count = ai_usage_quotas.used_count + 1,
           updated_at = NOW()
     WHERE ai_usage_quotas.used_count < ai_usage_quotas.quota_limit
     RETURNING used_count, quota_limit, alert_80_sent_at;
     ```
   - 若無回傳列（代表已達 100% 上限），**立即降級為「靜態預約卡片模式」**（免 LLM，透過免費 Reply API 回傳價目摘要與 LIFF 預約按鈕），確保預約主流程不中斷。
   - 用量達 **80%** 時於後台儀表板顯示警示橫幅（並可發送單次提醒）。
3. **第三道防線 — Token 預算壓控**：
   - **上下文視窗限制**：僅載入該顧客最近 6 則（3 輪）且 24 小時內的對話紀錄，單則歷史訊息截斷上限 300 字元。
   - **輸入長度限制**：單則進站訊息超過 500 字元時截斷後送交 LLM。
   - **輸出長度限制**：強制設定 LLM `maxOutputTokens = 300`、`temperature = 0.3`，單次 Tool Calling 迴圈上限 2 輪。
   - **成本試算驗證**（以 Gemini 2.5 Flash 估算）：
     - 單次對話平均消耗約 1,200 Input Tokens + 180 Output Tokens。
     - 基礎版滿額 1,500 次/月 ≈ 1.8M Input + 0.27M Output Tokens，月 API 成本約 **US$0.40–0.65（約 NT$13–21）**，遠低於 NT$30 紅線，毛利率超過 90%。

---

## 5. 可觀測性、日誌脫敏與異常處理規範

1. **結構化日誌（JSON）**：所有 API 與背景任務必須輸出含 `traceId`、`tenantId`、`route`、`eventType`、`latencyMs`、`errorCode` 之結構化日誌。
2. **PII 強制脫敏（對齊 `AGENTS.md §5.4`）**：
   - 任何 Log、Error Message 與 `conversation_logs.content_redacted` 在寫入前必須經過 `redactPII()` 處理：
     - 台灣手機號碼（`09\d{2}-?\d{3}-?\d{3}`）→ 遮罩為 `09XX-***-XXX`。
     - 身分證字號、Email、LINE Channel Secret、Access Token → 一律替換為 `[REDACTED]`。
   - 嚴禁於 `console.log` 印出完整 Webhook Payload 或未遮罩的 Customer Record。
3. **LLM 故障降級（Graceful Degradation）**：
   - 當主要 LLM Provider（Gemini Flash）回傳 `429` / `5xx` 或逾時超過 6 秒時：
     - 優先切換至備援輕量模型（若已設定）或直接降級回傳「固定親切問候 + 店家 LIFF 快速預約 Flex Card」，並退還該次 `used_count`（`-1`），確保消費者體驗不受上游波動影響。
4. **時區與日光節約邊界**：
   - 所有跨日計算（如查詢「這週六下午」或計算 `billing_month`）皆以 `tenants.timezone` 為基準轉換為明確 UTC 區間後再查詢 PostgreSQL，避免 UTC 與台灣時間（UTC+8）8 小時偏移造成午夜前後時段錯亂。
