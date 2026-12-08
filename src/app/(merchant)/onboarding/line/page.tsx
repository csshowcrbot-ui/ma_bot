"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Copy,
  Eye,
  EyeOff,
  HelpCircle,
  Lock,
  Radio,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import {
  API_ROUTES,
  VALIDATION_CONSTANTS,
  type LineConfigResponse,
  type TestLineConfigResponse,
  type UpsertLineConfigRequest,
  type UpsertLineConfigResponse,
} from "@contracts/api";
import {
  getFriendlyErrorMessage,
  merchantFetch,
} from "@/components/merchant/apiClient";
import {
  ErrorRetryCard,
  Spinner,
  useToast,
} from "@/components/merchant/MerchantUi";

type WizardStep = 1 | 2 | 3;

const STEP_LABELS: ReadonlyArray<{
  readonly step: WizardStep;
  readonly title: string;
}> = [
  { step: 1, title: "貼上 LINE 憑證" },
  { step: 2, title: "設定 Webhook" },
  { step: 3, title: "連線測試" },
];

export default function LineOnboardingPage() {
  const { showToast } = useToast();
  const [config, setConfig] = useState<LineConfigResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<{
    readonly message: string;
    readonly traceId: string | null;
  } | null>(null);

  const [step, setStep] = useState<WizardStep>(1);
  const [showGuide, setShowGuide] = useState(false);

  // Step 1 form state
  const [channelId, setChannelId] = useState("");
  const [channelSecret, setChannelSecret] = useState("");
  const [channelAccessToken, setChannelAccessToken] = useState("");
  const [liffId, setLiffId] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [showToken, setShowToken] = useState(false);
  const [step1Errors, setStep1Errors] = useState<Record<string, string>>({});
  const [savingStep1, setSavingStep1] = useState(false);

  // Step 2 state
  const [copiedWebhook, setCopiedWebhook] = useState(false);
  const [checks, setChecks] = useState<{
    readonly pastedUrl: boolean;
    readonly enabledWebhook: boolean;
    readonly disabledAutoReply: boolean;
  }>({
    pastedUrl: false,
    enabledWebhook: false,
    disabledAutoReply: false,
  });

  // Step 3 test state
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestLineConfigResponse | null>(
    null
  );
  const [testError, setTestError] = useState<{
    readonly message: string;
    readonly hint: string | null;
    readonly traceId: string | null;
  } | null>(null);

  const loadConfig = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await merchantFetch<LineConfigResponse>(
        API_ROUTES.MERCHANT_LINE_CONFIG
      );
      setConfig(res);
      setChannelId(res.channelId ?? "");
      setLiffId(res.liffId ?? "");
    } catch (err) {
      const friendly = getFriendlyErrorMessage(err);
      setLoadError({ message: friendly.message, traceId: friendly.traceId });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const validateStep1Field = (field: string): string | null => {
    if (field === "channelId") {
      if (!VALIDATION_CONSTANTS.LINE_CHANNEL_ID_REGEX.test(channelId.trim())) {
        return "Channel ID 應為純數字（5–20 碼），請確認無多餘空白";
      }
    }
    if (field === "channelSecret") {
      if (
        channelSecret.trim().length <
        VALIDATION_CONSTANTS.LINE_CREDENTIAL_MIN_LENGTH
      ) {
        return "請貼上完整的 Channel Secret（至少 20 字元）";
      }
    }
    if (field === "channelAccessToken") {
      if (
        channelAccessToken.trim().length <
        VALIDATION_CONSTANTS.LINE_CREDENTIAL_MIN_LENGTH
      ) {
        return "請貼上完整的 Channel Access Token（至少 20 字元）";
      }
    }
    return null;
  };

  const handleStep1Blur = (field: string) => {
    const msg = validateStep1Field(field);
    setStep1Errors((prev) => {
      const next = { ...prev };
      if (msg) next[field] = msg;
      else delete next[field];
      return next;
    });
  };

  const handleSaveStep1 = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingStep1) return;

    const errors: Record<string, string> = {};
    for (const f of ["channelId", "channelSecret", "channelAccessToken"]) {
      const msg = validateStep1Field(f);
      if (msg) errors[f] = msg;
    }
    setStep1Errors(errors);
    if (Object.keys(errors).length > 0) return;

    setSavingStep1(true);
    try {
      const payload: UpsertLineConfigRequest = {
        channelId: channelId.trim(),
        channelSecret: channelSecret.trim(),
        channelAccessToken: channelAccessToken.trim(),
        liffId: liffId.trim() || null,
      };
      const res = await merchantFetch<UpsertLineConfigResponse>(
        API_ROUTES.MERCHANT_LINE_CONFIG,
        {
          method: "PUT",
          body: JSON.stringify(payload),
        }
      );

      setConfig((prev) => ({
        configured: res.configured,
        channelId: payload.channelId,
        liffId: payload.liffId ?? null,
        botUserId: prev?.botUserId ?? null,
        botDisplayName: prev?.botDisplayName ?? null,
        webhookUrl: res.webhookUrl,
        webhookVerifiedAt: prev?.webhookVerifiedAt ?? null,
        secretConfigured: true,
        tokenMasked: res.tokenMasked,
        isActive: true,
      }));
      // Clear plaintext secrets from memory after saving
      setChannelSecret("");
      setChannelAccessToken("");
      setShowSecret(false);
      setShowToken(false);
      showToast("LINE 憑證已加密儲存，請接續設定 Webhook", "success");
      setStep(2);
    } catch (err) {
      const friendly = getFriendlyErrorMessage(err);
      showToast(friendly.message, "error", friendly.traceId);
    } finally {
      setSavingStep1(false);
    }
  };

  const handleCopyWebhook = async () => {
    const url = config?.webhookUrl;
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedWebhook(true);
      showToast("已複製專屬 Webhook URL", "success");
      setTimeout(() => setCopiedWebhook(false), 2500);
    } catch {
      showToast("無法自動複製，請手動選取網址", "error");
    }
  };

  const handleRunTest = async () => {
    if (testing) return;
    setTesting(true);
    setTestError(null);
    setTestResult(null);
    try {
      const res = await merchantFetch<TestLineConfigResponse>(
        API_ROUTES.MERCHANT_LINE_CONFIG_TEST,
        {
          method: "POST",
          body: JSON.stringify({}),
        }
      );
      setTestResult(res);
      setConfig((prev) =>
        prev
          ? {
              ...prev,
              botUserId: res.botUserId,
              botDisplayName: res.botDisplayName,
              webhookUrl: res.webhookUrl,
              webhookVerifiedAt: res.webhookMatched
                ? new Date().toISOString()
                : prev.webhookVerifiedAt,
            }
          : prev
      );
      showToast("LINE OA 連線驗證成功！", "success");
    } catch (err) {
      const friendly = getFriendlyErrorMessage(err);
      const diagnosticHint =
        friendly.details?.diagnosticHint ??
        (friendly.code === "LINE_CONFIG_INVALID"
          ? "Channel Access Token 無效或已過期，請回到步驟 1 確認是否複製完整（不可含前後空白）。"
          : friendly.code === "UPSTREAM_SERVICE_ERROR"
            ? "LINE 伺服器暫時無回應，請 10 秒後再試一次。"
            : null);

      setTestError({
        message: friendly.message,
        hint: diagnosticHint,
        traceId: friendly.traceId,
      });
    } finally {
      setTesting(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-4" aria-busy="true">
        <div className="h-8 w-52 rounded-lg skeleton-warm" />
        <div className="h-14 w-full rounded-2xl skeleton-warm" />
        <div className="card-boutique h-72 skeleton-warm" />
      </div>
    );
  }

  if (loadError || !config) {
    return (
      <div className="space-y-4">
        <h1 className="text-[22px] font-bold leading-[30px]">
          5 分鐘 LINE OA 綁定精靈
        </h1>
        <ErrorRetryCard
          message={loadError?.message ?? "無法載入 LINE 綁定設定，請稍後再試。"}
          traceId={loadError?.traceId}
          onRetry={() => void loadConfig()}
        />
      </div>
    );
  }

  const allStep2Checked =
    checks.pastedUrl && checks.enabledWebhook && checks.disabledAutoReply;

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      {/* Back link + Title */}
      <div className="space-y-1">
        <Link
          href="/settings"
          className="inline-flex min-h-[44px] items-center gap-1 text-xs font-medium text-[var(--color-text-secondary)] hover:text-[var(--color-primary)]"
        >
          <ArrowLeft className="h-4 w-4" />
          返回設定
        </Link>
        <h1 className="text-[22px] font-bold leading-[30px] text-[var(--color-text-primary)]">
          5 分鐘 LINE OA 綁定精靈
        </h1>
        <p className="text-xs text-[var(--color-text-secondary)]">
          完成憑證與 Webhook 串接，立即啟用 24 小時 AI 預約與防爽約助手
        </p>
      </div>

      {/* Empty State Onboarding Banner (Unconfigured merchant) */}
      {!config.configured ? (
        <div className="card-boutique flex items-start gap-3 border-[var(--color-primary)]/35 bg-[var(--color-primary-soft)]/60 p-4">
          <Sparkles className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-primary)]" />
          <div>
            <p className="text-sm font-semibold text-[var(--color-text-primary)]">
              尚未綁定 LINE 官方帳號
            </p>
            <p className="mt-0.5 text-xs text-[var(--color-text-secondary)]">
              跟著下方 3 個極簡步驟操作，不需工程背景即可在 5 分鐘內完成串接。
            </p>
          </div>
        </div>
      ) : (
        <div className="card-boutique flex flex-wrap items-center justify-between gap-2 border-[#22C55E]/40 bg-[#DCFCE7]/50 px-4 py-3 text-xs">
          <div className="flex items-center gap-2 font-medium text-[#15803D]">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>
              已設定 LINE 憑證
              {config.botDisplayName ? `（${config.botDisplayName}）` : ""}
              {config.tokenMasked ? ` · Token ${config.tokenMasked}` : ""}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setStep(3)}
            className="min-h-[36px] rounded-lg bg-white px-3 font-semibold text-[#15803D] shadow-xs"
          >
            直接測試連線
          </button>
        </div>
      )}

      {/* 3-Step Wizard Progress Bar */}
      <ol
        aria-label="綁定步驟進度"
        className="grid grid-cols-3 gap-2"
      >
        {STEP_LABELS.map((item) => {
          const isCurrent = step === item.step;
          const isCompleted =
            step > item.step || (config.configured && item.step === 1 && step !== 1);
          const canJump = item.step === 1 || config.configured;
          return (
            <li key={item.step}>
              <button
                type="button"
                disabled={!canJump}
                onClick={() => canJump && setStep(item.step)}
                className={`flex min-h-[52px] w-full flex-col items-center justify-center gap-1 rounded-xl border px-2 py-2 text-center transition-colors disabled:cursor-not-allowed disabled:opacity-55 ${
                  isCurrent
                    ? "border-[var(--color-primary)] bg-[var(--color-primary-soft)] text-[var(--color-primary)]"
                    : isCompleted
                      ? "border-[#22C55E]/40 bg-[#DCFCE7]/40 text-[#15803D]"
                      : "border-[var(--color-border-default)] bg-white text-[var(--color-text-secondary)]"
                }`}
              >
                <span className="text-[11px] font-bold tabular-nums">
                  步驟 {item.step}
                </span>
                <span className="text-xs font-semibold leading-tight">
                  {item.title}
                </span>
              </button>
            </li>
          );
        })}
      </ol>

      {/* ==================================================================== */}
      {/* STEP 1: Paste LINE Credentials */}
      {/* ==================================================================== */}
      {step === 1 ? (
        <form
          onSubmit={(e) => void handleSaveStep1(e)}
          className="card-boutique space-y-4 p-5"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[18px] font-semibold text-[var(--color-text-primary)]">
              1. 貼上 LINE OA 憑證
            </h2>
            <button
              type="button"
              onClick={() => setShowGuide((v) => !v)}
              className="inline-flex min-h-[44px] items-center gap-1 rounded-xl px-2.5 text-xs font-semibold text-[var(--color-primary)] hover:bg-[var(--color-primary-soft)]"
            >
              <HelpCircle className="h-4 w-4" />
              哪裡找？
              {showGuide ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </button>
          </div>

          {showGuide ? (
            <div className="rounded-xl bg-[var(--color-bg-canvas)] p-3.5 text-xs leading-relaxed text-[var(--color-text-secondary)]">
              <p className="font-semibold text-[var(--color-text-primary)]">
                LINE Developers Console 取得位置：
              </p>
              <ol className="mt-1.5 list-decimal space-y-1 pl-4">
                <li>
                  登入 <strong>LINE Developers Console</strong> → 選擇您的
                  Messaging API Channel。
                </li>
                <li>
                  在 <strong>Basic settings</strong> 頁籤複製{" "}
                  <code>Channel ID</code> 與 <code>Channel secret</code>。
                </li>
                <li>
                  在 <strong>Messaging API</strong> 頁籤最下方點擊 Issue 產生並複製{" "}
                  <code>Channel access token (long-lived)</code>。
                </li>
              </ol>
            </div>
          ) : null}

          {/* Channel ID */}
          <div>
            <label
              htmlFor="line-channel-id"
              className="mb-1 block text-xs font-medium text-[var(--color-text-secondary)]"
            >
              Channel ID *
            </label>
            <input
              id="line-channel-id"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              value={channelId}
              onChange={(e) => setChannelId(e.target.value)}
              onBlur={() => handleStep1Blur("channelId")}
              placeholder="例：2006123456"
              className="min-h-[44px] w-full rounded-xl border border-[var(--color-border-default)] bg-white px-3 text-sm tabular-nums"
            />
            {step1Errors.channelId ? (
              <p className="mt-1 text-xs text-[#DC2626]">
                {step1Errors.channelId}
              </p>
            ) : null}
          </div>

          {/* Channel Secret */}
          <div>
            <div className="mb-1 flex items-center justify-between gap-2">
              <label
                htmlFor="line-channel-secret"
                className="text-xs font-medium text-[var(--color-text-secondary)]"
              >
                Channel Secret *
              </label>
              {config.secretConfigured ? (
                <span className="text-[11px] font-medium text-[#15803D]">
                  已設定 · 如需更新請重新貼上
                </span>
              ) : null}
            </div>
            <div className="relative flex items-center">
              <input
                id="line-channel-secret"
                type={showSecret ? "text" : "password"}
                autoComplete="off"
                spellCheck={false}
                value={channelSecret}
                onChange={(e) => setChannelSecret(e.target.value)}
                onBlur={() => handleStep1Blur("channelSecret")}
                placeholder={
                  config.secretConfigured
                    ? "已安全加密儲存（貼上新值即可覆蓋）"
                    : "貼上 32 碼 Channel Secret"
                }
                className="min-h-[44px] w-full rounded-xl border border-[var(--color-border-default)] bg-white pl-3 pr-12 text-sm"
              />
              <button
                type="button"
                onClick={() => setShowSecret((v) => !v)}
                aria-label={showSecret ? "隱藏 Channel Secret" : "顯示 Channel Secret"}
                className="absolute right-0 flex h-11 w-11 items-center justify-center rounded-xl text-[var(--color-text-secondary)] hover:text-[var(--color-primary)]"
              >
                {showSecret ? (
                  <EyeOff className="h-4 w-4" />
                ) : (
                  <Eye className="h-4 w-4" />
                )}
              </button>
            </div>
            {step1Errors.channelSecret ? (
              <p className="mt-1 text-xs text-[#DC2626]">
                {step1Errors.channelSecret}
              </p>
            ) : null}
          </div>

          {/* Channel Access Token */}
          <div>
            <div className="mb-1 flex items-center justify-between gap-2">
              <label
                htmlFor="line-channel-token"
                className="text-xs font-medium text-[var(--color-text-secondary)]"
              >
                Channel Access Token (Long-lived) *
              </label>
              {config.tokenMasked ? (
                <span className="text-[11px] font-medium text-[#15803D] tabular-nums">
                  已設定（{config.tokenMasked}）
                </span>
              ) : null}
            </div>
            <div className="relative flex items-center">
              <input
                id="line-channel-token"
                type={showToken ? "text" : "password"}
                autoComplete="off"
                spellCheck={false}
                value={channelAccessToken}
                onChange={(e) => setChannelAccessToken(e.target.value)}
                onBlur={() => handleStep1Blur("channelAccessToken")}
                placeholder={
                  config.tokenMasked
                    ? `目前已設定 ${config.tokenMasked}（貼上新值即可覆蓋）`
                    : "貼上長效 Channel Access Token"
                }
                className="min-h-[44px] w-full rounded-xl border border-[var(--color-border-default)] bg-white pl-3 pr-12 text-sm"
              />
              <button
                type="button"
                onClick={() => setShowToken((v) => !v)}
                aria-label={
                  showToken
                    ? "隱藏 Channel Access Token"
                    : "顯示 Channel Access Token"
                }
                className="absolute right-0 flex h-11 w-11 items-center justify-center rounded-xl text-[var(--color-text-secondary)] hover:text-[var(--color-primary)]"
              >
                {showToken ? (
                  <EyeOff className="h-4 w-4" />
                ) : (
                  <Eye className="h-4 w-4" />
                )}
              </button>
            </div>
            {step1Errors.channelAccessToken ? (
              <p className="mt-1 text-xs text-[#DC2626]">
                {step1Errors.channelAccessToken}
              </p>
            ) : null}
          </div>

          {/* Optional LIFF ID */}
          <div>
            <label
              htmlFor="line-liff-id"
              className="mb-1 block text-xs font-medium text-[var(--color-text-secondary)]"
            >
              LIFF ID（選填）
            </label>
            <input
              id="line-liff-id"
              type="text"
              autoComplete="off"
              value={liffId}
              onChange={(e) => setLiffId(e.target.value)}
              placeholder="例：2006123456-AbCdEfGh"
              className="min-h-[44px] w-full rounded-xl border border-[var(--color-border-default)] bg-white px-3 text-sm"
            />
          </div>

          {/* Security Pledge */}
          <div className="flex items-center gap-2 rounded-xl bg-[var(--color-bg-canvas)] px-3.5 py-2.5 text-xs text-[var(--color-text-secondary)]">
            <Lock className="h-4 w-4 shrink-0 text-[var(--color-primary)]" />
            <span>您的憑證將以 AES-256-GCM 加密方式安全儲存，絕不外洩。</span>
          </div>

          <div className="flex flex-col gap-2 sm:flex-row">
            <button
              type="submit"
              disabled={savingStep1}
              className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-xl bg-[#B86B5A] text-sm font-semibold text-white hover:bg-[#9E5747] disabled:opacity-60"
            >
              {savingStep1 ? <Spinner /> : null}
              {savingStep1 ? "加密儲存中..." : "儲存並前往下一步"}
            </button>
            {config.configured ? (
              <button
                type="button"
                onClick={() => setStep(2)}
                className="inline-flex min-h-[48px] items-center justify-center rounded-xl border border-[var(--color-border-default)] bg-white px-4 text-sm font-medium text-[var(--color-text-secondary)] hover:border-[var(--color-primary)]"
              >
                維持現有憑證，下一步
              </button>
            ) : null}
          </div>
        </form>
      ) : null}

      {/* ==================================================================== */}
      {/* STEP 2: Configure Webhook URL */}
      {/* ==================================================================== */}
      {step === 2 ? (
        <section className="card-boutique space-y-5 p-5">
          <div>
            <h2 className="text-[18px] font-semibold text-[var(--color-text-primary)]">
              2. 設定專屬 Webhook URL
            </h2>
            <p className="mt-1 text-xs text-[var(--color-text-secondary)]">
              請複製下方專屬網址，並貼到 LINE Developers Console 的 Messaging API 頁籤。
            </p>
          </div>

          <div>
            <label
              htmlFor="webhook-url-readonly"
              className="mb-1.5 block text-xs font-medium text-[var(--color-text-secondary)]"
            >
              您的專屬 Webhook URL（唯讀）
            </label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                id="webhook-url-readonly"
                type="text"
                readOnly
                value={config.webhookUrl}
                className="min-h-[44px] flex-1 rounded-xl border border-[var(--color-border-default)] bg-[var(--color-bg-subtle)] px-3 text-xs font-medium text-[var(--color-text-primary)] select-all sm:text-sm"
              />
              <button
                type="button"
                onClick={() => void handleCopyWebhook()}
                className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-xl bg-[#B86B5A] px-4 text-sm font-semibold text-white hover:bg-[#9E5747]"
              >
                {copiedWebhook ? (
                  <>
                    <Check className="h-4 w-4" />
                    已複製 ✓
                  </>
                ) : (
                  <>
                    <Copy className="h-4 w-4" />
                    一鍵複製
                  </>
                )}
              </button>
            </div>
          </div>

          {/* 3 Confirmation Checkboxes */}
          <div className="space-y-2">
            <p className="text-xs font-semibold text-[var(--color-text-primary)]">
              設定完成檢核清單：
            </p>
            <label className="flex min-h-[48px] cursor-pointer items-start gap-3 rounded-xl border border-[var(--color-border-default)] bg-[var(--color-bg-canvas)] p-3 text-sm">
              <input
                type="checkbox"
                checked={checks.pastedUrl}
                onChange={(e) =>
                  setChecks((prev) => ({ ...prev, pastedUrl: e.target.checked }))
                }
                className="mt-0.5 h-4 w-4 shrink-0 accent-[#B86B5A]"
              />
              <span>
                已將上方網址貼到 LINE Developers 的{" "}
                <strong>Webhook URL</strong> 並點擊 Update。
              </span>
            </label>

            <label className="flex min-h-[48px] cursor-pointer items-start gap-3 rounded-xl border border-[var(--color-border-default)] bg-[var(--color-bg-canvas)] p-3 text-sm">
              <input
                type="checkbox"
                checked={checks.enabledWebhook}
                onChange={(e) =>
                  setChecks((prev) => ({
                    ...prev,
                    enabledWebhook: e.target.checked,
                  }))
                }
                className="mt-0.5 h-4 w-4 shrink-0 accent-[#B86B5A]"
              />
              <span>
                已開啟 <strong>Use webhook</strong> 開關。
              </span>
            </label>

            <label className="flex min-h-[48px] cursor-pointer items-start gap-3 rounded-xl border border-[var(--color-border-default)] bg-[var(--color-bg-canvas)] p-3 text-sm">
              <input
                type="checkbox"
                checked={checks.disabledAutoReply}
                onChange={(e) =>
                  setChecks((prev) => ({
                    ...prev,
                    disabledAutoReply: e.target.checked,
                  }))
                }
                className="mt-0.5 h-4 w-4 shrink-0 accent-[#B86B5A]"
              />
              <span>
                已至 LINE Official Account Manager 關閉「自動回應訊息」（避免與 AI 重複回覆）。
              </span>
            </label>
          </div>

          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setStep(1)}
              className="min-h-[48px] rounded-xl border border-[var(--color-border-default)] bg-white px-4 text-sm font-medium text-[var(--color-text-secondary)]"
            >
              上一步
            </button>
            <button
              type="button"
              onClick={() => setStep(3)}
              className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#B86B5A] text-sm font-semibold text-white hover:bg-[#9E5747]"
            >
              {allStep2Checked ? "已完成檢核，前往連線測試" : "前往連線測試"}
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </section>
      ) : null}

      {/* ==================================================================== */}
      {/* STEP 3: Connection Test & Diagnostics */}
      {/* ==================================================================== */}
      {step === 3 ? (
        <section className="card-boutique space-y-5 p-5">
          <div>
            <h2 className="text-[18px] font-semibold text-[var(--color-text-primary)]">
              3. 一鍵連線測試
            </h2>
            <p className="mt-1 text-xs text-[var(--color-text-secondary)]">
              系統將即時連線至 LINE 官方伺服器，驗證您的憑證與 Webhook 接收狀態。
            </p>
          </div>

          <button
            type="button"
            disabled={testing}
            onClick={() => void handleRunTest()}
            className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-[#B86B5A] text-sm font-semibold text-white hover:bg-[#9E5747] disabled:opacity-60"
          >
            {testing ? <Spinner /> : <Radio className="h-4 w-4" />}
            {testing ? "正在連線至 LINE 伺服器驗證憑證..." : "立即測試連線"}
          </button>

          {/* Diagnostic Result Cards */}
          {testResult ? (
            <div className="space-y-3">
              {/* Indicator 1: LINE API Credentials */}
              <div className="flex items-start gap-3 rounded-xl border border-[#22C55E]/40 bg-[#DCFCE7]/50 p-4">
                <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-[#15803D]" />
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-[#15803D]">
                    LINE API 憑證驗證通過
                  </p>
                  <p className="mt-0.5 text-xs text-[#166534]">
                    已成功連線至官方帳號：
                    <strong>{testResult.botDisplayName}</strong>
                  </p>
                </div>
              </div>

              {/* Indicator 2: Webhook Status */}
              <div
                className={`flex items-start gap-3 rounded-xl border p-4 ${
                  testResult.webhookMatched
                    ? "border-[#22C55E]/40 bg-[#DCFCE7]/50"
                    : "border-[#F59E0B]/40 bg-[#FEF3C7]/60"
                }`}
              >
                {testResult.webhookMatched ? (
                  <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-[#15803D]" />
                ) : (
                  <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-[#B45309]" />
                )}
                <div className="min-w-0">
                  <p
                    className={`text-sm font-semibold ${
                      testResult.webhookMatched
                        ? "text-[#15803D]"
                        : "text-[#B45309]"
                    }`}
                  >
                    Webhook 接收狀態：
                    {testResult.webhookMatched
                      ? "網址完全一致，已就緒"
                      : "尚未偵測到對應的 Webhook URL"}
                  </p>
                  <p className="mt-0.5 text-xs text-[var(--color-text-secondary)]">
                    {testResult.webhookMatched
                      ? "您現在可以傳送任意訊息給官方帳號測試 AI 回覆！"
                      : "請返回步驟 2 確認已將專屬 Webhook URL 貼入 LINE Developers 並開啟 Use webhook。"}
                  </p>
                </div>
              </div>

              <Link
                href="/settings"
                className="inline-flex min-h-[48px] w-full items-center justify-center gap-1.5 rounded-xl bg-[#15803D] text-sm font-semibold text-white hover:opacity-95"
              >
                完成綁定，前往設定服務項目
                <ChevronRight className="h-4 w-4" />
              </Link>
            </div>
          ) : null}

          {/* Test Error Card */}
          {testError ? (
            <div
              role="alert"
              className="space-y-2 rounded-xl border border-[#FCA5A5] bg-[#FEF2F2] p-4"
            >
              <div className="flex items-start gap-2.5">
                <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-[#DC2626]" />
                <div className="min-w-0 space-y-1">
                  <p className="text-sm font-semibold text-[#DC2626]">
                    連線測試未通過
                  </p>
                  <p className="text-xs text-[#991B1B]">{testError.message}</p>
                  {testError.hint ? (
                    <p className="text-xs font-medium text-[#7F1D1D]">
                      修復建議：{testError.hint}
                    </p>
                  ) : null}
                  {testError.traceId ? (
                    <p className="text-[11px] text-[#991B1B]/80 tabular-nums">
                      追蹤代碼：{testError.traceId}
                    </p>
                  ) : null}
                </div>
              </div>
              <div className="pt-1">
                <button
                  type="button"
                  onClick={() => setStep(1)}
                  className="inline-flex min-h-[44px] items-center rounded-xl bg-white px-4 text-xs font-semibold text-[#DC2626] shadow-xs"
                >
                  返回步驟 1 檢查憑證
                </button>
              </div>
            </div>
          ) : null}

          <div className="flex justify-start">
            <button
              type="button"
              onClick={() => setStep(2)}
              className="min-h-[44px] rounded-xl border border-[var(--color-border-default)] bg-white px-4 text-sm font-medium text-[var(--color-text-secondary)]"
            >
              返回步驟 2
            </button>
          </div>
        </section>
      ) : null}
    </div>
  );
}
