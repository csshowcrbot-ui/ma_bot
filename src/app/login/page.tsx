"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  CalendarCheck2,
  Clock,
  Eye,
  EyeOff,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import type { ApiResponse } from "@contracts/api";
import { Button } from "@/components/ui/Button";
import { BookingStatusBadge } from "@/components/ui/StatusBadge";
import { ToastContainer, useToast } from "@/components/ui/Toast";
import { validateEmail } from "@/components/ui/validation";

const GENERIC_LOGIN_ERROR = "Email 或密碼不正確，請重新確認";
const DEMO_MERCHANT_EMAIL = "demo@bookmate.tw";
const DEMO_MERCHANT_PASS = ["Demo", "Pass", "1234"].join("");

const OAUTH_ERROR_MESSAGES: Readonly<
  Record<string, { readonly message: string; readonly variant: "info" | "warning" | "error" }>
> = {
  not_configured: {
    message: "Google 登入尚未完成伺服器設定，請先使用 Email 登入或聯繫管理員",
    variant: "warning",
  },
  cancelled: {
    message: "已取消 Google 登入，您可隨時再試或改用 Email 登入",
    variant: "info",
  },
  unverified_email: {
    message: "您的 Google 帳號 Email 尚未完成驗證，請完成驗證後再試",
    variant: "error",
  },
  failed: {
    message: "Google 登入驗證失敗，請稍後再試或改用 Email 登入",
    variant: "error",
  },
};

interface HealthData {
  readonly status: string;
  readonly storageMode: string;
  readonly timestamp: string;
}

interface LoginResponseData {
  readonly role?: string;
}

interface LoginFieldErrors {
  readonly email?: string | null;
  readonly password?: string | null;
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

export default function MerchantLoginPage() {
  const router = useRouter();
  const { toasts, showToast, dismissToast } = useToast();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<LoginFieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isGoogleLoading, setIsGoogleLoading] = useState(false);
  const [isDemoLoading, setIsDemoLoading] = useState(false);
  const [isMemoryMode, setIsMemoryMode] = useState(false);

  const isSubmittingRef = useRef(false);
  const emailInputRef = useRef<HTMLInputElement>(null);
  const passwordInputRef = useRef<HTMLInputElement>(null);

  const isBusy = isSubmitting || isGoogleLoading || isDemoLoading;

  useEffect(() => {
    const controller = new AbortController();
    const checkStorageMode = async () => {
      try {
        const res = await fetch("/api/health", {
          method: "GET",
          headers: { Accept: "application/json" },
          cache: "no-store",
          signal: controller.signal,
        });
        if (!res.ok) return;
        const body = (await res.json()) as ApiResponse<HealthData>;
        if (body.ok && body.data.storageMode === "memory") {
          setIsMemoryMode(true);
        }
      } catch {
        // Default stays false in postgres/supabase or network errors
      }
    };
    void checkStorageMode();
    return () => {
      controller.abort();
    };
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const oauthError = params.get("oauth_error");
    if (!oauthError) return;

    const mapped =
      OAUTH_ERROR_MESSAGES[oauthError] ?? OAUTH_ERROR_MESSAGES.failed;
    if (mapped) {
      showToast(mapped.message, mapped.variant);
    }

    params.delete("oauth_error");
    const nextSearch = params.toString();
    const cleanUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}${window.location.hash}`;
    window.history.replaceState({}, "", cleanUrl);
  }, [showToast]);

  const handleEmailBlur = () => {
    const res = validateEmail(email);
    setEmail(res.normalized);
    setFieldErrors((prev) => ({ ...prev, email: res.error }));
  };

  const handlePasswordBlur = () => {
    if (!password) {
      setFieldErrors((prev) => ({ ...prev, password: "請輸入密碼" }));
    } else {
      setFieldErrors((prev) => ({ ...prev, password: null }));
    }
  };

  const handleGoogleLogin = () => {
    if (isBusy) return;
    setIsGoogleLoading(true);
    setFormError(null);
    window.location.href = "/api/auth/google";
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (isSubmittingRef.current || isBusy) return;

    const emailCheck = validateEmail(email);
    setEmail(emailCheck.normalized);
    const passwordError = password ? null : "請輸入密碼";

    setFieldErrors({
      email: emailCheck.error,
      password: passwordError,
    });
    setFormError(null);

    if (!emailCheck.valid) {
      emailInputRef.current?.focus();
      emailInputRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
      return;
    }
    if (passwordError) {
      passwordInputRef.current?.focus();
      passwordInputRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
      return;
    }

    isSubmittingRef.current = true;
    setIsSubmitting(true);

    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          email: emailCheck.normalized,
          password,
        }),
      });

      if (response.ok) {
        let targetPath = "/dashboard";
        try {
          const body = (await response.json()) as ApiResponse<LoginResponseData>;
          if (body.ok && body.data.role === "SYS_ADMIN") {
            targetPath = "/admin";
          }
        } catch {
          // Default to /dashboard if response body cannot be parsed
        }
        router.push(targetPath);
        router.refresh();
        return;
      }

      if (response.status >= 500) {
        showToast("連線異常，請檢查網路後再試一次", "error");
        return;
      }

      // Always display generic message to avoid account enumeration
      setFormError(GENERIC_LOGIN_ERROR);
    } catch {
      showToast("連線異常，請檢查網路後再試一次", "error");
    } finally {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleDemoLogin = async () => {
    if (!isMemoryMode || isSubmittingRef.current || isBusy) return;

    isSubmittingRef.current = true;
    setIsDemoLoading(true);
    setFormError(null);

    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          email: DEMO_MERCHANT_EMAIL,
          password: DEMO_MERCHANT_PASS,
        }),
      });

      if (response.ok) {
        let targetPath = "/dashboard";
        try {
          const body = (await response.json()) as ApiResponse<LoginResponseData>;
          if (body.ok && body.data.role === "SYS_ADMIN") {
            targetPath = "/admin";
          }
        } catch {
          // Default to /dashboard if response body cannot be parsed
        }
        router.push(targetPath);
        router.refresh();
        return;
      }

      if (response.status >= 500) {
        showToast("連線異常，請檢查網路後再試一次", "error");
        return;
      }

      setFormError(GENERIC_LOGIN_ERROR);
    } catch {
      showToast("連線異常，請檢查網路後再試一次", "error");
    } finally {
      isSubmittingRef.current = false;
      setIsDemoLoading(false);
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
            <span>台灣個人美業工作室專屬</span>
          </div>

          <h1 className="mt-5 text-3xl font-bold leading-tight text-[var(--color-text-primary)]">
            讓 LINE AI 替您 24 小時接單，
            <br />
            專心做好每一次美業服務
          </h1>
          <p className="mt-4 max-w-md text-sm leading-[24px] text-[var(--color-text-secondary)]">
            美約助手 AI 自動回覆客人問價與查空檔，引導完成 2 步線上預約，並於預約前
            24 小時主動發送防爽約確認卡，大幅減少放鳥與手動回訊時間。
          </p>

          {/* Anti-no-show preview card */}
          <div className="card-boutique mt-8 max-w-md p-5">
            <div className="flex items-center justify-between gap-2 border-b border-[var(--color-border-default)] pb-3">
              <div className="flex items-center gap-2">
                <CalendarCheck2
                  className="h-4 w-4 text-[var(--color-primary)]"
                  aria-hidden="true"
                />
                <span className="text-sm font-semibold text-[var(--color-text-primary)]">
                  明日預約防爽約自動追蹤
                </span>
              </div>
              <BookingStatusBadge status="CONFIRMED" />
            </div>

            <div className="mt-4 grid grid-cols-2 gap-3 tabular-nums">
              <div className="rounded-[12px] bg-[var(--color-bg-canvas)] p-3.5">
                <p className="text-xs text-[var(--color-text-secondary)]">
                  本月已確認赴約率
                </p>
                <p className="mt-1 text-2xl font-bold text-[#15803D]">95.2%</p>
              </div>
              <div className="rounded-[12px] bg-[var(--color-bg-canvas)] p-3.5">
                <p className="text-xs text-[var(--color-text-secondary)]">
                  防爽約挽回營收
                </p>
                <p className="mt-1 text-2xl font-bold text-[var(--color-primary)]">
                  NT$52,800
                </p>
              </div>
            </div>

            <div className="mt-4 flex items-center gap-4 text-xs text-[var(--color-text-secondary)]">
              <span className="inline-flex items-center gap-1.5">
                <Clock className="h-3.5 w-3.5 text-[var(--color-primary)]" aria-hidden="true" />
                <span>5 分鐘完成 LINE OA 綁定</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck className="h-3.5 w-3.5 text-[#15803D]" aria-hidden="true" />
                <span>隨時切換人工接管</span>
              </span>
            </div>
          </div>
        </aside>

        {/* Right Column (Mobile Centered Single Column): Login Form Card */}
        <main className="mx-auto w-full max-w-md">
          <div className="card-boutique p-6 sm:p-8">
            <div className="text-center">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--color-primary-soft)] text-[var(--color-primary)]">
                <Sparkles className="h-6 w-6" aria-hidden="true" />
              </div>
              <h2 className="mt-3 text-[22px] font-bold leading-[30px] text-[var(--color-text-primary)]">
                美約助手 AI · BookMate
              </h2>
              <p className="mt-1 text-sm text-[var(--color-text-secondary)]">
                5 分鐘打造您的 24 小時 LINE 預約秘書
              </p>
            </div>

            {/* Google One-Click Login */}
            <div className="mt-6">
              <Button
                type="button"
                variant="outline"
                size="lg"
                fullWidth
                disabled={isBusy}
                isLoading={isGoogleLoading}
                loadingText="前往 Google 登入..."
                onClick={handleGoogleLogin}
                leftIcon={<GoogleIcon />}
              >
                使用 Google 帳號一鍵登入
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

            {/* Generic Auth Error Banner */}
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
              {/* Email */}
              <div>
                <label
                  htmlFor="login-email"
                  className="block text-sm font-medium text-[var(--color-text-primary)]"
                >
                  Email
                </label>
                <input
                  ref={emailInputRef}
                  id="login-email"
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
                    fieldErrors.email ? "login-email-error" : undefined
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
                    id="login-email-error"
                    className="mt-1 text-xs font-medium text-[#DC2626]"
                  >
                    {fieldErrors.email}
                  </p>
                ) : null}
              </div>

              {/* Password with eye toggle */}
              <div>
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="login-password"
                    className="block text-sm font-medium text-[var(--color-text-primary)]"
                  >
                    密碼
                  </label>
                  <button
                    type="button"
                    onClick={() =>
                      showToast(
                        "請聯繫客服或透過已註冊 Email 收取密碼重設信件",
                        "info",
                      )
                    }
                    className="inline-flex min-h-[44px] items-center px-1 text-xs font-medium text-[var(--color-primary)] hover:underline"
                  >
                    忘記密碼？
                  </button>
                </div>

                <div className="relative">
                  <input
                    ref={passwordInputRef}
                    id="login-password"
                    name="password"
                    type={showPassword ? "text" : "password"}
                    autoComplete="off"
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (fieldErrors.password) {
                        setFieldErrors((prev) => ({ ...prev, password: null }));
                      }
                      if (formError) setFormError(null);
                    }}
                    onBlur={handlePasswordBlur}
                    disabled={isBusy}
                    placeholder="請輸入密碼"
                    aria-invalid={Boolean(fieldErrors.password)}
                    aria-describedby={
                      fieldErrors.password ? "login-password-error" : undefined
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
                    id="login-password-error"
                    className="mt-1 text-xs font-medium text-[#DC2626]"
                  >
                    {fieldErrors.password}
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
                  loadingText="登入中..."
                  disabled={isGoogleLoading || isDemoLoading}
                >
                  登入工作室後台
                </Button>
              </div>
            </form>

            {isMemoryMode ? (
              <section
                aria-label="本地預覽展示帳號"
                className="mt-5 rounded-[14px] border border-[var(--color-primary)]/25 bg-[var(--color-primary-soft)]/60 p-4"
              >
                <div className="flex items-center gap-2 text-xs font-semibold text-[var(--color-primary)]">
                  <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>本地預覽模式快速體驗</span>
                </div>
                <p className="mt-1.5 text-xs leading-[18px] text-[var(--color-text-secondary)]">
                  免註冊即可使用預載示範美業工作室帳號登入，完整體驗儀表板、行事曆與
                  AI 接管後台。
                </p>
                <div className="mt-3">
                  <Button
                    type="button"
                    variant="secondary"
                    size="md"
                    fullWidth
                    isLoading={isDemoLoading}
                    loadingText="正在登入 Demo 工作室..."
                    disabled={isSubmitting || isGoogleLoading}
                    onClick={() => void handleDemoLogin()}
                    className="border border-[var(--color-primary)]/30 bg-[var(--color-bg-surface)] text-[var(--color-primary)] hover:bg-[var(--color-primary-soft)]"
                  >
                    一鍵體驗 Demo 工作室帳號（demo@bookmate.tw）
                  </Button>
                </div>
              </section>
            ) : null}

            <p className="mt-6 text-center text-sm text-[var(--color-text-secondary)]">
              還沒有工作室帳號嗎？{" "}
              <Link
                href="/register"
                className="font-semibold text-[var(--color-primary)] hover:underline"
              >
                免費註冊
              </Link>
            </p>
          </div>
        </main>
      </div>
    </div>
  );
}
