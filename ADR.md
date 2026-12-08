# ADR.md — 美約助手 AI（BookMate AI）架構決策與規格補漏紀錄

> **版本**：v1.0（Contracts Frozen）  
> **最後更新**：2026-12-08  
> **維護角色**：Principal System Architect  
> **基準文件**：`PRD.md`（v1.0）、`docs/SDD_UI.md`（v1.0）、`docs/SDD_SYSTEM.md`（v1.0）、`docs/SDD_SECURITY.md`（v1.0）、`AGENTS.md`

本文件記錄 BookMate AI 專案於 `DESIGNING` 階段（TASK-006）完成跨 SDD 規格對齊與衝突裁決之正式架構決策（Architecture Decision Records）。所有決策已同步凍結至 `contracts/schema.sql` 與 `contracts/api.ts`，後續前後端開發（`Coder`）、測試（`QA`）與審查（`Reviewer`）一律以本文件與 `contracts/` 為唯一契約基準。

---

## 決策總覽表

| ADR 編號 | 決策主題 | 狀態 | 影響契約範圍 | 建立日期 |
| :--- | :--- | :---: | :--- | :--- |
| **ADR-001** | 統一預約狀態 Enum 與 UI 狀態標籤／色票對照 | `ACCEPTED` | `contracts/schema.sql`, `contracts/api.ts` | 2026-12-08 |
| **ADR-002** | 統一資料表命名、補齊安全表與 PostgreSQL FORCE RLS 加固 | `ACCEPTED` | `contracts/schema.sql`, `contracts/api.ts` | 2026-12-08 |
| **ADR-003** | 服務主項目與加購選項建模（Main Service + Add-ons） | `ACCEPTED` | `contracts/schema.sql`, `contracts/api.ts` | 2026-12-08 |
| **ADR-004** | 認證、密碼安全標準、API 路由與 Postback 契約標準化 | `ACCEPTED` | `contracts/api.ts`, `contracts/schema.sql` | 2026-12-08 |
| **ADR-005** | 雙模式資料存取策略（Supabase PostgreSQL + In-Memory Repository） | `ACCEPTED` | `contracts/api.ts`（影響 `src/lib/db/` 實作） | 2026-12-08 |

---

## ADR-001：統一預約狀態 Enum 與 UI 狀態標籤／色票對照

### 狀態
`ACCEPTED`

### 日期
2026-12-08

### 關聯規格來源
- `docs/SDD_UI.md`（§1.2 預約狀態專屬色票、§3.3 防爽約互動、§4.4 行事曆篩選）
- `docs/SDD_SYSTEM.md`（§2.3.1 `booking_status` Enum、§2.4 排他約束與取消釋放）

### 背景與規格差異（Context & Gap Analysis）
跨文件比對發現以下狀態機命名落差：
- `docs/SDD_UI.md §1.2` 將待確認狀態命名為 `PENDING_CONFIRMATION`，且僅列出 4 個狀態（未列 `COMPLETED`、`NO_SHOW`）。
- `docs/SDD_SYSTEM.md §2.3.1` 定義 `booking_status` 為 6 個狀態：`PENDING`、`CONFIRMED`、`RESCHEDULE_REQUESTED`、`CANCELLED`、`COMPLETED`、`NO_SHOW`，並於防超賣 GiST 排他約束 `WHERE (status IN ('PENDING', 'CONFIRMED', 'RESCHEDULE_REQUESTED'))` 引用之。

### 決策內容（Decision）
1. **凍結唯一 Enum 定義**：全系統（資料庫、API、前端、測試）統一採用 `SDD_SYSTEM.md` 的 6 個狀態：
   `PENDING` | `CONFIRMED` | `RESCHEDULE_REQUESTED` | `CANCELLED` | `COMPLETED` | `NO_SHOW`。
   廢止 `PENDING_CONFIRMATION` 識別字。
2. **凍結 UI 標籤與色票對照表**（同步輸出於 `contracts/api.ts` 之 `BOOKING_STATUS_UI_META`）：

| `BookingStatus` | UI 顯示標籤 | 背景色 (`bgColor`) | 文字色 (`fgColor`) | 邊框／左飾條色 (`borderColor`) | 是否佔用時段 |
| :--- | :--- | :---: | :---: | :---: | :---: |
| `PENDING` | **待確認** | `#FEF3C7` | `#B45309` | `#F59E0B` | 是 |
| `CONFIRMED` | **已確認赴約** | `#DCFCE7` | `#15803D` | `#22C55E` | 是 |
| `RESCHEDULE_REQUESTED` | **改期申請** | `#FFEDD5` | `#C2410C` | `#F97316` | 是 |
| `CANCELLED` | **已取消** | `#F3F4F6` | `#6B7280` | `#9CA3AF` | 否（即時釋放） |
| `COMPLETED` | **已完成** | `#E0F2FE` | `#0369A1` | `#0284C7` | 否 |
| `NO_SHOW` | **爽約未到** | `#FEE2E2` | `#B91C1C` | `#EF4444` | 否 |

3. **合法狀態轉移規則**：
   - `PENDING` → `CONFIRMED` | `RESCHEDULE_REQUESTED` | `CANCELLED` | `COMPLETED` | `NO_SHOW`
   - `CONFIRMED` → `RESCHEDULE_REQUESTED` | `CANCELLED` | `COMPLETED` | `NO_SHOW`
   - `RESCHEDULE_REQUESTED` → `CONFIRMED` | `CANCELLED` | `PENDING`
   - 終態（`CANCELLED`、`COMPLETED`、`NO_SHOW`）不得再透過一般操作轉回有效狀態，違反時 API 回傳 `409 INVALID_STATE_TRANSITION`。

### 影響範圍與契約更新
- `contracts/schema.sql`：定義 `booking_status` Enum 及 `no_overlapping_active_bookings` 排他約束。
- `contracts/api.ts`：定義 `BookingStatus` 型別、`ACTIVE_BOOKING_STATUSES`、`BOOKING_STATUS_UI_META` 與 `VALID_BOOKING_TRANSITIONS`。

---

## ADR-002：統一資料表命名、補齊安全表與 PostgreSQL FORCE RLS 加固

### 狀態
`ACCEPTED`

### 日期
2026-12-08

### 關聯規格來源
- `docs/SDD_SYSTEM.md`（§2.3 核心資料表定義、§2.5 Supabase RLS 原則）
- `docs/SDD_SECURITY.md`（§1.3 PostgreSQL RLS 強制隔離、§2.1 `processed_webhook_events`、§5.3 稽核日誌）

### 背景與規格差異（Context & Gap Analysis）
1. **資料表命名分歧**：`SDD_SECURITY.md` 提及概念表名 `closed_dates`、`conversations`、`ai_usage_logs`、`line_credentials`；而 `SDD_SYSTEM.md` 完整定義了正規化表名 `blocked_slots`、`conversation_logs`、`ai_usage_quotas`、`tenant_line_configs`。
2. **安全資料表缺漏**：`SDD_SECURITY.md §2.1` 要求 `processed_webhook_events` 獨立防重放去重表（TTL ≥ 15 分鐘），§5.3 要求 Append-Only 稽核日誌表 `audit_logs`，但 `SDD_SYSTEM.md` 未列出此二表之 DDL。
3. **RLS 加固強度落差**：`SDD_SYSTEM.md §2.5` 僅列 `ENABLE ROW LEVEL SECURITY` 與 `owner_user_id = auth.uid()`；`SDD_SECURITY.md §1.3`（SEC-02）強制要求所有租戶表均須同時啟用 `ENABLE ROW LEVEL SECURITY` 與 `FORCE ROW LEVEL SECURITY`，並以 `app_metadata.tenant_id` 或交易級變數 `SET LOCAL app.current_tenant_id` 過濾。

### 決策內容（Decision）
1. **凍結 12 張正式資料表命名**（以 `SDD_SYSTEM.md` 為準，並補齊安全表）：
   - 核心業務表（10 張）：`tenants`、`tenant_line_configs`、`services`、`business_hours`、`blocked_slots`、`customers`、`bookings`、`conversation_logs`、`reminder_jobs`、`ai_usage_quotas`。
   - 安全與稽核表（2 張）：`processed_webhook_events`、`audit_logs`。
2. **全面啟用 `ENABLE` + `FORCE ROW LEVEL SECURITY`**：
   - 上述全部 12 張資料表一律執行 `ALTER TABLE ... ENABLE ROW LEVEL SECURITY` 與 `ALTER TABLE ... FORCE ROW LEVEL SECURITY`。
   - 建立統一資料庫輔助函式 `app_current_tenant_id()` 與 `app_current_role()`：
     - 優先讀取交易內參數 `current_setting('app.current_tenant_id', true)`（供 Webhook / LIFF / Cron 伺服器端安全上下文使用）。
     - 次之讀取已驗證 Supabase JWT 之 `auth.jwt() -> 'app_metadata' ->> 'tenant_id'`（嚴禁讀取 `user_metadata`）。
3. **高敏感表與不可變稽核表隔離**：
   - `tenant_line_configs`：透過 RLS 僅允許伺服器端設定 `app.current_tenant_id` 之連線存取，並 `REVOKE` `anon` 與 `authenticated` 角色直接查詢權限，杜絕 PostgREST 洩漏密文。
   - `audit_logs`：僅允許 `INSERT` 與受控 `SELECT`（`MERCHANT_OWNER` 僅可檢視自身 `tenant_id`、`SYS_ADMIN` 可檢視全站），透過 Trigger 強制拒絕任何 `UPDATE` 或 `DELETE` 操作，達成 Append-Only 合規要求。

### 影響範圍與契約更新
- `contracts/schema.sql`：完整 12 張表 DDL、`ENABLE` + `FORCE ROW LEVEL SECURITY`、RLS Policies 與 `audit_logs` 不可變 Trigger。
- `contracts/api.ts`：新增 `AuditLevel`、`AuditStatus`、`DataSensitivityLevel`、`AuditLogEntryDto`。

---

## ADR-003：服務主項目與加購選項建模（Main Service + Add-ons）

### 狀態
`ACCEPTED`

### 日期
2026-12-08

### 關聯規格來源
- `docs/SDD_UI.md`（§3.2 LIFF Step 1 主服務單選 + 加購多選連動計算、§4.3 Tab A 服務項目分組管理）
- `docs/SDD_SYSTEM.md`（§2.3.4 `services`、§2.3.8 `bookings`、§3.3 LIFF API）

### 背景與規格差異（Context & Gap Analysis）
- `docs/SDD_UI.md` 明確要求「主服務單選（必填）+ 加購選項多選（選填，如他店卸甲 +30 分鐘 / +NT$300）」，勾選後即時加總總價、總時長並連動刷新可用時段。
- `docs/SDD_SYSTEM.md` 原設計僅於 `services` 有 `requires_removal_option BOOLEAN`，於 `bookings` 僅有單一 `service_id`，無法表達多選加購項目及其歷史價格／時長快照。

### 決策內容（Decision）
1. **擴充 `services` 資料表**：
   - 新增 PostgreSQL Enum `service_type AS ENUM ('MAIN', 'ADDON')`。
   - 新增欄位 `service_type service_type NOT NULL DEFAULT 'MAIN'`（同時保留 `requires_removal_option BOOLEAN NOT NULL DEFAULT FALSE` 作為 AI 對話與前端提示標記）。
2. **擴充 `bookings` 資料表**：
   - 保留 `service_id UUID NOT NULL REFERENCES services(id) ON DELETE RESTRICT` 指向主服務。
   - 新增 `addon_service_ids UUID[] NOT NULL DEFAULT '{}'` 儲存所選加購服務 ID 陣列。
   - 新增 `addon_snapshots JSONB NOT NULL DEFAULT '[]'::jsonb` 儲存建立當下的加購快照陣列（每筆含 `serviceId`、`name`、`priceTwd`、`durationMinutes`），防止日後改價或改名影響歷史訂單。
   - 新增 `total_duration_minutes SMALLINT NOT NULL CHECK (total_duration_minutes BETWEEN 15 AND 600)` 記錄主服務與所有加購之總服務分鐘數；`price_twd_snapshot` 儲存主服務加總所有加購之最終總價。
3. **擴充時段計算與原子建單 RPC**：
   - `GET /api/liff/[tenantId]/availability` 接受可選 Query `addonServiceIds`（逗號分隔 UUID），計算可用時段時以 `主服務時長 + 加購總時長 + 主服務緩衝時間` 作為佔用長度。
   - `create_booking_atomic(...)` 接受 `p_addon_service_ids UUID[] DEFAULT '{}'`，於交易內驗證所有加購項目均隸屬同一 `tenant_id`、為 `is_active = TRUE` 且 `service_type = 'ADDON'`，再計算 `end_at` 與總價快照並檢查防超賣。

### 影響範圍與契約更新
- `contracts/schema.sql`：新增 `service_type` Enum、更新 `services`、`bookings` 與 `create_booking_atomic` RPC。
- `contracts/api.ts`：新增 `ServiceType`、`BookingAddonSnapshotDto`，更新 `ServiceDto`、`CreateServiceRequest`、`LiffAvailabilityQuery`、`CreateLiffBookingRequest`、`CreateManualBookingRequest` 與預約回傳 DTO。

---

## ADR-004：認證、密碼安全標準、API 路由與 Postback 契約標準化

### 狀態
`ACCEPTED`

### 日期
2026-12-08

### 關聯規格來源
- `docs/SDD_UI.md`（§3.3 防爽約二次確認、§4.1 註冊頁、§5.1 表單驗證規則矩陣）
- `docs/SDD_SYSTEM.md`（§3 核心 API 端點規格）
- `docs/SDD_SECURITY.md`（§1.1 密碼策略與 JWT Claims、§2.2 LIFF `idToken` 驗證、§5.3 稽核範例）

### 背景與規格差異（Context & Gap Analysis）
1. **密碼長度下限衝突**：`SDD_UI.md §5.1` 寫「至少 8 碼含英數字」，而 `SDD_SECURITY.md §1.1` 要求「至少 10–12 字元且包含英數字混合」。
2. **API 路徑前綴分歧**：`SDD_SECURITY.md §5.3` 稽核 JSON 範例出現 `/api/v1/settings/line-oa`，與 `SDD_SYSTEM.md §3` 定義的 `/api/merchant/line-config` 等路徑不一致。
3. **Postback 二次防誤觸動作對齊**：`SDD_UI.md §3.3` 要求點擊「申請改期 / 取消」先發送 `action=request_change` 彈出二次選擇，再分流至 `request_reschedule`、`cancel_booking` 或 `keep_booking`。

### 決策內容（Decision）
1. **從嚴採納安全密碼標準**：
   - 店家註冊密碼一律要求 **10–64 字元**，必須至少包含 1 個英文字母與 1 個數字，且禁止前後空白（同步凍結於 `contracts/api.ts` 之 `VALIDATION_CONSTANTS.PASSWORD_MIN_LENGTH = 10`）。
2. **JWT 授權聲明唯一信任來源**：
   - 後端認證中介層與 PostgreSQL RLS 一律僅採信 Supabase JWT 中由系統簽發之 `app_metadata.tenant_id` 與 `app_metadata.role`（`MERCHANT_OWNER` | `SYS_ADMIN`），嚴禁採信使用者可自行修改的 `user_metadata`。
   - LIFF 寫入與個人預約查詢端點嚴禁信任 Request Body/Query 傳入的 `lineUserId`，僅採信經 LINE Verify API 核驗後回傳之 `sub`。
3. **凍結正式 API 路由命名空間**（全面以 `SDD_SYSTEM.md §3` 為準）：
   - `/api/webhook/[tenantId]`
   - `/api/liff/[tenantId]/services`、`/availability`、`/bookings`、`/bookings/me`
   - `/api/merchant/tenant`、`/line-config`、`/line-config/test`、`/services`、`/business-hours`、`/blocked-slots`、`/bookings`、`/customers`、`/customers/[customerId]/takeover`、`/dashboard/metrics`
   - `/api/cron/reminders`
   - `/api/admin/tenants`、`/tenants/[tenantId]/plan`
4. **標準化 LINE Postback Action 列舉**：
   - 凍結為 `confirm_booking` | `request_change` | `request_reschedule` | `cancel_booking` | `keep_booking`。

### 影響範圍與契約更新
- `contracts/api.ts`：凍結 `VALIDATION_CONSTANTS`、`LinePostbackAction`、`API_ROUTES` 及全站 Request / Response 介面。

---

## ADR-005：雙模式資料存取策略（Supabase PostgreSQL + In-Memory Repository）

### 狀態
`ACCEPTED`

### 日期
2026-12-08

### 關聯規格來源
- `docs/SDD_SYSTEM.md`（§1.1 技術棧、§1.3 `src/lib/db/` 模組邊界）
- `docs/SDD_SECURITY.md`（§1.3 多租戶隔離、§6 SEC-01 至 SEC-07 自動化驗收）

### 背景與規格差異（Context & Gap Analysis）
本專案正式環境仰賴 Supabase PostgreSQL 16（含 RLS、`btree_gist` 排他約束與 `create_booking_atomic` RPC）；然而在本地開發預覽、CI 管線與 Swarm 自動化測試（`QA`）階段，環境可能未配置外部 Supabase 憑證或處於離線沙盒環境，若業務邏輯直接強耦合 Supabase SDK，將導致自動化測試無法執行或難以穩定重現競態條件與資安邊界測試。

### 決策內容（Decision）
1. **Repository 介面抽象（Dependency Inversion）**：
   - `src/lib/db/` 必須定義統一的 Repository 介面（如 `TenantRepository`、`ServiceRepository`、`BookingRepository`、`CustomerRepository`、`ConversationRepository`、`ReminderRepository`、`QuotaRepository`、`AuditLogRepository`、`WebhookEventRepository`），核心領域服務（`SlotEngine`、`AIOrchestrator`、`ReminderService`、`LineGateway`）與 API Route Handlers 僅依賴抽象介面，不直接操作底層資料庫驅動。
2. **雙模式切換機制**：
   - **Supabase 模式（`DATA_STORE_MODE=supabase`，生產環境強制）**：呼叫 Supabase PostgreSQL + `SET LOCAL app.current_tenant_id` + `create_booking_atomic` RPC，受資料庫層 `FORCE RLS` 與 `no_overlapping_active_bookings` GiST 約束保護。
   - **In-Memory 模式（`DATA_STORE_MODE=memory`，開發／自動化測試環境）**：以記憶體儲存實作相同 Repository 介面，並內建預載測試種子資料（可選），但**必須完整鏡像生產環境的核心不變量**：
     1. 強制 `tenant_id` 隔離（跨租戶查詢與寫入一律回傳空值或拒絕）。
     2. 同步鎖定檢查時段重疊（對應 `no_overlapping_active_bookings`），衝突時拋出 `BOOKING_SLOT_CONFLICT`。
     3. 強制檢查 `idempotency_key`、`webhook_event_id` 去重與 `ai_usage_quotas` 原子扣減上限。
     4. `audit_logs` 僅提供附加寫入與受租戶過濾之讀取，不暴露修改或刪除方法。
3. **環境防護紅線**：
   - 當 `NODE_ENV === 'production'` 且未明確設定 `ALLOW_IN_MEMORY_STORE_IN_PROD=true` 時，若缺少 Supabase 連線設定，系統必須啟動失敗（Fail-Fast），禁止生產環境靜默退回 In-Memory 模式。

### 影響範圍與契約更新
- `contracts/api.ts`：提供前雙模式共用之標準 DTO、ErrorCode 與驗證常數，確保兩種儲存實作對上層 API 行為 100% 一致。
- 後續 Backend 開發工單須於 `src/lib/db/` 實作雙模式工廠與測試切換機制。
