"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";

export type ToastVariant = "success" | "info" | "warning" | "error";

export interface ToastItem {
  readonly id: string;
  readonly message: string;
  readonly variant: ToastVariant;
  readonly traceId?: string;
  readonly durationMs?: number;
}

const DEFAULT_TOAST_DURATION_MS = 3500;

const VARIANT_STYLES: Readonly<
  Record<
    ToastVariant,
    { readonly container: string; readonly iconColor: string }
  >
> = {
  success: {
    container: "border-[#22C55E]/40 bg-[#DCFCE7] text-[#15803D]",
    iconColor: "#15803D",
  },
  info: {
    container:
      "border-[var(--color-border-default)] bg-[var(--color-bg-surface)] text-[var(--color-text-primary)]",
    iconColor: "#B86B5A",
  },
  warning: {
    container: "border-[#F59E0B]/40 bg-[#FEF3C7] text-[#B45309]",
    iconColor: "#B45309",
  },
  error: {
    container: "border-[#DC2626]/35 bg-[#FEF2F2] text-[#DC2626]",
    iconColor: "#DC2626",
  },
};

export interface ToastProps {
  readonly toast: ToastItem;
  readonly onDismiss: (id: string) => void;
}

export function Toast({ toast, onDismiss }: ToastProps) {
  const style = VARIANT_STYLES[toast.variant];

  useEffect(() => {
    // Error toasts stay visible until manually dismissed per SDD_UI.md §1.5
    if (toast.variant === "error") {
      return undefined;
    }
    const timeout = window.setTimeout(() => {
      onDismiss(toast.id);
    }, toast.durationMs ?? DEFAULT_TOAST_DURATION_MS);

    return () => {
      window.clearTimeout(timeout);
    };
  }, [toast.id, toast.variant, toast.durationMs, onDismiss]);

  return (
    <div
      role={toast.variant === "error" ? "alert" : "status"}
      aria-live={toast.variant === "error" ? "assertive" : "polite"}
      className={[
        "pointer-events-auto flex w-full items-start gap-2.5 rounded-[12px] border px-3.5 py-3 shadow-[0_4px_16px_rgba(46,36,33,0.12)]",
        style.container,
      ].join(" ")}
    >
      <span className="mt-0.5 shrink-0" aria-hidden="true">
        {toast.variant === "success" ? (
          <CheckCircle2 className="h-4 w-4" style={{ color: style.iconColor }} />
        ) : toast.variant === "error" || toast.variant === "warning" ? (
          <AlertCircle className="h-4 w-4" style={{ color: style.iconColor }} />
        ) : (
          <Info className="h-4 w-4" style={{ color: style.iconColor }} />
        )}
      </span>

      <div className="min-w-0 flex-1 text-sm leading-[20px]">
        <p className="font-medium break-words">{toast.message}</p>
        {toast.traceId ? (
          <p className="mt-1 text-xs opacity-75 tabular-nums">
            追蹤代碼：{toast.traceId}
          </p>
        ) : null}
      </div>

      <button
        type="button"
        onClick={() => onDismiss(toast.id)}
        aria-label="關閉提示"
        className="-mr-1.5 -mt-1.5 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-[10px] opacity-75 transition-opacity hover:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-current"
      >
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}

export interface ToastContainerProps {
  readonly toasts: ReadonlyArray<ToastItem>;
  readonly onDismiss: (id: string) => void;
}

export function ToastContainer({ toasts, onDismiss }: ToastContainerProps) {
  if (toasts.length === 0) {
    return null;
  }

  return (
    <div
      aria-label="系統通知"
      className="pointer-events-none fixed inset-x-4 top-4 z-50 flex flex-col gap-2 sm:left-auto sm:right-6 sm:w-96"
    >
      {toasts.map((toast) => (
        <Toast key={toast.id} toast={toast} onDismiss={onDismiss} />
      ))}
    </div>
  );
}

export function useToast() {
  const [toasts, setToasts] = useState<ReadonlyArray<ToastItem>>([]);
  const counterRef = useRef(0);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const showToast = useCallback(
    (
      message: string,
      variant: ToastVariant = "info",
      options?: { readonly traceId?: string; readonly durationMs?: number },
    ) => {
      counterRef.current += 1;
      const id = `toast-${Date.now()}-${counterRef.current}`;
      const next: ToastItem = {
        id,
        message,
        variant,
        traceId: options?.traceId,
        durationMs: options?.durationMs,
      };
      setToasts((prev) => [...prev.slice(-2), next]);
      return id;
    },
    [],
  );

  return { toasts, showToast, dismissToast } as const;
}
