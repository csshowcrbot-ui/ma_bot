# Code Review & Application Security Audit Report — BookMate AI MVP (TASK-014)

- **任務編號**：`TASK-014`（REVIEWING 階段）
- **審查結論**：**`APPROVED`**
- **審查角色**：Code Reviewer & Application Security Auditor (`reviewer`)
- **審查基準**：`AGENTS.md §4–5`、`ADR.md`、`contracts/schema.sql`、`contracts/api.ts`、`docs/SDD_SECURITY.md (SEC-01 ~ SEC-07)`、`docs/SDD_SYSTEM.md`
- **前置門檻查核**：已確認 `.agents/reports/qa_pass_MVP.md` 存在且 5 個自動化測試套件（29 / 29 測試）、`tsc --noEmit`（0 errors）與 `next build`（22/22 routes）全數通過。

---

## 1. 全專案靜態安全與程式碼品質掃描（60 個 `src/` 檔案）

| 檢查項目 | 對應規範 | 掃描結果 | 狀態 |
| :--- | :--- | :--- | :---: |
| 硬編碼 Secrets / API Keys / JWT / 私鑰 | `AGENTS.md §5.1`、`SEC-05` | `0` 筆；`.env.example` 僅含空白範本，倉庫無 `.env` 實檔 | PASS |
| `SUPABASE_SERVICE_ROLE_KEY` 前端外洩 | `SDD_SECURITY.md §1.3` | 僅出現於伺服器端 `src/lib/db/index.ts`，零前端引用 | PASS |
| `dangerouslySetInnerHTML` / `eval(` / `new Function` | `AGENTS.md §5.2`、`SEC-07` | `0` 筆 | PASS |
| `any` 型別（`: any` / `as any` / `<any>`） | `AGENTS.md §4.2` | `0` 筆 | PASS |
| 空的 `catch {}` 例外吞噬 | `AGENTS.md §4.3` | `0` 筆 | PASS |
| 未脫敏 `console.*` 輸出 | `AGENTS.md §5.4`、`SEC-06` | `0` 筆業務程式碼直接呼叫（僅集中於 `src/lib/security/logger.ts`，輸出前一律經 `redactObject`/`redactPII` 脫敏） | PASS |
| `user_metadata` 誤用作為授權依據 | `ADR-004`、`SEC-01` | `0` 處採信（`src/lib/security/auth.ts` 明確僅讀 `app_metadata`） | PASS |
| 前端外顯 `lineUserId` 或明文 LINE 憑證 | `SDD_SECURITY.md §2.3, §3.2` | `lineUserId` 零前端顯示；`onboarding/line/page.tsx` 憑證輸入送出後即刻清空 state | PASS |

---

## 2. 資安驗收矩陣逐項審查（SEC-01 至 SEC-07）

### SEC-01：多租戶認證與會話安全 — **PASS**
- `src/lib/security/auth.ts`：
  - `verifyAccessTokenClaims`（L264–L306）於 Memory 與 Supabase 雙模式下均嚴格僅讀取 `app_metadata.role` 與 `app_metadata.tenant_id`，完全忽略 `user_metadata`。
  - `verifyHmacJwt`（L199–L255）強制鎖定 `alg === 'HS256'`、以 `safeEqual`（`crypto.timingSafeEqual`）驗證簽章、檢查 `exp` 效期與 `sub` 存在性。
  - 具備 Refresh Token Rotation 重放偵測（`detectRefreshTokenReplay` L141–L151），重放即撤銷該帳號所有會話並回傳 `401`。
  - `verifyCronSecret`（L368–L384）採常數時間比對 `Authorization: Bearer <CRON_SECRET>`。
- **全 API 路由認證覆蓋率（21/21 端點）**：
  - 全部 13 支 `/api/merchant/*` 端點均強制執行 `verifyMerchantAuth(req)`。
  - 全部 2 支 `/api/admin/*` 端點均強制執行 `verifyAdminAuth(req)`。
  - `/api/cron/reminders` 強制執行 `verifyCronSecret(req)`。
  - `/api/webhook/[tenantId]` 強制執行 `verifyLineSignature(...)`。
  - `/api/liff/[tenantId]/bookings` 與 `/bookings/me` 強制執行 `verifyLiffIdToken(...)`（公開唯讀的 `/services` 與 `/availability` 依規格開放）。

### SEC-02：PostgreSQL RLS 與防跨租戶越權（IDOR/BOLA） — **PASS**
- `contracts/schema.sql`：全部 12 張資料表均已同時啟用 `ENABLE ROW LEVEL SECURITY` 與 `FORCE ROW LEVEL SECURITY`，且 `app_current_tenant_id()` 優先讀取交易參數 `app.current_tenant_id`，次之讀取 `auth.jwt() -> 'app_metadata' ->> 'tenant_id'`。
- 應用層所有店家端路由（如 `src/app/api/merchant/bookings/[bookingId]/route.ts`）一律以 `auth.tenantId` 作為資料查詢範圍，絕不信任客戶端傳入的 `tenantId`。
- `src/app/api/webhook/[tenantId]/route.ts`（L343–L370）處理 Postback 時強制驗證 `booking.customerId === customer.id`，跨顧客操作即刻阻斷並寫入 `WARN` 級別 `LINE_POSTBACK_IDOR_BLOCKED` 稽核日誌（僅記錄雜湊後的 `lineUserHash`）。

### SEC-03：LINE Webhook 強制驗簽與防重放 — **PASS**
- `src/app/api/webhook/[tenantId]/route.ts`（L133–L180）與 `src/lib/line/signature.ts`：
  - 先以 `await req.text()` 取得未經 JSON 解析的 Raw Body。
  - 以 AAD `${tenant.id}:channel_secret` 解密租戶密鑰後，透過 `verifyLineSignature` 計算 `Base64(HMAC-SHA256(rawBody, channelSecret))` 並以 `crypto.timingSafeEqual` 比對 `X-Line-Signature`，失敗一律回傳 `401` 並寫入 `WARN` 稽核日誌。
  - 空事件陣列（LINE Console Verify）正確回傳 `200` 並更新 `webhookVerifiedAt`。
  - 每筆事件皆驗證 5 分鐘時間窗（`isEventTimestampFresh`）並透過 `repo.claimWebhookEvent` 進行 `webhookEventId` 冪等去重，防止重放與重複扣額度。

### SEC-04：LIFF `idToken` 後端驗證與防身分偽造 — **PASS**
- `src/lib/line/liff-verify.ts`（L25–L94）：向 `https://api.line.me/oauth2/v2.1/verify` 提交 `id_token` 與租戶 `client_id`，嚴格驗證 HTTP 200、`sub` 非空、`aud === expectedChannelId` 及 `exp > nowSec`；失敗一律拋出 `401 UNAUTHORIZED`。
- `src/app/api/liff/[tenantId]/bookings/route.ts`（L24–L68）與 `bookings/me/route.ts`（L31–L43）：使用 Zod 白名單 Schema 剝除未定義欄位（含偽造之 `lineUserId` / `tenantId`），強制以驗證後的 `identity.lineUserId`（`sub`）綁定顧客與預約。

### SEC-05：LINE 憑證 AES-256-GCM 加密與零硬編碼 Secrets — **PASS**
- `src/lib/security/crypto.ts`：採用 `aes-256-gcm`、每次加密皆以 `crypto.randomBytes(12)` 產生獨立 96-bit IV、128-bit Auth Tag，封裝為 `v1:<iv>:<tag>:<ct>`，並綁定 AAD（`${tenantId}:channel_secret`、`${tenantId}:channel_access_token`、`${tenantId}:phone`）防範密文置換攻擊；生產環境缺少 `CREDENTIAL_ENCRYPTION_KEY` 時 Fail-Fast 中止。
- `src/app/api/merchant/line-config/route.ts` 與 `src/app/api/_lib/helpers.ts`（`toLineConfigResponse` L190–L220）：僅回傳 `secretConfigured` 與末 4 碼遮罩 `tokenMasked`，零明文憑證回傳；憑證異動皆寫入 `L4` 級別稽核日誌。

### SEC-06：PII 保護、日誌脫敏與 LLM 最小化傳送 — **PASS**
- `src/lib/security/pii.ts` 與 `src/lib/security/logger.ts`：`redactPII` 與 `redactObject` 自動遮蔽台灣手機號碼（`[PHONE_REDACTED]`）、身分證字號（`[ID_REDACTED]`）、Email、Bearer Token、JWT、API Key、LINE User ID 及敏感鍵名；`errorResponse`（`src/lib/http/response.ts` L79–L94）於未預期 500 錯誤絕不外洩原始錯誤訊息或 Stack Trace。
- `src/lib/ai/orchestrator.ts`（L400–L402, L776, L785–L792）：送往 LLM 前對即時訊息、歷史上下文與店家 FAQ 皆執行 `redactPII`，系統提示詞與工具回傳皆不含顧客手機號碼或憑證。
- 列表 DTO（`toBookingListItemDto`、`toCustomerListItemDto`）預設僅回傳 `phoneMasked`，僅於已認證之單筆預約詳情（`toBookingDetailDto`）解密顯示完整電話。

### SEC-07：AI 護欄、雙層限流、防超賣與 HTTP 安全標頭 — **PASS**
- **AI 護欄與防爆（`src/lib/ai/orchestrator.ts` & `src/lib/ai/guardrails.ts`）**：
  - 執行順序正確：Step 1 人工接管 24h 靜默優先 → Step 2 單客限流（5 次/分、30 次/日）→ Step 3 Prompt Injection 攔截 → Step 4 租戶月額度原子扣減（80% 告警、100% 熔斷降級為免費 LIFF 卡片）→ Step 5 `system`/`user` 角色隔離 + `<user_message>` 邊界包裹 + 唯讀租戶鎖定工具 → Step 6 6 秒逾時保護（失敗退還額度）→ Step 7 Zod `AiStructuredOutputSchema` 驗證 + 真實時段交集過濾防幻覺 + 連結白名單過濾 + PII 脫敏。
  - `src/lib/line/dispatcher.ts`：所有即時問答與降級回覆一律走免費 Reply API；付費 Push API 嚴格限定 `REMINDER` / `MERCHANT_NOTIFY` 且受單客每日 3 則軟上限保護。
- **防超賣併發鎖定（`src/lib/booking/booking-service.ts`）**：驗證營業時間、公休日、封鎖時段與既有有效預約後透過 `insertBookingAtomic` / `updateBookingAtomic` 原子寫入，衝突回傳 `409 BOOKING_SLOT_CONFLICT`；取消／完成／爽約時自動將待發提醒標記為 `SKIPPED`。
- **HTTP 安全標頭（`next.config.ts`）**：設定 `poweredByHeader: false`、HSTS（`max-age=63072000; includeSubDomains; preload`）、`X-Content-Type-Options: nosniff`、`Referrer-Policy: strict-origin-when-cross-origin`；非 LIFF 路由強制 `X-Frame-Options: DENY` 與 `frame-ancestors 'none'`，`/liff/:path*` 精準授權 `frame-ancestors 'self' https://liff.line.me` 與 `https://static.line-scdn.net`，且無 `unsafe-eval` 並設定 `object-src 'none'`。

---

## 3. 非阻塞性建議（Informational / `[MINOR-STYLE]`）

本次審查未發現任何 `[CRITICAL-SEC]` 或 `[MAJOR-BUG]` 問題。以下兩點屬低風險改善建議，不影響 MVP 合併放行，可列於後續迭代處理：

1. **`[MINOR-STYLE]` 環境變數命名一致性（`.env.example:20` vs `src/lib/security/crypto.ts:145`）**
   - `.env.example` 定義為 `LOG_PII_SALT=`，而 `src/lib/security/crypto.ts` 內 `hashLineUserId` 讀取的是 `process.env.LOG_HASH_SALT`（未設定時會安全自動產生 process-level 隨機 salt，故無安全漏洞）。建議後續統一為 `LOG_HASH_SALT` 或同時相容兩者。
2. **`[INFO]` 生產環境 Supabase Repository 接線（`src/lib/db/index.ts:42-57`）**
   - 依 `ADR-005`，`STORAGE_MODE=supabase` 目前已實作 Fail-Fast 防護（禁止生產環境靜默退回 In-Memory），待正式環境啟用 Supabase PostgreSQL 時需補上 `SupabaseRepository` 實作並串接 `contracts/schema.sql` 之 `create_booking_atomic` RPC。

---

## 4. 最終審查結論

**`APPROVED`** — 全專案符合 `AGENTS.md §4–5`、`ADR.md`、`contracts/` 與 `docs/SDD_SECURITY.md`（SEC-01 至 SEC-07）所有強制要求，零阻塞性資安或邏輯缺陷，同意由 `PM` / `Coordinator` 結案並推進至 `DONE`。
