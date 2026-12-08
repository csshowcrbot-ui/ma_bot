import React from "react";
import {
  BOOKING_STATUS_UI_META,
  type BookingStatus,
  type BookingStatusUiMeta,
} from "@contracts/api";

/**
 * Re-exported alias of frozen booking status UI metadata for consistent
 * color palette usage across calendar, detail drawer, dashboard, and LIFF.
 */
export const BOOKING_STATUS_UI: Readonly<
  Record<BookingStatus, BookingStatusUiMeta>
> = BOOKING_STATUS_UI_META;

export type AiTakeoverStatus =
  | "AI_ACTIVE"
  | "HUMAN_TAKEOVER"
  | "NEEDS_ATTENTION";

export interface AiStatusUiMeta {
  readonly label: string;
  readonly bgColor: string;
  readonly fgColor: string;
}

export const AI_STATUS_UI: Readonly<Record<AiTakeoverStatus, AiStatusUiMeta>> =
  {
    AI_ACTIVE: {
      label: "AI 服務中",
      bgColor: "#E0F2FE",
      fgColor: "#0369A1",
    },
    HUMAN_TAKEOVER: {
      label: "人工接管中",
      bgColor: "#F3E8FF",
      fgColor: "#7E22CE",
    },
    NEEDS_ATTENTION: {
      label: "需人工接手",
      bgColor: "#FEE2E2",
      fgColor: "#B91C1C",
    },
  } as const;

export interface BookingStatusBadgeProps {
  readonly status: BookingStatus;
  readonly className?: string;
}

export function BookingStatusBadge({
  status,
  className = "",
}: BookingStatusBadgeProps) {
  const meta = BOOKING_STATUS_UI[status];
  return (
    <span
      className={[
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium leading-[18px] whitespace-nowrap",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
      style={{
        backgroundColor: meta.bgColor,
        color: meta.fgColor,
        borderColor: meta.borderColor,
      }}
    >
      <span
        className="h-1.5 w-1.5 shrink-0 rounded-full"
        style={{ backgroundColor: meta.fgColor }}
        aria-hidden="true"
      />
      <span>{meta.label}</span>
    </span>
  );
}

export interface AiStatusBadgeProps {
  readonly status: AiTakeoverStatus;
  readonly detailText?: string;
  readonly className?: string;
}

export function AiStatusBadge({
  status,
  detailText,
  className = "",
}: AiStatusBadgeProps) {
  const meta = AI_STATUS_UI[status];
  return (
    <span
      className={[
        "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium leading-[18px] whitespace-nowrap",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
      style={{
        backgroundColor: meta.bgColor,
        color: meta.fgColor,
      }}
    >
      <span
        className="h-1.5 w-1.5 shrink-0 rounded-full"
        style={{ backgroundColor: meta.fgColor }}
        aria-hidden="true"
      />
      <span>{detailText ? `${meta.label} · ${detailText}` : meta.label}</span>
    </span>
  );
}

export type StatusBadgeProps =
  | ({ readonly kind?: "booking" } & BookingStatusBadgeProps)
  | ({ readonly kind: "ai" } & AiStatusBadgeProps);

export function StatusBadge(props: StatusBadgeProps) {
  if (props.kind === "ai") {
    return (
      <AiStatusBadge
        status={props.status}
        detailText={props.detailText}
        className={props.className}
      />
    );
  }
  return (
    <BookingStatusBadge status={props.status} className={props.className} />
  );
}
