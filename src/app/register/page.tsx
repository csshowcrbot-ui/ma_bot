"use client";

import React, { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createClient } from "@supabase/supabase-js";
import {
  AlertCircle,
  CalendarCheck2,
  Check,
  Clock,
  Eye,
  EyeOff,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { VALIDATION_CONSTANTS } from "@contracts/api";
import { Button } from "@/components/ui/Button";
import { BookingStatusBadge } from "@/components/ui/StatusBadge";
import { ToastContainer, useToast } from "@/components/ui/Toast";
import {
  validateConfirmPassword,
  validateEmail,
  validatePassword,
  validateTenantName,
} from "@/components/ui/validation";

interface RegisterFieldErrors {
  readonly tenantName?: string | null;
  readonly email?: string | null;
  readonly password?: string | null;
  readonly confirmPassword?: string | null;
  readonly agreedTerms?: string | null;
}

function GoogleIcon() {
  return (
    <svg
      className="h-4 w-4 shrink-0"
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.3h6.45a5.52 5.52 0 0 1-2.4 3.62v3h3.88c2.27-2.09 3.56-5.17 3.56-8.65z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.96-1.07 7.95-2.91l-3.88-3c-1.08.72-2.45 1.15-4.07 1.15-3.13 0-5.78-2.11-6.73-4.96H1.26v3.1A12 12 0 0 0 12 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.27 14.28A7.2 7.2 0 0 1 4.9 12c0-.79.14-1.56.37-2.28v-3.1H1.26A12 12 0 0 0 0 12c0 1.94.46 3.77 1.26 5.38l4.01-3.1z"
      />
      <path
        fill="#EA4335"
        d="M12 4.76c1.76 0 3.35.61 4.59 1.8l3.44-3.44C17.95 1.19 15.23 0 12 0A12 12 0 0 0 1.26 6.62l4.01 3.1c.95-2.85 3.6-4.96 6.73-4.96z"
      />
    </svg>
  );
}

export default function MerchantRegisterPage() {
  const router = useRouter();
  const { toasts, showToast, dismissToast } = useToast();

  const [tenantName, setTenantName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [agreedTerms, setAgreedTerms] = useState(false);

  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  const [fieldErrors, setFieldErrors] = useState<RegisterFieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isGoogleLoading, setIsGoogleLoading] = useState(false);

  const isSubmittingRef = useRef(false);
  const tenantNameInputRef = useRef<HTMLInputElement>(null);
  const emailInputRef = useRef<HTMLInputElement>(null);
  const passwordInputRef = useRef<HTMLInputElement>(null);
  const confirmPasswordInputRef = useRef<HTMLInputElement>(null);
  const termsCheckboxRef = useRef<HTMLInputElement>(null);

  const isBusy = isSubmitting || isGoogleLoading;

  const handleTenantNameBlur = () => {
    const res = validateTenantName(tenantName);
    setTenantName(res.normalized);
    setFieldErrors((prev) => ({ ...prev, tenantName: res.error }));
  };

  const handleEmailBlur = () => {
    const res = validateEmail(email);
    setEmail(res.normalized);
    setFieldErrors((prev) => ({ ...prev, email: res.error }));
  };

  const handlePasswordBlur = () => {
    const res = validatePassword(password);
    setFieldErrors((prev) => ({ ...prev, password: res.error }));
    if (confirmPassword) {
      const confirmRes = validateConfirmPassword(password, confirmPassword);
      setFieldErrors((prev) => ({ ...prev, confirmPassword: confirmRes.error }));
    }
  };

  const handleConfirmPasswordBlur = () => {
    const res = validateConfirmPassword(password, confirmPassword);
    setFieldErrors((prev) => ({ ...prev, confirmPassword: res.error }));
  };

  const handleGoogleRegister = async () => {
    if (isBusy) return;
    setIsGoogleLoading(true);
    setFormError(null);

    try {
      const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
      const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

      if (!supabaseUrl || !supabaseAnonKey) {
        showToast(
          "目前為本地預覽環境，尚未設定 Google OAuth，請使用 Email 註冊或先設定環境變數",
          "info",
        );
        return;
      }

      const supabase = createClient(supabaseUrl, supabaseAnonKey);
      const redirectTo =
        typeof window !== "undefined"
          ? `${window.location.origin}/dashboard`
          : undefined;
      const { error } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: { redirectTo },
      });

      if (error) {
        showToast("無法啟動 Google 註冊，請稍後再試", "error");
      }
    } catch {
      showToast("連線異常，請檢查網路後再試一次", "error");
    } finally {
      setIsGoogleLoading(false);
    }
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (isSubmittingRef.current || isBusy) return;

    const tenantCheck = validateTenantName(tenantName);
    const emailCheck = validateEmail(email);
    const passwordCheck = validatePassword(password);
    const confirmCheck = validateConfirmPassword(password, confirmPassword);
    const termsError = agreedTerms ? null : "請先勾選同意服務條款與隱私權政策";

    setTenantName(tenantCheck.normalized);
    setEmail(emailCheck.normalized);
    setFormError(null);

    setFieldErrors({
      tenantName: tenantCheck.error,
      email: emailCheck.error,
      password: passwordCheck.error,
      confirmPassword: confirmCheck.error,
      agreedTerms: termsError,
    });

    if (!tenantCheck.valid) {
      tenantNameInputRef.current?.focus();
      tenantNameInputRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
      return;
    }
    if (!emailCheck.valid) {
      emailInputRef.current?.focus();
      emailInputRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
      return;
    }
    if (!passwordCheck.valid) {
      passwordInputRef.current?.focus();
      passwordInputRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
      return;
    }
    if (!confirmCheck.valid) {
      confirmPasswordInputRef.current?.focus();
      confirmPasswordInputRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
      return;
    }
    if (termsError) {
      termsCheckboxRef.current?.focus();
      termsCheckboxRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
      return;
    }

    isSubmittingRef.current = true;
    setIsSubmitting(true);

    try {
      const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
      const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

      if (supabaseUrl && supabaseAnonKey) {
        const supabase = createClient(supabaseUrl, supabaseAnonKey);
        const { error } = await supabase.auth.signUp({
          email: emailCheck.normalized,
          password,
          options: {
            data: {
              tenant_name: tenantCheck.normalized,
            },
          },
        });

        if (error) {
          const msgLower = error.message.toLowerCase();
          if (
            msgLower.includes("already registered") ||
            msgLower.includes("already exists")
          ) {
            setFormError("此 Email 已註冊，請改用登入");
          } else {
            setFormError("建立工作室帳號失敗，請確認資料後重試");
          }
          return;
        }

        showToast("工作室帳號建立成功！即將前往設定後台", "success");
        router.push("/dashboard");
        return;
      }

      const response = await fetch("/api/auth/register", {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          tenantName: tenantCheck.normalized,
          email: emailCheck.normalized,
          password,
        }),
      });

      if (response.ok) {
        showToast("工作室帳號建立成功！即將前往設定後台", "success");
        router.push("/dashboard");
        router.refresh();
        return;
      }

      if (response.status === 409) {
        setFormError("此 Email 已註冊，請改用登入");
        return;
      }

      if (response.status >= 500) {
        showToast("連線異常，請檢查網路後再試一次", "error");
        return;
      }

      setFormError("建立工作室帳號失敗，請確認資料後重試");
    } catch {
      showToast("連線異常，請檢查網路後再試一次", "error");
    } finally {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  return (
    <div className="min-h-dvh bg-[var(--color-bg-canvas)] text-[var(--color-text-primary)]">
      <ToastContainer toasts={toasts} onDismiss={dismissToast} />

      <div className="mx-auto grid min-h-dvh max-w-[1200px] items-center gap-8 px-4 py-8 sm:px-6 lg:grid-cols-2 lg:gap-12 lg:px-10">
        {/* Desktop Left Column: Brand Value Proposition & Anti-No-Show Showcase */}
        <aside className="hidden lg:flex lg:flex-col lg:justify-center">
          <div className="inline-flex w-fit items-center gap-2 rounded-full bg-[var(--color-primary-soft)] px-3.5 py-1.5 text-xs font-semibold text-[var(--color-primary)]">
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            <span>5 分鐘開通 24H 自動預約</span>
          </div>

          <h1 className="mt-5 text-3xl font-bold leading-tight text-[var(--color-text-primary)]">
            告別深夜手動回訊息與放鳥，
            <br />
            把時間留給最珍貴的客人
          </h1>
          <p className="mt-4 max-w-md text-sm leading-[24px] text-[var(--color-text-secondary)]">
            不論是美甲、美睫、霧眉、按摩或寵物美容，只要綁定您的 LINE 官方帳號，AI
            立刻化身溫柔細心的專屬秘書。
          </p>

          <ul className="mt-6 space-y-3 text-sm text-[var(--color-text-primary)]">
            <li className="flex items-center gap-2.5">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#DCFCE7] text-[#15803D]">
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
              </span>
              <span>AI 24 小時查詢真實空檔並發送 LINE 預約卡片</span>
            </li>
            <li className="flex items-center gap-2.5">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#DCFCE7] text-[#15803D]">
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
              </span>
              <span>預約前 24 小時自動提醒，客人一鍵確認準時赴約</span>
            </li>
            <li className="flex items-center gap-2.5">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#DCFCE7] text-[#15803D]">
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
              </span>
              <span>單手手機好操作，隨時切換人工接管 24 小時靜默</span>
            </li>
          </ul>

          <div className="card-boutique mt-8 max-w-md p-5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <CalendarCheck2
                  className="h-4 w-4 text-[var(--color-primary)]"
                  aria-hidden="true"
                />
                <span className="text-sm font-semibold">
                  基礎方案月費只要 NT$499
                </span>
              </div>
              <BookingStatusBadge status="CONFIRMED" />
            </div>
            <div className="mt-3 flex items-center gap-4 text-xs text-[var(--color-text-secondary)] tabular-nums">
              <span className="inline-flex items-center gap-1">
                <Clock className="h-3.5 w-3.5 text-[var(--color-primary)]" aria-hidden="true" />
                <span>每月 1,500 則 AI 自動回覆</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <ShieldCheck className="h-3.5 w-3.5 text-[#15803D]" aria-hidden="true" />
                <span>無綁約隨時調整</span>
              </span>
            </div>
          </div>
        </aside>

        {/* Right Column (Mobile Centered Single Column): Register Form Card */}
        <main className="mx-auto w-full max-w-md">
          <div className="card-boutique p-6 sm:p-8">
            <div className="text-center">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--color-primary-soft)] text-[var(--color-primary)]">
                <Sparkles className="h-6 w-6" aria-hidden="true" />
              </div>
              <h2 className="mt-3 text-[22px] font-bold leading-[30px] text-[var(--color-text-primary)]">
                建立您的美業工作室
              </h2>
              <p className="mt-1 text-sm text-[var(--color-text-secondary)]">
                5 分鐘打造您的 24 小時 LINE 預約秘書
              </p>
            </div>

            {/* Google One-Click Register */}
            <div className="mt-6">
              <Button
                type="button"
                variant="outline"
                size="lg"
                fullWidth
                disabled={isBusy}
                isLoading={isGoogleLoading}
                loadingText="前往 Google 註冊..."
                onClick={() => void handleGoogleRegister()}
                leftIcon={<GoogleIcon />}
              >
                使用 Google 帳號一鍵註冊
              </Button>
            </div>

            {/* Divider */}
            <div className="my-5 flex items-center gap-3">
              <div className="h-px flex-1 bg-[var(--color-border-default)]" />
              <span className="text-xs font-medium text-[var(--color-text-muted)]">
                或使用 Email
              </span>
              <div className="h-px flex-1 bg-[var(--color-border-default)]" />
            </div>

            {/* Form-level Error Banner */}
            {formError ? (
              <div
                role="alert"
                className="mb-4 flex items-start gap-2 rounded-[12px] border border-[#DC2626]/30 bg-[#FEF2F2] px-3.5 py-3 text-sm text-[#DC2626]"
              >
                <AlertCircle
                  className="mt-0.5 h-4 w-4 shrink-0"
                  aria-hidden="true"
                />
                <span>{formError}</span>
              </div>
            ) : null}

            <form
              onSubmit={(e) => void handleSubmit(e)}
              noValidate
              className="space-y-4"
            >
              {/* Studio Name (2-40 chars) */}
              <div>
                <label
                  htmlFor="register-tenant-name"
                  className="block text-sm font-medium text-[var(--color-text-primary)]"
                >
                  工作室名稱 <span className="text-[#DC2626]">*</span>
                </label>
                <input
                  ref={tenantNameInputRef}
                  id="register-tenant-name"
                  name="tenantName"
                  type="text"
                  maxLength={VALIDATION_CONSTANTS.TENANT_NAME_MAX_LENGTH}
                  value={tenantName}
                  onChange={(e) => {
                    setTenantName(e.target.value);
                    if (fieldErrors.tenantName) {
                      setFieldErrors((prev) => ({ ...prev, tenantName: null }));
                    }
                  }}
                  onBlur={handleTenantNameBlur}
                  disabled={isBusy}
                  placeholder="例：朵朵美甲工作室"
                  aria-invalid={Boolean(fieldErrors.tenantName)}
                  aria-describedby={
                    fieldErrors.tenantName ? "register-tenant-error" : undefined
                  }
                  className={[
                    "mt-1.5 min-h-[44px] w-full rounded-[12px] border bg-[var(--color-bg-surface)] px-3.5 py-2.5 text-sm text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)] transition-colors",
                    "focus:border-[var(--color-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/20 disabled:bg-[var(--color-bg-subtle)]",
                    fieldErrors.tenantName
                      ? "border-[#DC2626]"
                      : "border-[var(--color-border-default)]",
                  ].join(" ")}
                />
                {fieldErrors.tenantName ? (
                  <p
                    id="register-tenant-error"
                    className="mt-1 text-xs font-medium text-[#DC2626]"
                  >
                    {fieldErrors.tenantName}
                  </p>
                ) : null}
              </div>

              {/* Email */}
              <div>
                <label
                  htmlFor="register-email"
                  className="block text-sm font-medium text-[var(--color-text-primary)]"
                >
                  Email <span className="text-[#DC2626]">*</span>
                </label>
                <input
                  ref={emailInputRef}
                  id="register-email"
                  name="email"
                  type="email"
                  inputMode="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (fieldErrors.email) {
                      setFieldErrors((prev) => ({ ...prev, email: null }));
                    }
                    if (formError) setFormError(null);
                  }}
                  onBlur={handleEmailBlur}
                  disabled={isBusy}
                  placeholder="studio@example.com"
                  aria-invalid={Boolean(fieldErrors.email)}
                  aria-describedby={
                    fieldErrors.email ? "register-email-error" : undefined
                  }
                  className={[
                    "mt-1.5 min-h-[44px] w-full rounded-[12px] border bg-[var(--color-bg-surface)] px-3.5 py-2.5 text-sm text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)] transition-colors",
                    "focus:border-[var(--color-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/20 disabled:bg-[var(--color-bg-subtle)]",
                    fieldErrors.email
                      ? "border-[#DC2626]"
                      : "border-[var(--color-border-default)]",
                  ].join(" ")}
                />
                {fieldErrors.email ? (
                  <p
                    id="register-email-error"
                    className="mt-1 text-xs font-medium text-[#DC2626]"
                  >
                    {fieldErrors.email}
                  </p>
                ) : null}
              </div>

              {/* Password (10-64 chars, letter + digit per ADR-004) */}
              <div>
                <label
                  htmlFor="register-password"
                  className="block text-sm font-medium text-[var(--color-text-primary)]"
                >
                  密碼 <span className="text-[#DC2626]">*</span>
                </label>
                <div className="relative mt-1.5">
                  <input
                    ref={passwordInputRef}
                    id="register-password"
                    name="password"
                    type={showPassword ? "text" : "password"}
                    autoComplete="off"
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (fieldErrors.password) {
                        setFieldErrors((prev) => ({ ...prev, password: null }));
                      }
                    }}
                    onBlur={handlePasswordBlur}
                    disabled={isBusy}
                    placeholder="10–64 碼，需包含英文與數字"
                    aria-invalid={Boolean(fieldErrors.password)}
                    aria-describedby={
                      fieldErrors.password
                        ? "register-password-error"
                        : "register-password-hint"
                    }
                    className={[
                      "min-h-[44px] w-full rounded-[12px] border bg-[var(--color-bg-surface)] py-2.5 pr-12 pl-3.5 text-sm text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)] transition-colors",
                      "focus:border-[var(--color-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/20 disabled:bg-[var(--color-bg-subtle)]",
                      fieldErrors.password
                        ? "border-[#DC2626]"
                        : "border-[var(--color-border-default)]",
                    ].join(" ")}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? "隱藏密碼" : "顯示密碼"}
                    disabled={isBusy}
                    className="absolute top-0 right-0 inline-flex h-[44px] w-[44px] items-center justify-center rounded-r-[12px] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]"
                  >
                    {showPassword ? (
                      <EyeOff className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <Eye className="h-4 w-4" aria-hidden="true" />
                    )}
                  </button>
                </div>
                {fieldErrors.password ? (
                  <p
                    id="register-password-error"
                    className="mt-1 text-xs font-medium text-[#DC2626]"
                  >
                    {fieldErrors.password}
                  </p>
                ) : (
                  <p
                    id="register-password-hint"
                    className="mt-1 text-xs text-[var(--color-text-muted)]"
                  >
                    至少 {VALIDATION_CONSTANTS.PASSWORD_MIN_LENGTH} 碼且包含英文字母與數字，不可含空白
                  </p>
                )}
              </div>

              {/* Confirm Password */}
              <div>
                <label
                  htmlFor="register-confirm-password"
                  className="block text-sm font-medium text-[var(--color-text-primary)]"
                >
                  確認密碼 <span className="text-[#DC2626]">*</span>
                </label>
                <div className="relative mt-1.5">
                  <input
                    ref={confirmPasswordInputRef}
                    id="register-confirm-password"
                    name="confirmPassword"
                    type={showConfirmPassword ? "text" : "password"}
                    autoComplete="off"
                    value={confirmPassword}
                    onChange={(e) => {
                      setConfirmPassword(e.target.value);
                      if (fieldErrors.confirmPassword) {
                        setFieldErrors((prev) => ({
                          ...prev,
                          confirmPassword: null,
                        }));
                      }
                    }}
                    onBlur={handleConfirmPasswordBlur}
                    disabled={isBusy}
                    placeholder="請再次輸入相同密碼"
                    aria-invalid={Boolean(fieldErrors.confirmPassword)}
                    aria-describedby={
                      fieldErrors.confirmPassword
                        ? "register-confirm-error"
                        : undefined
                    }
                    className={[
                      "min-h-[44px] w-full rounded-[12px] border bg-[var(--color-bg-surface)] py-2.5 pr-12 pl-3.5 text-sm text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)] transition-colors",
                      "focus:border-[var(--color-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/20 disabled:bg-[var(--color-bg-subtle)]",
                      fieldErrors.confirmPassword
                        ? "border-[#DC2626]"
                        : "border-[var(--color-border-default)]",
                    ].join(" ")}
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirmPassword((prev) => !prev)}
                    aria-label={showConfirmPassword ? "隱藏確認密碼" : "顯示確認密碼"}
                    disabled={isBusy}
                    className="absolute top-0 right-0 inline-flex h-[44px] w-[44px] items-center justify-center rounded-r-[12px] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]"
                  >
                    {showConfirmPassword ? (
                      <EyeOff className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <Eye className="h-4 w-4" aria-hidden="true" />
                    )}
                  </button>
                </div>
                {fieldErrors.confirmPassword ? (
                  <p
                    id="register-confirm-error"
                    className="mt-1 text-xs font-medium text-[#DC2626]"
                  >
                    {fieldErrors.confirmPassword}
                  </p>
                ) : null}
              </div>

              {/* Terms Checkbox */}
              <div>
                <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 text-xs leading-[18px] text-[var(--color-text-secondary)]">
                  <input
                    ref={termsCheckboxRef}
                    type="checkbox"
                    checked={agreedTerms}
                    onChange={(e) => {
                      setAgreedTerms(e.target.checked);
                      if (fieldErrors.agreedTerms) {
                        setFieldErrors((prev) => ({
                          ...prev,
                          agreedTerms: null,
                        }));
                      }
                    }}
                    disabled={isBusy}
                    aria-invalid={Boolean(fieldErrors.agreedTerms)}
                    className="h-4 w-4 shrink-0 rounded border-[var(--color-border-default)] accent-[var(--color-primary)]"
                  />
                  <span>
                    我已閱讀並同意美約助手 AI 的服務條款與隱私權保護政策
                  </span>
                </label>
                {fieldErrors.agreedTerms ? (
                  <p className="mt-0.5 text-xs font-medium text-[#DC2626]">
                    {fieldErrors.agreedTerms}
                  </p>
                ) : null}
              </div>

              <div className="pt-1">
                <Button
                  type="submit"
                  variant="primary"
                  size="lg"
                  fullWidth
                  isLoading={isSubmitting}
                  loadingText="建立工作室中..."
                  disabled={isGoogleLoading}
                >
                  免費建立工作室帳號
                </Button>
              </div>
            </form>

            <p className="mt-6 text-center text-sm text-[var(--color-text-secondary)]">
              已經有帳號了嗎？{" "}
              <Link
                href="/login"
                className="font-semibold text-[var(--color-primary)] hover:underline"
              >
                前往登入
              </Link>
            </p>
          </div>
        </main>
      </div>
    </div>
  );
}
