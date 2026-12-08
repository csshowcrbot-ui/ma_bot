"use client";

import React from "react";
import { Loader2 } from "lucide-react";

export type ButtonVariant =
  | "primary"
  | "secondary"
  | "outline"
  | "ghost"
  | "danger";

export type ButtonSize = "md" | "lg";

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  readonly variant?: ButtonVariant;
  readonly size?: ButtonSize;
  readonly isLoading?: boolean;
  readonly loadingText?: string;
  readonly fullWidth?: boolean;
  readonly leftIcon?: React.ReactNode;
}

const VARIANT_CLASSES: Readonly<Record<ButtonVariant, string>> = {
  primary:
    "bg-[var(--color-primary)] text-white hover:bg-[var(--color-primary-hover)] active:bg-[var(--color-primary-hover)] shadow-xs",
  secondary:
    "bg-[var(--color-bg-subtle)] text-[var(--color-text-primary)] hover:bg-[#EAE0D7]",
  outline:
    "border border-[var(--color-border-default)] bg-[var(--color-bg-surface)] text-[var(--color-text-primary)] hover:bg-[var(--color-bg-subtle)]",
  ghost:
    "bg-transparent text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-subtle)] hover:text-[var(--color-text-primary)]",
  danger: "bg-[#DC2626] text-white hover:bg-[#B91C1C]",
};

const SIZE_CLASSES: Readonly<Record<ButtonSize, string>> = {
  md: "min-h-[44px] min-w-[44px] px-4 py-2.5 text-sm",
  lg: "min-h-[48px] min-w-[44px] px-5 py-3 text-[15px]",
};

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  function Button(
    {
      variant = "primary",
      size = "md",
      isLoading = false,
      loadingText,
      fullWidth = false,
      leftIcon,
      disabled,
      className = "",
      type = "button",
      children,
      onClick,
      ...rest
    },
    ref,
  ) {
    const isDisabled = Boolean(disabled || isLoading);

    const handleClick = (event: React.MouseEvent<HTMLButtonElement>) => {
      if (isDisabled) {
        event.preventDefault();
        return;
      }
      onClick?.(event);
    };

    return (
      <button
        ref={ref}
        type={type}
        disabled={isDisabled}
        aria-busy={isLoading ? "true" : undefined}
        onClick={handleClick}
        className={[
          "inline-flex items-center justify-center gap-2 rounded-[12px] font-semibold transition-colors",
          "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-primary)]",
          "disabled:cursor-not-allowed disabled:opacity-55",
          VARIANT_CLASSES[variant],
          SIZE_CLASSES[size],
          fullWidth ? "w-full" : "",
          className,
        ]
          .filter(Boolean)
          .join(" ")}
        {...rest}
      >
        {isLoading ? (
          <>
            <Loader2
              className="h-4 w-4 shrink-0 animate-spin"
              aria-hidden="true"
            />
            <span>{loadingText ?? children}</span>
          </>
        ) : (
          <>
            {leftIcon ? (
              <span className="inline-flex shrink-0 items-center" aria-hidden="true">
                {leftIcon}
              </span>
            ) : null}
            <span>{children}</span>
          </>
        )}
      </button>
    );
  },
);
