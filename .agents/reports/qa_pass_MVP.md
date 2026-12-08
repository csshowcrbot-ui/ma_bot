# QA Verification Report — BookMate AI MVP (TASK-013)

- **任務編號**：`TASK-013`（VERIFYING 階段）
- **驗證結論**：**PASS**（全部 5 個自動化測試套件共 29 項測試、TypeScript 靜態型別檢查與 Next.js 生產建置皆 100% 通過）
- **驗證角色**：Independent QA & Verification Engineer (`qa`)
- **驗證基準**：`docs/SDD_SYSTEM.md`、`docs/SDD_SECURITY.md §6 (SEC-01 ~ SEC-07)`、`docs/SDD_UI.md §5–6`、`ADR.md`、`contracts/api.ts`、`contracts/schema.sql`

---

## 1. 自動化測試套件清單與逐項驗證結果

| 測試檔案 | 對應規格 / 資安條目 | 測試數 | 結果 | 驗證涵蓋重點 |
| :--- | :--- | :---: | :---: | :--- |
| `tests/security-auth-rls.test.ts` | SEC-01 & SEC-02 | 7 / 7 | PASS | 無 Token / 過期 JWT / 竄改簽章 JWT / 偽造 `user_metadata.tenant_id` 與 `role` 皆回 `401`/`403`；RTR Refresh Token 重放偵測立即撤銷會話；租戶 A 跨店讀改刪租戶 B 服務/預約/顧客全數阻斷（`404`）且列表零資料洩漏；`contracts/schema.sql` 全部 12 張業務表靜態檢查均含 `ENABLE` 與 `FORCE ROW LEVEL SECURITY`，且 `app_current_tenant_id()` 僅讀取 `app_metadata`。 |
| `tests/line-webhook-liff.test.ts` | SEC-03 & SEC-04 | 6 / 6 | PASS | `/api/webhook/[tenantId]` 缺簽章、錯誤簽章、竄改 Body 單字元皆回 `401`；LINE Verify 空事件回 `200` 並寫入 `webhookVerifiedAt`；過期事件（> 5 分鐘）拒收忽略；重複 `webhookEventId` 冪等去重不重複扣額度；Postback `request_change` 不直接取消並回傳 Quick Reply、`confirm_booking` 冪等更新為 `CONFIRMED`、`confirm_cancel` 取消並立即釋放時段、跨顧客 Postback IDOR 阻斷；`/api/liff/[tenantId]/bookings` 與 `/bookings/me` 缺授權或偽造 `idToken` 回 `401`、Body 夾帶他人 `lineUserId` 完全忽略僅採信 LINE Verify `sub`。 |
| `tests/crypto-pii-redaction.test.ts` | SEC-05 & SEC-06 | 4 / 4 | PASS | `encryptField`/`decryptField`（AES-256-GCM + AAD）同明文二次加密產出不同 IV 與密文、符合 `v1:<iv>:<tag>:<ct>`、竄改 AAD 或密文解密失敗；`PUT/GET /api/merchant/line-config` 資料庫僅存密文、API 回應僅含末 4 碼遮罩（`****7a9f`）零明文洩漏；`redactPII`、`redactObject`、`logStructured` 與 AI Orchestrator 處理含 `0912345678` 訊息時，Log、對話紀錄與送往 LLM 的 Payload 均零明文手機（替換為 `[PHONE_REDACTED]`）。 |
| `tests/booking-concurrency.test.ts` | 防超賣、時段引擎、Cron 提醒 | 4 / 4 | PASS | 主服務 + 加購（卸甲）動態加總總時長與總價，正確排除公休日、`blocked_slots` 與既有預約；併發／重疊搶約同一時段僅第 1 筆成功、第 2 筆回 `409 BOOKING_SLOT_CONFLICT`；相同 `idempotencyKey` 重送冪等回傳原預約；取消後時段立即釋放；`/api/cron/reminders` 無效 `CRON_SECRET` 回 `401`，到期 `PENDING` 發送提醒標 `SENT`，已取消與 `MANUAL:` 預約標 `SKIPPED` 不浪費 Push。 |
| `tests/ai-guardrails-ui-validation.test.ts` | SEC-07 & UI 驗證 | 8 / 8 | PASS | 24 小時人工接管完全靜默（0 LLM 呼叫、0 額度扣減、0 回覆）；單客每分鐘 > 5 次限流（第 6 次不呼叫 LLM、不扣額度、走免費 Reply API）；租戶達月額度 100% 熔斷降級靜態 LIFF 卡片；Prompt Injection 攔截；Mock LLM 回傳非法 JSON 安全降級、虛構時段自動過濾、非白名單釣魚 URL 替換為 `[連結已過濾]`；`src/components/ui/validation.ts` 台灣手機正規化與 `0812345678` 阻擋、10 碼英數密碼規則、備註 200 字上限皆通過。 |

---

## 2. 真實終端機驗證輸出

### 2.1 `npx.cmd vitest run --reporter=verbose`（Exit Code: `0`）

```text
 RUN  v3.2.7 G:/AI Tools/MA_BOT

 ✓ tests/crypto-pii-redaction.test.ts (4 tests)
   ✓ produces distinct IV/ciphertext on repeated encryption, follows v1:<iv>:<tag>:<ct>, and rejects tampered AAD or ciphertext
   ✓ stores only ciphertext in DB and returns only last-4-char mask on PUT/GET /api/merchant/line-config
   ✓ redacts Taiwan phone numbers in redactPII, redactObject, and logStructured
   ✓ scrubs 0912345678 from both logs and LLM payload in AI Orchestrator
 ✓ tests/ai-guardrails-ui-validation.test.ts (8 tests)
   ✓ stays completely silent during 24h human takeover (0 LLM calls, 0 quota, 0 replies)
   ✓ enforces per-customer 5/min rate limit (6th message skips LLM, skips quota, uses free Reply API)
   ✓ trips tenant 100% monthly quota circuit breaker and degrades to static LIFF booking card
   ✓ blocks Prompt Injection attempts before calling LLM or consuming quota
   ✓ safely degrades on invalid LLM JSON output, filters hallucinated slots, and enforces URL whitelist
   ✓ normalizes valid Taiwan mobile numbers and rejects invalid 0812345678
   ✓ enforces ADR-004 10+ char alphanumeric password policy
   ✓ enforces customer note 200-character maximum
 ✓ tests/booking-concurrency.test.ts (4 tests)
   ✓ computes dynamic duration/price for main + add-on and excludes closed day, blocked_slots, and active bookings
   ✓ allows only 1 booking on concurrent/overlapping attempts, returns 409 BOOKING_SLOT_CONFLICT for 2nd, handles idempotency, and releases on cancel
   ✓ rejects invalid CRON_SECRET with 401
   ✓ sends due PENDING reminder and marks SENT, while marking CANCELLED and MANUAL: bookings SKIPPED without wasting Push
 ✓ tests/line-webhook-liff.test.ts (6 tests)
   ✓ rejects missing signature, wrong signature, and 1-char tampered body with 401
   ✓ returns 200 and updates webhookVerifiedAt on LINE Console Verify (empty events)
   ✓ ignores stale events (> 5 minutes old) and deduplicates repeated webhookEventId without double-charging quota
   ✓ handles anti-no-show Postback two-step confirmation, idempotent confirm_booking, and confirm_cancel slot release
   ✓ rejects missing Authorization or forged idToken with 401 on /bookings and /bookings/me
   ✓ completely ignores spoofed lineUserId in request body and binds booking strictly to verified LINE sub
 ✓ tests/security-auth-rls.test.ts (7 tests)
   ✓ rejects requests without Authorization token on /api/merchant/* and /api/admin/*
   ✓ rejects expired JWT on /api/merchant/* and /api/admin/*
   ✓ rejects tampered-signature JWT on /api/merchant/* and /api/admin/*
   ✓ completely ignores spoofed user_metadata.tenant_id and user_metadata.role
   ✓ detects Refresh Token replay and immediately revokes all active sessions for that user
   ✓ strictly blocks Tenant A from reading, modifying, or deleting Tenant B services, bookings, and customers
   ✓ verifies every CREATE TABLE in contracts/schema.sql has ENABLE and FORCE ROW LEVEL SECURITY

 Test Files  5 passed (5)
      Tests  29 passed (29)
   Duration  4.65s
```

### 2.2 `npx.cmd tsc --noEmit`（Exit Code: `0`）

```text
Command exited with code 0. (0 TypeScript errors)
```

### 2.3 `npm.cmd run build`（Exit Code: `0`）

```text
> bookmate-ai@0.1.0 build
> next build

   ▲ Next.js 15.5.29

   Creating an optimized production build ...
 ✓ Compiled successfully in 5.9s
   Linting and checking validity of types ...
   Collecting page data ...
 ✓ Generating static pages (22/22)
   Finalizing page optimization ...
   Collecting build traces ...

Route (app)                                           Size  First Load JS
┌ ○ /                                                162 B         106 kB
├ ○ /_not_found                                      993 B         104 kB
├ ƒ /api/admin/tenants                               170 B         103 kB
├ ƒ /api/admin/tenants/[tenantId]/plan               170 B         103 kB
├ ƒ /api/cron/reminders                              170 B         103 kB
├ ƒ /api/liff/[tenantId]/availability                170 B         103 kB
├ ƒ /api/liff/[tenantId]/bookings                    170 B         103 kB
├ ƒ /api/liff/[tenantId]/bookings/me                 170 B         103 kB
├ ƒ /api/liff/[tenantId]/services                    170 B         103 kB
├ ƒ /api/merchant/blocked-slots                      170 B         103 kB
├ ƒ /api/merchant/blocked-slots/[slotId]             170 B         103 kB
├ ƒ /api/merchant/bookings                           170 B         103 kB
├ ƒ /api/merchant/bookings/[bookingId]               170 B         103 kB
├ ƒ /api/merchant/business-hours                     170 B         103 kB
├ ƒ /api/merchant/customers                          170 B         103 kB
├ ƒ /api/merchant/customers/[customerId]/takeover    170 B         103 kB
├ ƒ /api/merchant/dashboard/metrics                  170 B         103 kB
├ ƒ /api/merchant/line-config                        170 B         103 kB
├ ƒ /api/merchant/line-config/test                   170 B         103 kB
├ ƒ /api/merchant/services                           170 B         103 kB
├ ƒ /api/merchant/services/[serviceId]               170 B         103 kB
├ ƒ /api/merchant/tenant                             170 B         103 kB
├ ƒ /api/webhook/[tenantId]                          170 B         103 kB
├ ○ /calendar                                      11.2 kB         122 kB
├ ○ /conversations                                  7.1 kB         118 kB
├ ○ /dashboard                                     7.27 kB         118 kB
├ ƒ /liff/[tenantId]/book                          10.8 kB         118 kB
├ ○ /login                                         4.08 kB         183 kB
├ ○ /onboarding/line                               9.04 kB         120 kB
├ ○ /register                                      5.16 kB         184 kB
└ ○ /settings                                      11.6 kB         122 kB
```

---

## 3. 權限邊界合規聲明

本次驗證僅寫入以下授權檔案，未修改 `src/`、`contracts/`、`ADR.md` 或 `docs/` 下任何檔案：
- `tests/security-auth-rls.test.ts`
- `tests/line-webhook-liff.test.ts`
- `tests/crypto-pii-redaction.test.ts`
- `tests/booking-concurrency.test.ts`
- `tests/ai-guardrails-ui-validation.test.ts`
- `tests/memory-auth-session.test.ts`
- `.agents/reports/qa_pass_MVP.md`

---

## 4. 回歸驗證紀錄（Dev 預覽模式 CSP / globalThis 共享 / 本地 Memory Auth 修復）

針對 `#17` 修復項目（`next.config.ts` dev 期 CSP、`auth.ts`/`db/index.ts`/`crypto.ts` `globalThis` 跨 chunk 共享、`/api/auth/login|register|logout`、`/login` Demo 一鍵登入與 `ErrorRetryCard` 登入導引），新增 `tests/memory-auth-session.test.ts`（3 項測試）並重跑全套回歸驗證：

1. **`tests/memory-auth-session.test.ts`（3 / 3 PASS）**：
   - `POST /api/auth/login` 以 `demo@bookmate.tw` / `DemoPass1234` 登入成功（200），寫入 `HttpOnly; SameSite=lax; Path=/` 之 `bookmate_access_token` Cookie；攜帶該 Cookie 呼叫 `GET /api/merchant/dashboard/metrics`、`GET /api/merchant/tenant` 與 `GET /api/merchant/services` 皆回傳 `200` 並取得預載資料。
   - 錯誤密碼呼叫 `POST /api/auth/login` 嚴格回傳 `401` 且不寫入 Cookie；未攜帶 Cookie 呼叫 `/api/merchant/*` 仍嚴格回傳 `401`（SEC-01 未放寬）。
   - `POST /api/auth/logout` 正確清除 `bookmate_access_token`（`Max-Age=0`）。
2. **`npx.cmd vitest run`（Exit Code: `0`）**：`Test Files 6 passed (6)`，`Tests 32 passed (32)`（含 SEC-01~07 全數通過）。
3. **`npx.cmd tsc --noEmit`（Exit Code: `0`）**：0 TypeScript 錯誤。
4. **`npm.cmd run build`（Exit Code: `0`）**：25/25 路由建置成功（含新增之 `/api/auth/login`、`/api/auth/logout`、`/api/auth/register`）。

狀態維持 **PASS**，可交由 `PM` / `Reviewer` 檢視或推進。
