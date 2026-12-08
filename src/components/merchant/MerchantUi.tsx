"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import Link from "next/link";
import { AlertCircle, CheckCircle2, Info, Loader2, LogIn, RefreshCw, X } from "lucide-react";
import {
  BOOKING_STATUS_UI_META,
  type BookingStatus,
} from "@contracts/api";

// ============================================================================
// Toast System (SDD_UI.md §1.5: 3.5s auto-dismiss, error has manual close)
// ============================================================================

export type ToastVariant = "success" | "error" | "info";

interface ToastItem {
  readonly id: string;
  readonly message: string;
  readonly variant: ToastVariant;
  readonly traceId?: string | null;
}

interface ToastContextValue {
  readonly showToast: (
    message: string,
    variant?: ToastVariant,
    traceId?: string | null
  ) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { readonly children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ReadonlyArray<ToastItem>>([]);
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const dismiss = useCallback((id: string) => {
    const timer = timersRef.current.get(id);
    if (timer) {
      clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const showToast = useCallback(
    (message: string, variant: ToastVariant = "success", traceId?: string | null) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-2), { id, message, variant, traceId }]);
      const durationMs = variant === "error" ? 6000 : 3500;
      const timer = setTimeout(() => {
        dismiss(id);
      }, durationMs);
      timersRef.current.set(id, timer);
    },
    [dismiss]
  );

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      timers.forEach((t) => clearTimeout(t));
      timers.clear();
    };
  }, []);

  return (
    <ToastContext.Provider value={{ showToast }}>
      {children}
      <div
        aria-live="polite"
        className="pointer-events-none fixed inset-x-4 top-4 z-50 flex flex-col items-center gap-2 md:inset-x-auto md:right-6 md:top-6 md:w-96 md:items-end"
      >
        {toasts.map((toast) => {
          const isError = toast.variant === "error";
          const isInfo = toast.variant === "info";
          return (
            <div
              key={toast.id}
              role={isError ? "alert" : "status"}
              className="pointer-events-auto flex w-full items-start gap-3 rounded-xl border px-4 py-3 text-sm shadow-lg transition-all"
              style={{
                backgroundColor: isError
                  ? "#FEF2F2"
                  : isInfo
                    ? "#E0F2FE"
                    : "#FFFFFF",
                borderColor: isError
                  ? "#FCA5A5"
                  : isInfo
                    ? "#7DD3FC"
                    : "#E6DDD5",
                color: isError
                  ? "#DC2626"
                  : isInfo
                    ? "#0369A1"
                    : "#2E2421",
              }}
            >
              <span className="mt-0.5 shrink-0">
                {isError ? (
                  <AlertCircle className="h-4 w-4 text-[#DC2626]" />
                ) : isInfo ? (
                  <Info className="h-4 w-4 text-[#0369A1]" />
                ) : (
                  <CheckCircle2 className="h-4 w-4 text-[#15803D]" />
                )}
              </span>
              <div className="min-w-0 flex-1">
                <p className="font-medium leading-snug">{toast.message}</p>
                {toast.traceId ? (
                  <p className="mt-1 text-xs opacity-75 tabular-nums">
                    追蹤代碼：{toast.traceId}
                  </p>
                ) : null}
              </div>
              <button
                type="button"
                onClick={() => dismiss(toast.id)}
                aria-label="關閉提示"
                className="-mr-1 -mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg hover:bg-black/5"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error("useToast must be used within ToastProvider");
  }
  return ctx;
}

// ============================================================================
// Booking Status Badge (ADR-001 & SDD_UI.md §1.2)
// ============================================================================

export function BookingStatusBadge({
  status,
  className = "",
}: {
  readonly status: BookingStatus;
  readonly className?: string;
}) {
  const meta = BOOKING_STATUS_UI_META[status];
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium whitespace-nowrap ${className}`}
      style={{
        backgroundColor: meta.bgColor,
        color: meta.fgColor,
      }}
    >
      {meta.label}
    </span>
  );
}

// ============================================================================
// Spinner
// ============================================================================

export function Spinner({ className = "h-4 w-4" }: { readonly className?: string }) {
  return <Loader2 className={`animate-spin ${className}`} aria-hidden="true" />;
}

// ============================================================================
// Accessible Switch Toggle (>= 44x44px touch area)
// ============================================================================

export function MerchantSwitch({
  checked,
  onChange,
  disabled = false,
  loading = false,
  label,
}: {
  readonly checked: boolean;
  readonly onChange: (next: boolean) => void;
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled || loading}
      onClick={() => onChange(!checked)}
      className="relative inline-flex min-h-[44px] min-w-[52px] shrink-0 items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#B86B5A] disabled:cursor-not-allowed disabled:opacity-60"
    >
      <span
        className={`relative inline-flex h-7 w-12 items-center rounded-full transition-colors duration-200 ${
          checked ? "bg-[#B86B5A]" : "bg-[#D6CBC2]"
        }`}
      >
        <span
          className={`flex h-5 w-5 items-center justify-center rounded-full bg-white shadow-sm transition-transform duration-200 ${
            checked ? "translate-x-6" : "translate-x-1"
          }`}
        >
          {loading ? <Spinner className="h-3 w-3 text-[#B86B5A]" /> : null}
        </span>
      </span>
    </button>
  );
}

// ============================================================================
// Responsive Bottom Sheet (Mobile) / Centered Modal (Desktop)
// ============================================================================

export function MerchantModal({
  open,
  onClose,
  title,
  subtitle,
  children,
  footer,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly title: string;
  readonly subtitle?: string;
  readonly children: React.ReactNode;
  readonly footer?: React.ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = prevOverflow;
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 backdrop-blur-[1px] md:items-center md:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="flex max-h-[90dvh] w-full flex-col rounded-t-2xl bg-[var(--color-bg-surface)] shadow-xl md:max-w-[480px] md:rounded-2xl">
        {/* Mobile drag handle */}
        <div className="flex justify-center pt-2.5 md:hidden">
          <span className="h-1 w-10 rounded-full bg-[#E6DDD5]" />
        </div>

        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[var(--color-border-default)] px-5 py-3.5">
          <div className="min-w-0">
            <h2 className="text-[18px] font-semibold leading-[26px] text-[var(--color-text-primary)]">
              {title}
            </h2>
            {subtitle ? (
              <p className="mt-0.5 text-xs text-[var(--color-text-secondary)]">
                {subtitle}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="關閉視窗"
            className="-mr-2 -mt-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-subtle)]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>

        {/* Footer */}
        {footer ? (
          <div className="border-t border-[var(--color-border-default)] bg-[var(--color-bg-surface)] px-5 py-3.5">
            {footer}
          </div>
        ) : null}
      </div>
    </div>
  );
}

// ============================================================================
// Localized Error Retry Card (SDD_UI.md §5.3)
// ============================================================================

export function ErrorRetryCard({
  message,
  traceId,
  onRetry,
}: {
  readonly message: string;
  readonly traceId?: string | null;
  readonly onRetry: () => void;
}) {
  const needsLogin = message.includes("登入");

  return (
    <div
      role="alert"
      className="card-boutique flex flex-col items-center gap-3 border-[#FCA5A5] bg-[#FEF2F2] p-6 text-center"
    >
      <AlertCircle className="h-8 w-8 text-[#DC2626]" />
      <div className="space-y-1">
        <p className="text-sm font-semibold text-[#DC2626]">{message}</p>
        {traceId ? (
          <p className="text-xs text-[#991B1B] tabular-nums">
            追蹤代碼：{traceId}
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
        {needsLogin ? (
          <Link
            href="/login"
            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#B86B5A] px-5 text-sm font-semibold text-white transition-colors hover:bg-[#9E5747]"
          >
            <LogIn className="h-4 w-4" />
            前往登入（支援 Demo 帳號體驗）
          </Link>
        ) : null}
        <button
          type="button"
          onClick={onRetry}
          className={
            needsLogin
              ? "inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-[var(--color-border-default)] bg-white px-5 text-sm font-medium text-[var(--color-text-primary)] transition-colors hover:border-[#B86B5A] hover:text-[#B86B5A]"
              : "inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#B86B5A] px-5 text-sm font-medium text-white transition-colors hover:bg-[#9E5747]"
          }
        >
          <RefreshCw className="h-4 w-4" />
          重新整理
        </button>
      </div>
    </div>
  );
}
