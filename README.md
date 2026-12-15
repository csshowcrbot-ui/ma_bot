# 美約助手 AI（BookMate AI）

專為台灣個人美業與預約制工作室打造的 **LINE AI 24 小時自動預約與防爽約助手**（多租戶 SaaS）。

- **技術棧**：Next.js 15（App Router）+ TypeScript（嚴格模式）+ Tailwind CSS v4 + Zod + Supabase + Vitest
- **核心能力**：
  - LINE OA Webhook HMAC-SHA256 驗簽、防重放與 24H AI 問答查空檔（免費 Reply API 優先）
  - 消費者端 LIFF 兩步快速預約（`/liff/[tenantId]/book`），具防超賣交易鎖定
  - 預約前 24 小時防爽約確認卡排程（`/api/cron/reminders`）
  - 店家行動優先管理後台：營運總覽（`/dashboard`）、預約行事曆（`/calendar`）、AI 對話與人工接管（`/conversations`）、服務與 LINE OA 設定（`/settings`）

---

## 本地開發

### 1. 環境需求
- Node.js `>= 20.18.0`（建議 Node 20 LTS 或 22+）

### 2. 安裝依賴與設定環境變數
```bash
npm install
cp .env.example .env.local
```

### 3. 啟動開發伺服器與驗證
```bash
# 啟動本地開發（預設使用 STORAGE_MODE=memory，內建 demo-salon 展示資料）
npm run dev

# 型別檢查
npm run typecheck

# 執行自動化測試
npm run test

# 生產環境建置
npm run build
```

> **Windows PowerShell 提示**：若環境禁止執行 `npm.ps1`，請改用 `npm.cmd` 與 `npx.cmd`（例如 `npm.cmd run dev`）。

本地 Memory 模式內建展示帳號（可於 `/login` 點擊一鍵體驗）：
- **Email**：`demo@bookmate.tw`
- **Password**：`DemoPass1234`
- **LIFF 預約預覽**：`http://localhost:3000/liff/demo-salon/book`

---

## 上傳至 GitHub

1. 確認本機未追蹤敏感檔案（`.env`、`.env.local`、`.env.production` 已列於 `.gitignore`，僅保留 `.env.example`）：
   ```bash
   git status
   ```
2. 初始化並推送至 GitHub（若尚未建立遠端倉庫，請先於 GitHub 建立空 Repository）：
   ```bash
   git init
   git branch -M main
   git add .
   git commit -m "chore: initial BookMate AI deployment setup"
   git remote add origin https://github.com/<your-username>/<your-repo>.git
   git push -u origin main
   ```

---

## 部署至 Railway（與 GitHub 同步）

本專案已內建 `railway.json` 與健康檢查端點 `/api/health`，推送至 GitHub `main` 分支即可自動觸發建置與部署：

1. 前往 [Railway](https://railway.com) → **New Project** → **Deploy from GitHub repo**，選擇此 Repository。
2. Railway 會自動讀取 `railway.json`：
   - **Build Command**：`npm run build`
   - **Start Command**：`npm run start`（自動監聽 `0.0.0.0:$PORT`）
   - **Healthcheck Path**：`/api/health`
3. 前往服務的 **Settings → Networking → Generate Domain** 取得公開 HTTPS 網域（例如 `https://bookmate-ai-production.up.railway.app`）。
4. 於服務的 **Variables** 頁面依部署模式設定環境變數（見下方清單），儲存後 Railway 會自動重新部署。

### 金鑰產生指令

於本機終端機執行以下指令產生隨機 32-byte Hex 金鑰（每次執行皆為獨立金鑰，請勿混用）：

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

### 模式 A（最推薦）：Railway 內建 PostgreSQL 正式模式（`STORAGE_MODE=postgres`）

最簡單且完整的正式上線方式：**無須另外申請 Supabase**，直接在 Railway 同一個專案中連結內建 PostgreSQL 服務，應用程式啟動時會自動冪等建表（含防超賣約束與完整業務資料表），永久保存所有店家、預約、顧客與加密憑證資料：

#### 步驟 1：在 Railway 新增並連結 PostgreSQL
1. 在同一個 Railway Project 點選 **+ New → Database → Add PostgreSQL**。
2. 切換回本應用的 **Variables** 頁面，點擊 **+ New Variable → Add Reference**，選擇 `DATABASE_URL`（Railway 會自動填入 `${{Postgres.DATABASE_URL}}`）。

#### 步驟 2：設定環境變數（請移除 `ALLOW_IN_MEMORY_STORE_IN_PROD`）

| 環境變數 | 必填 | 範例 / 說明 |
| :--- | :---: | :--- |
| `NEXT_PUBLIC_APP_URL` | 必填 | Railway 產生的公開 HTTPS 網域，例如 `https://your-app.up.railway.app` |
| `STORAGE_MODE` | 必填 | `postgres` |
| `DATABASE_URL` | 必填 | Railway PostgreSQL 連線字串（直接引用 `${{Postgres.DATABASE_URL}}`） |
| `CREDENTIAL_ENCRYPTION_KEY` | 必填 | 64 位 Hex 字串（32-byte AES-256-GCM 主金鑰，請妥善備份） |
| `AUTH_JWT_SECRET` | 必填 | 64 位 Hex 字串（店家登入會話 JWT 簽章密鑰） |
| `CRON_SECRET` | 必填 | 64 位 Hex 字串（搭配 Railway Cron 每日觸發 `POST /api/cron/reminders`） |
| `LOG_PII_SALT` | 必填 | 64 位 Hex 字串（日誌 PII 單向雜湊鹽值） |
| `GEMINI_API_KEY` | 建議 | Google Gemini API Key（AI 客服主模型） |
| `OPENAI_API_KEY` | 選填 | OpenAI API Key（備援模型） |

#### 步驟 3：驗證健康檢查並註冊第一位真實美業店家
1. 儲存變數並等待 Railway 重新部署完成，開啟 `https://<your-domain>/api/health` 確認回傳 `storageMode: "postgres"`。
2. 開啟 `https://<your-domain>/register` 註冊真實工作室帳號，系統會自動建立永久租戶與預設營業時間，並核發 `HttpOnly; Secure; SameSite=Lax` Cookie 導向 `/dashboard`。
3. 接著於 `/settings` 設定服務項目、營業時間與 **LINE OA 憑證**即可正式上線接客！

---

### 模式 B：Railway Demo 預覽模式（無需資料庫，快速展示）

適合先於 Railway 上線展示完整 UI、Demo 登入與預約流程（注意：重啟容器後記憶體資料將重置）：

| 環境變數 | 必填 | 範例 / 說明 |
| :--- | :---: | :--- |
| `NEXT_PUBLIC_APP_URL` | 必填 | Railway 產生的公開 HTTPS 網域，例如 `https://your-app.up.railway.app` |
| `STORAGE_MODE` | 必填 | `memory` |
| `ALLOW_IN_MEMORY_STORE_IN_PROD` | 必填 | `true`（允許於生產容器啟用 Memory 模式） |
| `CREDENTIAL_ENCRYPTION_KEY` | 必填 | 64 位 Hex 字串（32-byte AES-256-GCM 主金鑰） |
| `AUTH_JWT_SECRET` | 必填 | 64 位 Hex 字串（Memory 模式 JWT 簽章密鑰） |
| `LOG_PII_SALT` | 必填 | 64 位 Hex 字串（日誌 PII 單向雜湊鹽值） |
| `CRON_SECRET` | 建議 | 64 位 Hex 字串（保護 `/api/cron/reminders`） |
| `GEMINI_API_KEY` | 選填 | 若需即時測試 Gemini Flash AI 回覆再填入 |

---

### 模式 C：Supabase 託管模式（`STORAGE_MODE=supabase`）

當您準備開放真實美業店家試用並永久保存所有預約、服務項目、LINE OA 加密憑證與顧客資料時，請依以下 4 個步驟切換至 `STORAGE_MODE=supabase`：

#### 步驟 1：建立 Supabase 專案並取得金鑰
1. 登入 [Supabase Dashboard](https://supabase.com/dashboard) → 點選 **New project**，選擇鄰近台灣之區域（建議 **Northeast Asia (Tokyo)** 或 **Southeast Asia (Singapore)**）並設定資料庫密碼。
2. 專案建立完成後，前往 **Project Settings → API** 記下三個值：
   - **Project URL**（對應 `NEXT_PUBLIC_SUPABASE_URL`）
   - **`anon` `public` key**（對應 `NEXT_PUBLIC_SUPABASE_ANON_KEY`）
   - **`service_role` `secret` key**（對應 `SUPABASE_SERVICE_ROLE_KEY`，**僅填於 Railway 後端環境變數，切勿寫入前端或提交 Git**）

#### 步驟 2：於 Supabase SQL Editor 執行 `contracts/schema.sql`
1. 在 Supabase 左側選單開啟 **SQL Editor → New query**。
2. 完整複製本專案的 [`contracts/schema.sql`](./contracts/schema.sql) 內容並貼上，點擊 **Run** 執行。
3. 確認執行成功（無紅字錯誤），此腳本會自動建立：
   - 所有多租戶業務資料表（`tenants`、`services`、`business_hours`、`blocked_slots`、`customers`、`bookings`、`line_credentials`、`ai_usage_quotas`、`reminder_jobs`、`processed_webhook_events`、`audit_logs`）
   - 資料庫層防超賣排他約束（`EXCLUDE USING gist`）
   - 全表強制 **PostgreSQL Row-Level Security（RLS）** 隔離策略

#### 步驟 3：在 Railway 設定 `STORAGE_MODE=supabase` 與所有必要環境變數
前往 Railway 服務的 **Variables** 頁面，**移除** `ALLOW_IN_MEMORY_STORE_IN_PROD`，並設定以下變數後重新部署（建議確認 `/api/health` 回傳 `storageMode: "supabase"`）：

| 環境變數 | 必填 | 範例 / 說明 |
| :--- | :---: | :--- |
| `NEXT_PUBLIC_APP_URL` | 必填 | 正式 HTTPS 網域，例如 `https://bookmate.your-domain.com` |
| `STORAGE_MODE` | 必填 | `supabase` |
| `NEXT_PUBLIC_SUPABASE_URL` | 必填 | Supabase Project URL（`https://<project-ref>.supabase.co`） |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | 必填 | Supabase `anon` Public Key |
| `SUPABASE_SERVICE_ROLE_KEY` | 必填 | Supabase `service_role` Secret Key（**僅限後端環境變數，嚴禁暴露前端**） |
| `CREDENTIAL_ENCRYPTION_KEY` | 必填 | 64 位 Hex 字串（32-byte AES-256-GCM 主金鑰，請妥善備份以防 LINE 憑證無法解密） |
| `CRON_SECRET` | 必填 | 64 位 Hex 字串（搭配 Railway Cron 每日觸發 `POST /api/cron/reminders`） |
| `LOG_PII_SALT` | 必填 | 64 位 Hex 字串（日誌 PII 單向雜湊鹽值） |
| `GEMINI_API_KEY` | 必填 | Google Gemini API Key（AI 客服主模型） |
| `OPENAI_API_KEY` | 選填 | OpenAI API Key（備援模型） |

#### 步驟 4：註冊第一位真實美業店家
1. 部署完成後，開啟 `https://<your-domain>/register`。
2. 輸入**工作室名稱**（2–40 字）、**Email** 與**密碼**（10–64 碼，需同時含英文字母與數字且無空白）並送出。
3. 伺服器會透過 `POST /api/auth/register` 自動完成：
   - 於 Supabase Auth 建立帳號並將 `role: "MERCHANT_OWNER"` 與 `tenant_id` 安全寫入受保護的 `app_metadata`
   - 於 `tenants` 建立永久租戶資料與預設 7 天營業時間（週日公休、週一～週六 10:00–20:00）
   - 核發 `HttpOnly; Secure; SameSite=Lax` 的 `sb-access-token` Cookie 並直接進入 `/dashboard`
4. 接著即可於後台 `/settings` 完成服務項目建置、營業時間微調與 **LINE OA 憑證綁定**，正式開始接客！

---

## 平台系統管理員（`/admin`）登入方式

平台維運管理者可透過 `/admin` 檢視全站租戶狀態、LINE 綁定情形、本月 AI 回覆與 Token 消耗，並調整任一租戶的方案（`BASIC` / `PRO`）、狀態（`TRIAL` / `ACTIVE` / `SUSPENDED`）與自訂月度 AI 額度上限。

### 方式一：透過環境變數啟用（推薦，適用於 `memory` / `postgres` 模式）
1. 在 `.env.local` 或 Railway **Variables** 設定以下兩個伺服器端環境變數（皆須為非空字串，請使用高強度密碼）：
   - `SYS_ADMIN_EMAIL`：平台管理員登入 Email
   - `SYS_ADMIN_PASSWORD`：平台管理員登入密碼
2. 前往 `/login` 輸入上述 Email 與密碼登入，系統驗證通過後會核發 `SYS_ADMIN` 權限之 `HttpOnly` Cookie 並**自動導向 `/admin`**。

### 方式二：透過資料庫升級帳號角色（適用於 `postgres` / `supabase` 模式）
- **PostgreSQL（`STORAGE_MODE=postgres`）**：先於 `/register` 建立帳號，再於資料庫執行：
  ```sql
  UPDATE auth_users SET role = 'SYS_ADMIN' WHERE email = 'admin@your-domain.com';
  ```
- **Supabase（`STORAGE_MODE=supabase`）**：透過 Supabase Admin API 或 SQL 將該使用者的 `raw_app_meta_data` 設為 `{"role": "SYS_ADMIN"}`（嚴禁設於使用者可修改的 `user_metadata`）。
- 完成後至 `/login` 登入，系統即會自動導向 `/admin`。

---

## 啟用 Google 一鍵登入（Google Cloud OAuth 2.0）

本專案內建原生 Google OAuth 2.0（Authorization Code + PKCE + State CSRF 防護），無須依賴 Supabase，直接相容 `STORAGE_MODE=postgres` 與 `memory` 模式：

1. 前往 [Google Cloud Console](https://console.cloud.google.com/) → **API 和服務 → 憑證**（首次使用請先完成「OAuth 同意畫面」設定，User Type 選擇「外部」並加入測試使用者或發佈為正式版）。
2. 點選 **+ 建立憑證 → OAuth 用戶端 ID**，應用程式類型選擇 **網頁應用程式（Web application）**。
3. 在 **已授權的重新導向 URI（Authorized redirect URIs）** 新增：
   - Railway 正式環境：`https://<你的Railway網域>/api/auth/google/callback`
   - 本地開發環境（選填）：`http://localhost:3000/api/auth/google/callback`
4. 建立後複製 **用戶端編號（Client ID）** 與 **用戶端密鑰（Client Secret）**，並於 Railway **Variables**（或本機 `.env.local`）新增：
   - `GOOGLE_CLIENT_ID`
   - `GOOGLE_CLIENT_SECRET`
   - 確認 `NEXT_PUBLIC_APP_URL` 已設為與上方一致之公開網域（例如 `https://<你的Railway網域>`，尾端不加斜線）。
5. 重新部署後，店家即可於 `/login` 或 `/register` 點擊「使用 Google 帳號一鍵登入」；首次登入會自動建立專屬工作室並導向 `/dashboard`（若 Google Email 與 `SYS_ADMIN_EMAIL` 相符則自動導向 `/admin`）。
