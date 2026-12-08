"use client";

import React, { useEffect, useState } from "react";
import {
  API_ROUTES,
  VALIDATION_CONSTANTS,
  type TenantDetailDto,
  type UpdateMerchantTenantRequest,
} from "@contracts/api";
import { getFriendlyErrorMessage, merchantFetch } from "./apiClient";
import { MerchantSwitch, Spinner, useToast } from "./MerchantUi";

const REMINDER_HOUR_OPTIONS: ReadonlyArray<{
  readonly hours: number;
  readonly label: string;
}> = [
  { hours: 12, label: "預約前 12 小時" },
  { hours: 24, label: "預約前 24 小時（預設推薦）" },
  { hours: 36, label: "預約前 36 小時" },
  { hours: 48, label: "預約前 48 小時" },
];

const ON_SITE_DEFAULT_NOTICE = "本工作室採現場付款（現金或現場轉帳）。";

export function SettingsReminderTab({
  tenant,
  onTenantUpdated,
}: {
  readonly tenant: TenantDetailDto;
  readonly onTenantUpdated: (next: TenantDetailDto) => void;
}) {
  const { showToast } = useToast();

  const [reminderEnabled, setReminderEnabled] = useState(tenant.reminderEnabled);
  const [reminderHoursBefore, setReminderHoursBefore] = useState(
    tenant.reminderHoursBefore
  );
  const initialHasDeposit =
    Boolean(tenant.paymentNotice) &&
    tenant.paymentNotice !== ON_SITE_DEFAULT_NOTICE;
  const [paymentMode, setPaymentMode] = useState<"onsite" | "deposit">(
    initialHasDeposit ? "deposit" : "onsite"
  );
  const [depositText, setDepositText] = useState(
    initialHasDeposit ? (tenant.paymentNotice ?? "") : ""
  );
  const [faqKnowledge, setFaqKnowledge] = useState(tenant.faqKnowledge ?? "");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setReminderEnabled(tenant.reminderEnabled);
    setReminderHoursBefore(tenant.reminderHoursBefore);
    const hasDeposit =
      Boolean(tenant.paymentNotice) &&
      tenant.paymentNotice !== ON_SITE_DEFAULT_NOTICE;
    setPaymentMode(hasDeposit ? "deposit" : "onsite");
    setDepositText(hasDeposit ? (tenant.paymentNotice ?? "") : "");
    setFaqKnowledge(tenant.faqKnowledge ?? "");
  }, [tenant]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;

    if (
      faqKnowledge.trim().length > VALIDATION_CONSTANTS.FAQ_KNOWLEDGE_MAX_LENGTH
    ) {
      showToast("FAQ 知識庫請勿超過 3,000 字", "error");
      return;
    }

    setSaving(true);
    try {
      const paymentNotice =
        paymentMode === "onsite"
          ? ON_SITE_DEFAULT_NOTICE
          : depositText.trim() || null;

      const payload: UpdateMerchantTenantRequest = {
        reminderEnabled,
        reminderHoursBefore,
        paymentNotice,
        faqKnowledge: faqKnowledge.trim() || null,
      };
      const updated = await merchantFetch<TenantDetailDto>(
        API_ROUTES.MERCHANT_TENANT,
        {
          method: "PATCH",
          body: JSON.stringify(payload),
        }
      );
      onTenantUpdated(updated);
      showToast("已更新防爽約、付款須知與 FAQ 設定", "success");
    } catch (err) {
      const friendly = getFriendlyErrorMessage(err);
      showToast(friendly.message, "error", friendly.traceId);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(e) => void handleSave(e)} className="space-y-5">
      {/* Anti-No-Show Reminder */}
      <section className="card-boutique space-y-4 p-4 sm:p-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-[16px] font-semibold text-[var(--color-text-primary)]">
              防爽約自動提醒
            </h2>
            <p className="mt-0.5 text-xs text-[var(--color-text-secondary)]">
              於預約前自動發送 LINE 赴約確認卡片，讓客人一鍵點選「準時赴約」或「申請改期」
            </p>
          </div>
          <MerchantSwitch
            checked={reminderEnabled}
            label="啟用預約前一天防爽約自動提醒"
            onChange={setReminderEnabled}
          />
        </div>

        {reminderEnabled ? (
          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--color-text-secondary)]">
              提醒發送時間點
            </label>
            <select
              value={reminderHoursBefore}
              onChange={(e) => setReminderHoursBefore(Number(e.target.value))}
              className="min-h-[44px] w-full rounded-xl border border-[var(--color-border-default)] bg-white px-3 text-sm sm:max-w-xs"
            >
              {REMINDER_HOUR_OPTIONS.map((opt) => (
                <option key={opt.hours} value={opt.hours}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        ) : null}
      </section>

      {/* Payment Notice */}
      <section className="card-boutique space-y-3 p-4 sm:p-5">
        <div>
          <h2 className="text-[16px] font-semibold text-[var(--color-text-primary)]">
            付款方式標註
          </h2>
          <p className="mt-0.5 text-xs text-[var(--color-text-secondary)]">
            將自動顯示於客人 LIFF 預約頁 Step 2 與防爽約提醒卡片中
          </p>
        </div>

        <div className="grid gap-2.5 sm:grid-cols-2">
          <label
            className={`flex min-h-[52px] cursor-pointer items-center gap-3 rounded-xl border px-3.5 text-sm font-medium transition-colors ${
              paymentMode === "onsite"
                ? "border-[var(--color-primary)] bg-[var(--color-primary-soft)]/60 text-[var(--color-primary)]"
                : "border-[var(--color-border-default)] bg-white text-[var(--color-text-primary)]"
            }`}
          >
            <input
              type="radio"
              name="paymentMode"
              checked={paymentMode === "onsite"}
              onChange={() => setPaymentMode("onsite")}
              className="h-4 w-4 accent-[#B86B5A]"
            />
            僅現場付款
          </label>

          <label
            className={`flex min-h-[52px] cursor-pointer items-center gap-3 rounded-xl border px-3.5 text-sm font-medium transition-colors ${
              paymentMode === "deposit"
                ? "border-[var(--color-primary)] bg-[var(--color-primary-soft)]/60 text-[var(--color-primary)]"
                : "border-[var(--color-border-default)] bg-white text-[var(--color-text-primary)]"
            }`}
          >
            <input
              type="radio"
              name="paymentMode"
              checked={paymentMode === "deposit"}
              onChange={() => setPaymentMode("deposit")}
              className="h-4 w-4 accent-[#B86B5A]"
            />
            需預付訂金（顯示匯款資訊）
          </label>
        </div>

        {paymentMode === "deposit" ? (
          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--color-text-secondary)]">
              匯款資訊與訂金須知
            </label>
            <textarea
              rows={3}
              maxLength={500}
              value={depositText}
              onChange={(e) => setDepositText(e.target.value)}
              placeholder="例：新客預約需預付訂金 NT$500，請於 24 小時內匯款至 (822) 0000-1234-5678 並回傳後五碼。"
              className="w-full rounded-xl border border-[var(--color-border-default)] bg-white p-3 text-sm"
            />
          </div>
        ) : null}
      </section>

      {/* FAQ Knowledge Base */}
      <section className="card-boutique space-y-3 p-4 sm:p-5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-[16px] font-semibold text-[var(--color-text-primary)]">
              AI 常見問題（FAQ）知識庫
            </h2>
            <p className="mt-0.5 text-xs text-[var(--color-text-secondary)]">
              貼上工作室地址、停車資訊、遲到保留規則或保養須知，AI 將自動引用回覆客人
            </p>
          </div>
          <span className="shrink-0 text-xs text-[var(--color-text-muted)] tabular-nums">
            {faqKnowledge.length}/{VALIDATION_CONSTANTS.FAQ_KNOWLEDGE_MAX_LENGTH}
          </span>
        </div>

        <textarea
          rows={5}
          maxLength={VALIDATION_CONSTANTS.FAQ_KNOWLEDGE_MAX_LENGTH}
          value={faqKnowledge}
          onChange={(e) => setFaqKnowledge(e.target.value)}
          placeholder="例：&#10;Q：工作室地址在哪裡？&#10;A：台北市大安區忠孝東路四段 XX 巷（近捷運忠孝復興站步行 3 分鐘）。&#10;Q：遲到怎麼辦？&#10;A：預約保留 15 分鐘，超過時間將視同取消。"
          className="w-full rounded-xl border border-[var(--color-border-default)] bg-white p-3 text-sm leading-relaxed"
        />
      </section>

      <button
        type="submit"
        disabled={saving}
        className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-[#B86B5A] text-sm font-semibold text-white hover:bg-[#9E5747] disabled:opacity-60 sm:w-auto sm:px-8"
      >
        {saving ? <Spinner /> : null}
        {saving ? "儲存設定中..." : "儲存防爽約與 FAQ 設定"}
      </button>
    </form>
  );
}
