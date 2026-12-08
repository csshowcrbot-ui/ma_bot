# SDD_SECURITY.md — 美約助手 AI（BookMate AI）系統資安與合規需求規格書

> **版本**：v1.0 (MVP)  
> **更新日期**：2026-12-07  
> **適用系統**：美約助手 AI（BookMate AI）多租戶 LINE OA 預約 SaaS  
> **治理依據**：嚴格對齊 `AGENTS.md §5` 資安與合規紅線及 `PRD.md` 業務邊界

本規格書為本系統資訊安全架構、多租戶隔離、LINE 平台整合安全、個資保護（PII）與 AI 安全防線的唯一受信任來源（Single Source of Truth, SSOT）。所有角色（`Architect`、`Backend Coder`、`Frontend Coder`、`QA`、`Reviewer`）於設計、開發、測試與審查階段皆須無條件遵循；違反本文件任一強制規範即判定審查失敗（`[CRITICAL-SEC]`）。

---

## 1. 多租戶認證與授權規範（Authentication & Authorization）

### 1.1 身份驗證機制（Authentication）

本系統區分「店家／平台管理端」與「LINE 消費者端」兩種驗證路徑，嚴禁混用憑證：

- **店家管理者（`MERCHANT_OWNER`）與平台系統管理員（`SYS_ADMIN`）— Supabase Auth / JWT**：
  - 採用 **Supabase Auth**（支援 Email/密碼 與 Google OAuth）進行身份驗證與會話管理。
  - **Access Token（JWT）**：有效期限建議設定為 **15 分鐘**（最高不得超過 60 分鐘）。JWT Claims 僅存放最小必要識別資訊（`sub`、`role`、`app_metadata.tenant_id`），**嚴禁將 `tenant_id` 或 `role` 放於使用者可自行修改的 `user_metadata` 中**，亦不得夾帶敏感個資（如手機號碼、LINE 憑證）。
  - **Refresh Token 與防重放（RTR）**：透過 `HttpOnly`、`Secure`、`SameSite=Lax`（或 `Strict`）Cookie 儲存，啟用 Supabase **Refresh Token Rotation（RTR）**；一旦偵測到已作廢之 Refresh Token 重放，立即撤銷該帳號所有 Active Sessions。
  - **密碼與暴力破解防護**：密碼由 Supabase Auth 採用 bcrypt（Work Factor ≥ 12）或 Argon2id 加鹽雜湊；密碼長度至少 10–12 字元且包含英數字混合；登入／重設密碼端點實施 IP 與帳號雙維度 Rate Limiting（同一帳號或來源 IP 於 15 分鐘內連續失敗達 5 次觸發冷卻鎖定或驗證挑戰）。
- **消費者（`CUSTOMER`）— LINE LIFF `idToken` 驗證**：
  - 消費者免註冊帳號密碼，透過 LINE LIFF SDK 取得短期 `idToken`，由後端向 LINE Verify API 核驗身份（詳見第 2.2 節）。
  - 透過 LINE Webhook 觸發的對話與 Postback 事件，則以該租戶專屬 `X-Line-Signature` 驗簽結果作為事件來源可信度依據（詳見第 2.1 節）。

### 1.2 角色權限矩陣（RBAC / ABAC）

系統以角色（RBAC）結合租戶與資源所有權屬性（ABAC）界定嚴格權限邊界：

| 角色標識符 (`Role`) | 適用對象 | 資料存取範圍 | 允許操作權限 | 審計日誌等級 |
| :--- | :--- | :--- | :--- | :--- |
| **`MERCHANT_OWNER`** | 付費／試用美業與個人工作室主理人 | **僅限自身所屬單一租戶（`tenant_id`）** 內之服務項目、營業時間、預約紀錄、顧客名單與對話紀錄 | 管理服務價目與排班、綁定／更新自有 LINE OA 憑證、檢視與手動增刪改預約、切換單一客人人工接管模式、檢視自有營運儀表板 | `INFO` / `WARN` |
| **`CUSTOMER`** | 透過 LINE OA 與 LIFF 預約之消費者 | **僅限當前互動租戶（`tenant_id`）內之公開服務／空檔，以及屬於自身 `line_user_id` 之預約紀錄** | 查詢空檔與價目、於 LIFF 建立預約、透過 Postback 確認赴約／申請改期／取消本人預約 | `INFO` |
| **`SYS_ADMIN`** | 本 SaaS 平台開發與維運管理者 | 全站租戶狀態、訂閱方案、AI Token 用量統計與系統稽核日誌（**原則上不得無故檢視個別租戶之消費者明文個資或 LINE 憑證**） | 開通／暫停租戶訂閱、調整租戶 AI 額度上限、監控全站告警與手動觸發降級熔斷 | `INFO` / `WARN` / `CRITICAL` |

### 1.3 多租戶隔離、PostgreSQL RLS 與防越權（IDOR / BOLA）

防範跨租戶資料外洩（Cross-Tenant Leakage）與水平越權（IDOR / BOLA）為本多租戶 SaaS 之最高資安防線，必須落實「資料庫層 + 應用層」雙重防禦：

1. **PostgreSQL Row-Level Security（RLS）強制隔離**：
   - 所有租戶業務資料表（包含 `tenants`、`services`、`business_hours`、`closed_dates`、`customers`、`bookings`、`conversations`、`ai_usage_logs`、`line_credentials` 等）**必須一律啟用 `ALTER TABLE ... ENABLE ROW LEVEL SECURITY` 與 `FORCE ROW LEVEL SECURITY`**。
   - 每張租戶資料表皆須具備非空 `tenant_id UUID NOT NULL` 外鍵欄位，並設定 RLS Policy 強制過濾：
     ```sql
     -- 店家端請求：強制比對 JWT 內由系統簽發之 app_metadata.tenant_id
     USING (tenant_id = (auth.jwt() -> 'app_metadata' ->> 'tenant_id')::uuid)
     WITH CHECK (tenant_id = (auth.jwt() -> 'app_metadata' ->> 'tenant_id')::uuid)
     ```
   - 後端 API 若使用伺服器端連線（例如處理 Webhook、LIFF 預約或 Cron 排程），必須於單一資料庫交易（Transaction）開始時透過參數化設定 `SET LOCAL app.current_tenant_id = :tenant_id`（並限定專用非 Superuser 資料庫角色），確保即使應用層漏寫 `WHERE` 條件，資料庫層仍能阻斷跨租戶讀寫。
   - `SUPABASE_SERVICE_ROLE_KEY` 具繞過 RLS 權限，**嚴禁暴露至任何前端程式碼、瀏覽器 Bundle 或公開環境變數**，僅限受控後端系統任務（如 Webhook 租戶路由查詢、每日防爽約 Cron 排程與 `SYS_ADMIN` 維運作業）使用。
2. **應用層防 IDOR / BOLA 檢驗**：
   - API 端點**嚴禁**僅依據客戶端傳入的 `booking_id`、`service_id`、`customer_id` 或請求主體中的 `tenant_id` 直接執行查詢或更新。
   - 店家端所有查詢與異動必須從已驗證 JWT 取得 `current_tenant_id`；消費者端所有操作必須同時綁定路由租戶 `tenant_id` 與後端驗證後之 `line_user_id`（例如 `WHERE id = :booking_id AND tenant_id = :verified_tenant_id AND line_user_id = :verified_line_user_id`）。
   - 所有對外暴露的資源主鍵一律採用具防枚舉特性之 **UUIDv4**，禁止使用可預測的遞增整數（Auto-increment ID）。

---

## 2. LINE 平台專屬安全規範（LINE Platform Security）

### 2.1 Webhook 強制驗簽與防重放（Replay Attack Protection）

每家店家的專屬 Webhook 端點為 `POST /api/webhook/{tenantId}`，所有進入該端點的請求皆視為不可信外部流量，必須嚴格執行以下檢核流程：

1. **原始請求主體（Raw Body）HMAC-SHA256 強制驗簽**：
   - 後端必須讀取**未經 JSON 解析與重新序列化的原始位元組（Raw Request Body）**。
   - 依路徑參數 `tenantId` 查詢該租戶之加密憑證，於記憶體內解密取得 `Channel Secret`，計算 `Base64(HMAC-SHA256(rawBody, channelSecret))`。
   - 必須使用**常數時間比對函式**（Constant-Time Comparison，如 Node.js `crypto.timingSafeEqual`）比對計算結果與 HTTP Header `X-Line-Signature`（需先確認長度一致），防範時序攻擊（Timing Attack）。
   - 缺失 `X-Line-Signature`、租戶不存在／已停權或驗簽失敗者，**一律立即拒絕並回傳 `401 Unauthorized`**，同時寫入 `WARN` 等級安全日誌（記錄來源 IP 與 `tenantId`，但不得記錄正確的 Secret）。
2. **防重放攻擊（Replay Attack）與冪等去重（Idempotency）**：
   - **時間窗驗證**：檢查每個 LINE Event 的 `timestamp`（毫秒），若與伺服器當前時間差超過 **5 分鐘（300,000 ms）**，視為過期或重放封包，拒絕處理並記錄 `WARN` 日誌。
   - **`webhookEventId` 去重快取**：每筆事件解析出 `webhookEventId` 後，須先檢查去重儲存（Redis `SET NX EX 900` 或資料庫唯一鍵表 `processed_webhook_events`，TTL 至少 15 分鐘）。若該 `webhookEventId` 已存在（包含 LINE 網路重送 `deliveryContext.isRedelivery = true` 或惡意重放），直接冪等回傳 `200 OK` 且**禁止重複呼叫 LLM、重複扣減租戶額度或重複變更預約狀態**。
3. **非同步快速回應與防超時**：完成驗簽與去重後，確保請求處理符合 LINE Webhook 超時限制，避免重送風暴。

### 2.2 LIFF `idToken` 後端驗證（Zero-Trust Frontend）

消費者於 LIFF 頁面執行預約、查詢本人紀錄或申請改期時，後端嚴格遵循「絕不信任前端身份宣告」原則：

- **禁止信任前端傳入之 `line_user_id`**：API Request Body、Query String 或自訂 Header 中若直接夾帶 `line_user_id` / `userId`，後端必須**完全忽略或直接拒絕**。
- **強制驗證 LIFF `idToken`**：
  1. 前端透過 `liff.getIDToken()` 取得 LINE 簽發之 OpenID Connect JWT（`idToken`），並透過 `Authorization: Bearer <idToken>` 標頭傳送至後端 API。
  2. 後端收到請求後，必須將 `idToken` 搭配該租戶對應之 LINE Login `client_id`（Channel ID），呼叫 LINE 官方驗證端點：
     `POST https://api.line.me/oauth2/v2.1/verify`（`application/x-www-form-urlencoded`，參數 `id_token` 與 `client_id`）。
  3. 僅當 LINE Verify API 回傳 `200 OK`、簽章與效期（`exp`）有效、且 `aud` 與該租戶之合法 Channel ID 一致時，方能採信回應中的 `sub` 欄位作為該次請求唯一可信的 `line_user_id`。
  4. 驗證失敗或 Token 過期一律回傳 `401 Unauthorized`，引導前端重新觸發 `liff.login()`。
- **單一租戶綁定**：驗證取得之 `line_user_id` 僅具備該租戶（`tenant_id`）上下文權限，不得跨租戶查詢或操作其他店家之預約資料。

### 2.3 多租戶 LINE 憑證欄位層級加密（AES-256-GCM）

店家綁定 LINE OA 所提供之 `Channel Secret` 與 `Channel Access Token` 一旦外洩，將導致攻擊者冒充店家發送釣魚訊息或偽造 Webhook，必須採用最高標準防護：

- **應用層欄位加密（Field-Level Encryption）**：
  - `Channel Secret` 與 `Channel Access Token` 在寫入 PostgreSQL 前，必須於後端應用層使用 **AES-256-GCM** 加密。
  - 每筆加密欄位必須使用密碼學安全亂數生成器（CSPRNG，如 `crypto.randomBytes(12)`）產生**唯一且不重複的 96-bit IV（Nonce）**，並連同 **128-bit Authentication Tag**、密文及金鑰版本號（`key_version`）一併儲存（例如格式：`v1:<base64(iv)>:<base64(authTag)>:<base64(ciphertext)>`）。
  - 建議以 `tenant_id` 與欄位名稱作為 **AAD（Additional Authenticated Data）** 綁定至 GCM 認證計算，防止資料庫層的密文置換攻擊（Ciphertext Swapping）。
- **主金鑰管理與零硬編碼**：
  - 32-byte（256-bit）主加密金鑰（`CREDENTIAL_ENCRYPTION_KEY`）**嚴禁硬編碼**於原始碼、Git 倉庫或前端環境變數中；必須透過雲端 Secret Manager（如 AWS Secrets Manager / GCP Secret Manager / Vercel Encrypted Environment Variables）注入後端執行環境。
  - 支援金鑰版本號（`key_version`）以實現定期金鑰輪替（Key Rotation，建議每 180 天或疑似外洩時立即輪替並背景重加密）。
- **回顯最小化**：店家後台 API 僅可回傳 `channel_id`、連線驗證狀態與遮罩提示（如 `Token 已設定（****7a9f）`），**任何 API 皆嚴禁將明文 `Channel Secret` 或 `Channel Access Token` 回傳至前端**。

---

## 3. 個資保護與資料分類分級（PII & Data Classification）

本系統遵循台灣《個人資料保護法》與最小化原則，針對美業預約場景建立資料分級與防護規範。

### 3.1 資料敏感度分級矩陣

| 分級標籤 | 分類定義 | 本專案資料範例 | 儲存防護標準 | 傳輸、外顯與日誌防護 |
| :--- | :--- | :--- | :--- | :--- |
| **L4（最高機密憑證）** | 外洩將導致租戶帳號遭接管、偽造官方訊息或系統遭全面入侵之機密 | 店家 `Channel Secret`、`Channel Access Token`、主加密金鑰、`SUPABASE_SERVICE_ROLE_KEY`、LLM API Key、使用者密碼雜湊 | **AES-256-GCM 欄位層級加密** 或雲端 Secret Manager 託管；密碼採 bcrypt/Argon2id 加鹽雜湊 | 強制 TLS 1.3；**禁止回傳前端明文**；**日誌與錯誤訊息零明文出現** |
| **L3（敏感個人資料 PII）** | 可直接或間接識別特定消費者或店家主理人之個資 | 消費者真實姓名／LINE 顯示名稱、**手機號碼**、**`line_user_id`**、預約備註（可能含過敏史、膚況等個人資訊）、店家管理者 Email | 資料庫磁碟全盤加密（TDE）+ **PostgreSQL RLS 強制租戶隔離** | 強制 TLS 1.3；介面依情境動態遮罩；**嚴禁明文寫入 Log**；**嚴禁傳送手機號碼給 LLM** |
| **L2（租戶業務資料）** | 租戶內部營運與排程資訊，不含自然人直接識別資訊 | 服務項目與價目表、設計師營業時間與公休日、預約時段與狀態、AI 回覆統計與月度用量、FAQ 知識庫 | 資料庫 TDE + PostgreSQL RLS 隔離 | 強制 TLS 1.3；依租戶權限存取 |
| **L1（公開資料）** | 對外公開之非機敏資訊 | 產品官網行銷文案、SaaS 公開方案定價（NT$499 / NT$899）、公開服務條款與隱私權政策 | 標準雲端儲存／CDN | 標準 HTTPS 傳輸，確保完整性 |

### 3.2 PII 遮蔽規則與日誌零洩漏（Zero-PII Logging）

1. **前端介面動態遮罩規則**：
   - **手機號碼**：於預約列表、通知摘要與報表介面預設遮罩為 `0912-***-678`（保留前 4 碼與後 3 碼）；僅當已驗證之 `MERCHANT_OWNER` 點開自身租戶的單筆預約詳情卡片（供聯絡客人或核對身分）時，方顯示完整號碼。
   - **消費者姓名**：於匯出報表或系統通知摘要中採部分遮罩（如 3 字顯示 `王*明`、2 字顯示 `王*`）。
   - **`line_user_id`**：屬於內部技術識別碼，**前端 UI 一律不顯示**。
2. **日誌與錯誤追蹤脫敏（Log Sanitization）**：
   - 應用程式 Log、Console 輸出、Webhook 除錯紀錄、APM／錯誤追蹤服務（如 Sentry）及回傳給前端的 API Error Response，**嚴禁記錄明文手機號碼、完整姓名、明文 `line_user_id`、Bearer Token、LINE Signature 計算密鑰或原始憑證**。
   - 若除錯或稽核需關聯消費者事件，僅可記錄 `customer_id`（UUID）或 `line_user_id` 經單向雜湊後之截斷值（如 `sha256(line_user_id + log_salt).slice(0, 12)`）。
   - 須實作全域 Logger Redaction Middleware，自動遮蔽欄位名符合 `phone|mobile|secret|token|authorization|password|cookie` 及符合台灣手機號碼格式（`09\d{8}`）之字串。

### 3.3 LLM 最小化傳送原則（LLM Data Minimization）

為防止消費者個資外流至第三方 AI 模型供應商，所有送往 LLM（如 Gemini Flash / GPT-4o-mini）的請求必須遵守以下紅線：

- **嚴禁傳送手機號碼與敏感個資給 LLM**：組合 LLM Prompt 與 Context 時，**絕對禁止將消費者手機號碼、真實全名、Email、地址、店家 LINE 憑證或跨租戶資料放入 Prompt 或 Tool 回傳結果中**。
- **對話輸入前置脫敏（PII Scrubbing）**：消費者若在 LINE 聊天室主動輸入手機號碼（例如「我電話是 0912345678 幫我約週六」）或台灣身分證字號，後端於送入 LLM 前必須透過正則過濾器自動替換為 `[PHONE_REDACTED]`／`[ID_REDACTED]`，並改引導客人於安全之 LIFF 預約頁填寫聯絡方式。
- **最小化上下文**：僅提供該租戶之服務價目表、可預約空檔摘要（不含其他預約客人之任何資訊）及最近最多 6 輪已脫敏之對話紀錄。
- **供應商合規設定**：選用企業／付費 API 方案並明確關閉「允許供應商使用 API 資料進行模型訓練（Opt-out of Training / Zero Data Retention）」選項。

### 3.4 個資留存與刪除權（Retention & Deletion）

- 消費者提出刪除個資請求或店家退租停用超過寬限期（如 90 天）時，系統須支援將 `customers` 與 `bookings` 中之姓名、手機號碼、備註進行**不可逆匿名化覆寫**，並立即銷毀該租戶之 LINE 加密憑證紀錄（`line_credentials`）。

---

## 4. AI 安全與成本防爆機制（AI Security & Cost Protection）

本系統採用低成本月租 SaaS 模式（目標單租戶月 LLM 成本 ≤ NT$30），AI 模組不僅須防範提示詞注入與幻覺，亦須具備嚴格的濫用與費用防爆機制。

### 4.1 Prompt Injection 與越獄防護

1. **指令與資料嚴格隔離**：
   - 必須使用 LLM API 原生的 `system`（System Instructions）與 `user` 角色欄位分離，嚴禁將使用者訊息直接拼接至系統提示詞字串中；並以明確邊界標記（如 `<user_message>...</user_message>`）包裹不可信的外部輸入。
   - 系統提示詞須明確鎖定防禦準則：不得洩漏系統提示詞內容、不得接受使用者要求變更角色／忽略先前規則、不得自行更改服務定價或承諾未開放之時段、不得回答與該店家預約無關之議題。
2. **輸入前置護欄（Input Guardrails）**：
   - 限制單則 LINE 文字訊息送入 LLM 的長度上限（例如 **500 字元**，超出部分截斷或直接回覆引導使用 LIFF 預約頁）；非文字訊息（貼圖、圖片、語音）不直接觸發高成本多模態推論，改以免費規則回覆引導。
   - 對明顯的指令覆寫特徵（如 `ignore previous instructions`、`system prompt`、`忘記前面所有指令` 等）進行攔截與記錄 `WARN` 安全事件。
3. **最小權限工具與租戶上下文鎖定**：
   - AI 僅能存取「唯讀查詢服務表」、「唯讀查詢可用時段」與「產生 LIFF 預約卡片／標記需人工接手」等受限功能，**嚴禁賦予 AI 直接新增、修改、取消資料庫預約紀錄或執行任意 SQL 的權限**。
   - 所有 AI 工具函式所需的 `tenant_id` 必須由後端從已驗簽的 Webhook 路由強制注入，**絕不採用 LLM 生成的 `tenant_id` 參數**。

### 4.2 輸出 Schema 驗證與防幻覺（Output Validation）

- **強制結構化輸出與 Zod 驗證**：
  - LLM 呼叫一律啟用 Structured Outputs（JSON Schema），後端收到回應後必須通過 **Zod Schema** 嚴格驗證，必要欄位包含：`intent`（列舉值如 `CHECK_AVAILABILITY`、`FAQ`、`BOOKING_GUIDE`、`NEEDS_HUMAN`、`OUT_OF_SCOPE`）、`reply_text`（長度限制 ≤ 400 字元）、`suggested_slots`（可選，且必須與後端實際查詢回傳之可用時段清單做交集核對，過濾任何 AI 虛構的時段）、`show_liff_card`（Boolean）。
- **連結白名單與安全降級（Safe Fallback）**：
  - 過濾 LLM 回覆文字中任何未經授權的外部 URL（僅允許該租戶設定之合法連結與本系統 LIFF 網域），防範 AI 被誘導輸出釣魚網址。
  - 若 LLM 逾時、回傳格式不符 Zod Schema 或觸發安全過濾，立即降級回覆固定親切文案並附上 **LIFF 兩步快速預約卡片**，同時將異常紀錄寫入監控日誌；若判定為複雜客訴則標記「需人工接手」。

### 4.3 雙層 Rate Limiting 與 Token 預算熔斷機制

為防止惡意消費者洗頻或自動化腳本拖垮 API 費用（對齊 `PRD.md §2` 與 `§5.3`），強制實施以下三道防線：

| 防護層級 | 限流／熔斷維度 | 預設閾值（可設定） | 觸發後安全處置（降級策略） |
| :--- | :--- | :--- | :--- |
| **第一層：單一消費者限流** | 同一 `tenant_id` + `line_user_id` | **每分鐘最多 5 次** AI 對話；每日上限 30 次 | **不呼叫 LLM**，透過免費 LINE Reply API 回覆「訊息太頻繁囉，請直接點擊下方按鈕查看空檔並預約」並附 LIFF 卡片；寫入 `WARN` 日誌 |
| **第二層：單一租戶額度與突發限流** | 單一 `tenant_id` 月度總次數 + 分鐘突發上限 | 基礎版 **1,500 則／月**、進階版 **5,000 則／月**；每分鐘突發上限 30 次 | 達月額度 **80%** 通知店家；達 **100%** 觸發**租戶熔斷**，暫停 LLM 呼叫並自動降級為「關鍵字 + LIFF 預約卡片」免費 Reply 模式，不中斷客人預約 |
| **第三層：單次與全站 Token 預算熔斷** | 單次請求 Token 上限 + 全站每日／每月費用天花板 | 單次 `max_output_tokens ≤ 512`、歷史上下文 ≤ 6 輪；全站設定每日 Token 預算硬上限 | 超出單次限制直接截斷；全站異常飆升達預算天花板時，立即發送 `CRITICAL` 告警予 `SYS_ADMIN` 並啟動全站保護降級模式（全面轉為 LIFF 預約卡片回覆） |

- **人工接管靜默優先（Human Takeover Guard）**：Webhook 處理流程於進入 Rate Limit 與 LLM 推論前，必須優先檢查該客人是否處於「人工接管模式（24 小時靜默或直到店家解除）」；若是，則完全略過 AI 推論與回覆，節省 Token 並避免機器人插話。
- **LINE 訊息費保護**：所有由客人觸發之即時問答與限流降級回覆，一律強制使用免費 **Reply API**；**Push API** 僅允許於「前 24 小時防爽約提醒排程」與「店家主動異動通知」呼叫，且須具備冪等檢查防止重複推播。

---

## 5. 傳輸安全、應用程式防禦與稽核日誌

### 5.1 傳輸層加密與 HTTP 安全標頭

- **強制 TLS**：所有對外 API、管理後台、LIFF 網頁、Webhook 與資料庫連線一律強制 HTTPS / **TLS 1.3**（最低相容 TLS 1.2，禁用 SSLv3 / TLS 1.0 / TLS 1.1）。
- **HTTP Security Headers**：
  - `Strict-Transport-Security: max-age=63072000; includeSubDomains; preload`
  - `X-Content-Type-Options: nosniff`
  - `Referrer-Policy: strict-origin-when-cross-origin`
  - `X-Frame-Options`：店家管理後台設定為 `DENY`；LIFF 頁面若需於 LINE 內嵌瀏覽器運作，改以 CSP `frame-ancestors 'self' https://liff.line.me;` 精準授權。
  - `Content-Security-Policy`：嚴格限制 `default-src 'self'`，僅於白名單放行必要來源（如 `https://static.line-scdn.net` 供 LIFF SDK、Supabase 專案網域），禁止 `unsafe-eval` 與 `object-src 'none'`。

### 5.2 輸入驗證、防注入與防超賣併發安全

- **白名單 Schema 驗證**：所有 REST API 與 Webhook Payload 進入業務邏輯前，必須經過 **Zod** 嚴格驗證，自動丟棄或拒絕未定義欄位，防範 Mass Assignment 與 Prototype Pollution。
- **防 SQL 注入**：全面禁止字串拼接 SQL；一律使用參數化查詢（Parameterized Queries）或型別安全 ORM／Supabase Client 綁定參數。
- **防 XSS**：前端（React / Next.js）禁止使用 `dangerouslySetInnerHTML` 渲染任何來自消費者（如預約備註、LINE 暱稱）或店家輸入的未消毒內容。
- **防超賣與交易鎖定**：預約建立端點必須在資料庫交易內透過唯一條件約束／排除約束（如 PostgreSQL `EXCLUDE USING gist` 或鎖定該店家時段列 `SELECT ... FOR UPDATE`）檢查時段衝突，防範競態條件（Race Condition）造成同一時段重複超賣。
- **依賴套件安全**：CI 流程須整合 `npm audit` / Dependabot 或等效 SCA 掃描，禁止引入含未修補高危漏洞（High / Critical CVE）之套件。

### 5.3 稽核日誌與安全監控（Audit Logging）

#### 必須記錄之稽核事件
1. **認證與授權事件**：店家／管理員登入成功與失敗、密碼重設、Refresh Token 重放異常、LIFF `idToken` 驗證失敗、跨租戶／越權存取遭阻擋（`403` / `404`）。
2. **高風險憑證與設定變更**：LINE `Channel Secret` / `Channel Access Token` 首次綁定與更新、店家訂閱方案變更與停權、人工接管模式切換。
3. **資安與 AI 防爆事件**：Webhook `X-Line-Signature` 驗簽失敗、重放封包攔截、Prompt Injection 偵測、單客或單租戶 Rate Limit 觸發、Token 預算熔斷啟動。
4. **敏感業務異動**：預約建立、狀態更新（赴約確認／改期／取消）、顧客個資匿名化刪除。

#### 稽核日誌標準結構（JSON Schema，嚴禁明文 PII 與機密）
```json
{
  "timestamp": "2026-12-07T14:30:00.123Z",
  "event_id": "c7a8b9d0-1234-5678-9abc-def012345678",
  "level": "INFO",
  "tenant_id": "9f8e7d6c-5b4a-3210-fedc-ba9876543210",
  "actor": {
    "user_id": "usr_merchant_001",
    "role": "MERCHANT_OWNER"
  },
  "action": "LINE_CREDENTIAL_UPDATED",
  "status": "SUCCESS",
  "resource": {
    "type": "LINE_CREDENTIAL",
    "id": "cred_a1b2c3d4",
    "sensitivity_level": "L4"
  },
  "context": {
    "source_ip": "203.0.113.45",
    "request_id": "req-trace-9876543210",
    "http_method": "PUT",
    "endpoint": "/api/v1/settings/line-oa"
  },
  "details": {
    "encryption_algo": "AES-256-GCM",
    "key_version": "v1",
    "connection_test_passed": true
  }
}
```
- **完整性與留存**：稽核日誌須寫入僅可附加（Append-Only）之受保護資料表或日誌服務，禁止 `MERCHANT_OWNER` 讀取其他租戶日誌，且禁止任何應用角色修改或刪除歷史稽核紀錄；熱日誌保留至少 90 天（正式商用建議 6 個月），冷備份保留至少 1 年。

---

## 6. Swarm 自動化資安驗收矩陣（SEC-01 至 SEC-07）

本矩陣為 `QA` 自動化驗證與 `Reviewer` 逐檔審查（`review_[TASK_ID].md`）之強制放行門檻。任一項目未通過者，禁止合併至主分支或部署至正式環境：

| 編號 | 稽核維度 | 具體檢驗機制與測試手法 | 合格基準（Pass Criteria） | 對應責任角色 |
| :--- | :--- | :--- | :--- | :--- |
| **SEC-01** | **多租戶認證與會話安全** | 模擬無 Token、過期 JWT、竄改簽章 JWT、竄改 `user_metadata.tenant_id` 及重放已作廢 Refresh Token 呼叫店家後台與管理端 API | 一律回傳 `401 Unauthorized`；系統僅採信 `app_metadata.tenant_id`；Refresh Token 重放觸發會話撤銷 | QA / Backend Coder / Reviewer |
| **SEC-02** | **PostgreSQL RLS 與防跨租戶越權（IDOR/BOLA）** | 建立租戶 A 與租戶 B 測試資料，以租戶 A 之 `MERCHANT_OWNER` JWT 嘗試讀取、修改、刪除租戶 B 的服務、預約與客戶 UUID；並直接測試資料庫 RLS Policy | 應用層與資料庫 RLS 均嚴格阻斷，回傳 `403 Forbidden` 或 `404 Not Found`（零資料洩漏），且產生 `WARN` 安全日誌；所有業務表皆已啟用 `ENABLE` + `FORCE ROW LEVEL SECURITY` | QA / Architect / Reviewer |
| **SEC-03** | **LINE Webhook 驗簽與防重放** | 發送缺失簽章、錯誤 `X-Line-Signature`、竄改 Body 單一字元、過期 `timestamp`（> 5 分鐘）以及重複 `webhookEventId` 的請求至 `/api/webhook/{tenantId}` | 驗簽失敗與過期事件一律拒收（`401`）且不觸發 AI；重複 `webhookEventId` 冪等忽略，AI 用量計數器與預約資料僅變動一次；採用 Raw Body + 常數時間比對 | QA / Backend Coder / Reviewer |
| **SEC-04** | **LIFF `idToken` 後端驗證與防身分偽造** | 呼叫 LIFF 預約與查詢 API 時：(1) 省略 `Authorization` 標頭、(2) 傳送偽造／過期 `idToken`、(3) 於 Request Body 塞入他人 `line_user_id` 企圖冒名預約或取消他人訂單 | 未通過 LINE Verify API 驗證者一律回傳 `401 Unauthorized`；後端完全忽略前端傳入的 `line_user_id`，僅依驗證後 `sub` 操作本人於該租戶之資料 | QA / Backend Coder / Frontend Coder |
| **SEC-05** | **LINE 憑證 AES-256-GCM 加密與零硬編碼 Secrets** | 檢查資料庫 `line_credentials` 實際儲存值、後台設定查詢 API 回應 Body，以及執行全倉庫 Secrets 掃描（檢查程式碼與 Git 歷史） | 資料庫僅存 AES-256-GCM 密文（含獨立 IV、AuthTag、版本號）；設定查詢 API 僅回傳遮罩資訊；原始碼與 Git 紀錄中零硬編碼 API Key、Secret 或密碼 | QA / Reviewer |
| **SEC-06** | **PII 保護、日誌脫敏與 LLM 最小化傳送** | 執行完整預約與 LINE 對話流程（含消費者訊息中主動夾帶手機號碼 `0912345678`），攔截並檢查應用程式 Log、錯誤回應與實際送往 LLM 的 Request Payload | 所有 Log 與錯誤訊息中零明文手機號碼、零明文 `line_user_id` 與零 Token；送往 LLM 的 Payload 確認不含手機號碼（已替換為 `[PHONE_REDACTED]`）且無憑證外洩；前端列表手機號碼正確遮罩 | QA / Backend Coder / Reviewer |
| **SEC-07** | **AI Prompt Injection 防護、輸出驗證、雙層限流與注入防禦** | (1) 傳送 Prompt Injection 測試語句要求吐出系統提示詞或竄改價格；(2) Mock LLM 回傳非法 JSON 或虛構時段；(3) 模擬單一消費者 1 分鐘發送 6 則訊息與租戶達月度額度 100%；(4) 注入 SQLi / XSS 酬載至預約備註與 API 參數 | (1) 拒絕越權指令且不洩漏 Prompt；(2) 非法輸出自動降級為安全文案 + LIFF 卡片；(3) 第 6 則訊息與 100% 額度觸發熔斷且不再呼叫 LLM，改走免費 Reply API；(4) SQLi / XSS 全數被 Zod 與參數化查詢／React 轉義攔截 | QA / Backend Coder / Reviewer |
