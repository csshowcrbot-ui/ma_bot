# AGENTS.md — Swarm 全域治理與協作規範

本文件為本專案所有 AI Agent 的最高執行準則。任何角色在執行任務前，必須優先遵守本文件定義的目錄邊界、交接協定與安全紅線；若本文件與個別任務指令衝突，以本文件為準。

---

## 1. 專案規格文件地圖（Single Source of Truth）

所有代理人必須依據下列治理文件運作，禁止憑空推測業務邏輯或系統介面：
- **`PRD.md`**：產品需求書與業務邊界定義（由 `PM` 透過需求訪談產出，作為三份 SDD 起草的基準）。
- **`docs/SDD_UI.md`**：UI/UX 畫面佈局、元件規範、互動狀態（Normal / Empty / Loading / Error）與操作流程（由 `Frontend Coder` 與 `QA` 嚴格遵循）。
- **`docs/SDD_SYSTEM.md`**：系統架構、模組邊界、資料庫 Schema 與 API 規格（由 `Backend Coder` 與 `Architect` 嚴格遵循）。
- **`docs/SDD_SECURITY.md`**：專案專屬資安規格、個資保護（PII）、認證授權與合規需求（由 `Architect`、`Backend Coder`、`QA` 與 `Reviewer` 共同遵循）。
- **`ADR.md`**：關鍵技術決策與規格補漏歷程紀錄（由 `Architect` 維護）。
- **`contracts/`**：已凍結的 API 介面型別定義（OpenAPI / TypeScript Interfaces / C# DTOs）與資料庫 DDL（由 `Architect` 維護，前後端開發的唯一契約基準）。
- **`.agents/state/tasks.json`**：全域任務狀態機、依賴關係與重試計數器（由 `PM` 統一讀寫）。

---

## 2. 目錄結構與角色讀寫權限矩陣

為實現「上下文隔離（Context Isolation）」與「職責單一化」，嚴格限制各角色的文件與程式碼存取權限：

| 目錄 / 檔案路徑 | 用途說明 | PM | Architect | Coder | QA | Reviewer |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| `AGENTS.md` | 全域治理規範（本檔） | 唯讀 | 唯讀 | 唯讀 | 唯讀 | 唯讀 |
| `docs/SDD_*.md` | 產品與系統設計規格 | 唯讀 | 唯讀 | 唯讀 | 唯讀 | 唯讀 |
| `ADR.md` / `contracts/` | 架構決策與凍結契約檔 | 唯讀 | **讀寫** | 唯讀 | 唯讀 | 唯讀 |
| `src/` | 專案核心業務程式碼 | 禁止 | 禁止 | **授權範圍讀寫** | 唯讀 | 唯讀 |
| `tests/` | 單元、整合與 E2E 測試腳本 | 禁止 | 禁止 | 禁止 | **讀寫** | 唯讀 |
| `.agents/state/` | 任務狀態機（`tasks.json`） | **讀寫** | 唯讀 | 唯讀 | 唯讀 | 唯讀 |
| `.agents/reports/` | 測試結果與審查報告交接區 | 唯讀 | 唯讀 | 唯讀 | **寫入 QA 報告** | **寫入審查報告** |

> **權限紅線：** 任何角色若嘗試寫入未授權目錄，該次操作視為無效，必須立即回滾（Revert）。

---

## 3. 狀態流轉與交接協定（Handoff Protocol）

### 3.1 任務生命週期狀態機
所有任務在 `.agents/state/tasks.json` 中必須依循以下單向主流程轉移：
`SPEC_DRAFTING` → `AWAITING_SPEC_APPROVAL` → `DRAFT` → `DESIGNING` → `READY_FOR_DEV` → `IMPLEMENTING` → `VERIFYING` → `REVIEWING` → `DONE`
註：`SPEC_DRAFTING` 與 `AWAITING_SPEC_APPROVAL` 適用於由 AI 根據原始需求起草 SDD 文件的場景（若人類負責人已直接提供既有的 `docs/SDD_*.md` 文件則可跳過此二狀態）。

### 3.2 交接封包規則（Artifact-Based Handoff）
0. **人類規格簽核閘門（Human Spec Gate）**：若由 Swarm 自動起草 `docs/SDD_UI.md`、`docs/SDD_SYSTEM.md` 與 `docs/SDD_SECURITY.md`，任務必須停留在 `AWAITING_SPEC_APPROVAL` 狀態，待人類開發者明確核准後，方可進入 `DESIGNING` 階段。
1. **最小上下文原則**：跨角色交接時，禁止傳遞冗長對話歷史，僅傳遞「任務 ID」、「變更檔案路徑清單」與「對應報告路徑」。
2. **契約優先（Contract-First）**：`contracts/` 未凍結前，`PM` 不得將任務狀態轉為 `READY_FOR_DEV`。
3. **Maker-Checker 獨立驗證**：
   - `Coder` 完成實作後，僅能列出修改檔案與函式摘要，**不得自行宣稱「測試通過」**。
   - `QA` 必須實際執行測試指令並將真實 Terminal / Browser 輸出寫入 `.agents/reports/qa_[pass|fail]_[TASK_ID].md`。
   - `Reviewer` 僅在確認存在 `qa_pass_[TASK_ID].md` 後，方能啟動逐檔 `git diff` 審查（對照 `AGENTS.md §5` 及 `docs/SDD_SECURITY.md` 規範），並產出 `.agents/reports/review_[TASK_ID].md`。

### 3.3 退回迴圈與熔斷機制（Circuit Breaker）
- **最大重試上限（Max Retry = 3）**：單一任務在 `QA` 退回或 `Reviewer` 退回的累計次數達到 **3 次**時，`PM` 必須立即將任務狀態標記為 `BLOCKED`，停止自動派發並產出摘要通知人類開發者介入。
- **架構問題升級（Contract Escalation）**：`Coder` 在實作或修復過程中若發現介面契約有缺陷，嚴禁私自修改 `contracts/` 或 `SDD_SYSTEM.md`，必須發起 `ESCALATE_TO_ARCHITECT` 請求，由 `PM` 將任務退回 `DESIGNING` 狀態。
- **平行開發隔離**：同時執行的多個 `Coder` 任務必須在獨立 Git 分支（`swarm/task-<id>`）作業，通過審查後方可由 `PM` 合併。

---

## 4. 程式碼品質與工程規範

1. **原子化變更**：單一任務修改檔案數建議控制在 3 個以內，禁止在修復 Bug 時順手重構無關模組（防止 Regression）。
2. **強型別與邊界防護**：所有公開函式、API 輸入輸出與資料庫操作必須具備明確型別定義（禁止無故使用 `any` 或隱式轉型），並對外部輸入進行空值（Null/Undefined）與邊界檢查。
3. **可觀測性與錯誤處理**：禁止使用空的 `try-catch` 吞掉例外；所有系統錯誤必須記錄結構化日誌（含錯誤代碼與追蹤 ID），但不得將內部 Stack Trace 直接暴露給前端使用者。
4. **Git Commit 規範**：採用 Conventional Commits 格式，並標註代理人角色與任務編號，例如：`feat(auth): implement JWT refresh token [Coder][TASK-012]`。

---

## 5. 資安與合規紅線（Zero-Tolerance Security Rules）

所有代理人（特別是 `Coder` 與 `Reviewer`）必須嚴格把關以下底線；此外，`docs/SDD_SECURITY.md` 所定義之專案專屬資安控制措施亦具同等強制力，違反任一項即判定審查失敗（`[CRITICAL-SEC]`）：

1. **禁止硬編碼機密（No Hardcoded Secrets）**：嚴禁將 API Key、資料庫連線字串、密碼、Token 或私鑰寫入程式碼或提交至版本控制；一律透過環境變數（`.env` / Secret Manager）讀取。
2. **防範注入攻擊（Injection Prevention）**：所有資料庫查詢必須使用參數化查詢（Parameterized Queries）或 ORM 綁定，嚴禁字串拼接 SQL；所有前端輸出必須進行適當轉義（Escaping）以防範 XSS。
3. **最小權限與存取控制（Access Control）**：所有涉及資料讀取或異動的 API 端點，必須明確驗證使用者身份（Authentication）與資源所有權（Authorization），防範越權存取（IDOR）。
4. **敏感個資保護（PII & Privacy Protection）**：姓名、身分證字號、電話、醫療紀錄、帳號密碼等敏感個資，**嚴禁明文寫入應用程式 Log、Console 輸出或錯誤訊息中**；傳輸與儲存敏感欄位時須依 `SDD_SYSTEM.md` 規範進行遮罩或加密。
5. **依賴套件安全**：新增第三方套件前，必須確認其維護狀態與授權合規性，禁止引入已知高風險漏洞（CVE）或來源不明的套件。
