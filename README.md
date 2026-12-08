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

### 模式 A：Railway Demo 預覽模式（無需 Supabase，快速展示）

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

### 模式 B：Supabase 正式模式（資料持久化 + PostgreSQL RLS）

正式上線供真實美業店家使用時，請先將 `contracts/schema.sql` 套用至 Supabase PostgreSQL，並設定以下變數（**請勿設定** `ALLOW_IN_MEMORY_STORE_IN_PROD`）：

| 環境變數 | 必填 | 範例 / 說明 |
| :--- | :---: | :--- |
| `NEXT_PUBLIC_APP_URL` | 必填 | 正式 HTTPS 網域，例如 `https://bookmate.your-domain.com` |
| `STORAGE_MODE` | 必填 | `supabase` |
| `NEXT_PUBLIC_SUPABASE_URL` | 必填 | Supabase Project URL（`https://<project-ref>.supabase.co`） |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | 必填 | Supabase Anon Public Key |
| `SUPABASE_SERVICE_ROLE_KEY` | 必填 | Supabase Service Role Key（**僅限後端環境變數，嚴禁暴露前端**） |
| `CREDENTIAL_ENCRYPTION_KEY` | 必填 | 64 位 Hex 字串（32-byte AES-256-GCM 主金鑰，請妥善備份） |
| `CRON_SECRET` | 必填 | 64 位 Hex 字串（搭配 Railway Cron 每日觸發 `/api/cron/reminders`） |
| `LOG_PII_SALT` | 必填 | 64 位 Hex 字串（日誌 PII 單向雜湊鹽值） |
| `GEMINI_API_KEY` | 必填 | Google Gemini API Key（AI 客服主模型） |
| `OPENAI_API_KEY` | 選填 | OpenAI API Key（備援模型） |
