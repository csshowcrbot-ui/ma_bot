import type { ApiErrorBody, ApiErrorCode, ApiResponse } from "@contracts/api";

export class MerchantApiError extends Error {
  readonly code: ApiErrorCode;
  readonly status: number;
  readonly traceId: string | null;
  readonly details: ApiErrorBody["details"];

  constructor(params: {
    code: ApiErrorCode;
    message: string;
    status: number;
    traceId: string | null;
    details: ApiErrorBody["details"];
  }) {
    super(params.message);
    this.name = "MerchantApiError";
    this.code = params.code;
    this.status = params.status;
    this.traceId = params.traceId;
    this.details = params.details;
  }
}

const FRIENDLY_ERROR_MESSAGES: Readonly<Record<ApiErrorCode, string>> = {
  VALIDATION_ERROR: "請檢查表單欄位格式是否正確。",
  UNAUTHORIZED: "登入階段已過期，請重新登入後再試。",
  FORBIDDEN: "您沒有執行此操作的權限。",
  RESOURCE_NOT_FOUND: "找不到對應的資料，可能已被刪除或移動。",
  BOOKING_SLOT_CONFLICT: "此時段與既有預約重疊，請選擇其他時段。",
  INVALID_STATE_TRANSITION: "此筆預約目前的狀態無法執行該操作。",
  LINE_CONFIG_INVALID: "LINE 憑證驗證失敗，請確認內容是否完整且未過期。",
  RATE_LIMIT_EXCEEDED: "操作過於頻繁，請稍候片刻再試。",
  UPSTREAM_SERVICE_ERROR: "外部服務暫時無回應，請稍後再試。",
  INTERNAL_SERVER_ERROR: "系統暫時發生異常，請稍後再試。",
};

export function getFriendlyErrorMessage(err: unknown): {
  message: string;
  traceId: string | null;
  code: ApiErrorCode | null;
  details: ApiErrorBody["details"];
} {
  if (err instanceof MerchantApiError) {
    // Never expose raw 5xx internal stack traces or DB internals
    const safeMessage =
      err.status >= 500
        ? FRIENDLY_ERROR_MESSAGES[err.code] ?? "系統暫時發生異常，請稍後再試。"
        : err.message || FRIENDLY_ERROR_MESSAGES[err.code];
    return {
      message: safeMessage,
      traceId: err.traceId,
      code: err.code,
      details: err.details,
    };
  }
  return {
    message: "網路連線異常，請檢查網路後再試一次。",
    traceId: null,
    code: null,
    details: null,
  };
}

export async function merchantFetch<T>(
  url: string,
  init?: RequestInit
): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers,
      credentials: "same-origin",
    });
  } catch {
    throw new MerchantApiError({
      code: "UPSTREAM_SERVICE_ERROR",
      message: "網路連線異常，請檢查網路後再試一次。",
      status: 0,
      traceId: null,
      details: null,
    });
  }

  let parsed: ApiResponse<T> | null = null;
  try {
    parsed = (await response.json()) as ApiResponse<T>;
  } catch {
    parsed = null;
  }

  if (parsed && parsed.ok === true && response.ok) {
    return parsed.data;
  }

  if (parsed && parsed.ok === false) {
    const code = parsed.error.code;
    const message =
      response.status >= 500
        ? FRIENDLY_ERROR_MESSAGES[code]
        : parsed.error.message || FRIENDLY_ERROR_MESSAGES[code];

    throw new MerchantApiError({
      code,
      message,
      status: response.status,
      traceId: parsed.meta?.traceId ?? null,
      details: parsed.error.details ?? null,
    });
  }

  const fallbackCode: ApiErrorCode =
    response.status === 401
      ? "UNAUTHORIZED"
      : response.status === 403
        ? "FORBIDDEN"
        : response.status === 404
          ? "RESOURCE_NOT_FOUND"
          : response.status === 409
            ? "BOOKING_SLOT_CONFLICT"
            : response.status === 429
              ? "RATE_LIMIT_EXCEEDED"
              : "INTERNAL_SERVER_ERROR";

  throw new MerchantApiError({
    code: fallbackCode,
    message: FRIENDLY_ERROR_MESSAGES[fallbackCode],
    status: response.status,
    traceId: null,
    details: null,
  });
}

export function createIdempotencyKey(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  const randomPart = () =>
    Math.floor((1 + Math.random()) * 0x10000)
      .toString(16)
      .slice(1);
  return `${randomPart()}${randomPart()}-${randomPart()}-4${randomPart().slice(1)}-a${randomPart().slice(1)}-${randomPart()}${randomPart()}${randomPart()}`;
}

export function normalizeTwPhone(raw: string): string {
  const cleaned = raw.replace(/[\s\-()]/g, "");
  if (cleaned.startsWith("+886")) {
    return `0${cleaned.slice(4)}`;
  }
  if (cleaned.startsWith("886") && cleaned.length === 12) {
    return `0${cleaned.slice(3)}`;
  }
  return cleaned;
}

export function formatTwd(amount: number): string {
  return `NT$${Math.round(amount).toLocaleString("zh-TW")}`;
}

const WEEKDAY_ZH = ["日", "一", "二", "三", "四", "五", "六"] as const;

export function toLocalDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function parseDateKey(dateKey: string): Date {
  const parts = dateKey.split("-").map((v) => Number(v));
  const y = parts[0] ?? new Date().getFullYear();
  const m = (parts[1] ?? 1) - 1;
  const d = parts[2] ?? 1;
  return new Date(y, m, d, 0, 0, 0, 0);
}

export function addDaysToDateKey(dateKey: string, delta: number): string {
  const d = parseDateKey(dateKey);
  d.setDate(d.getDate() + delta);
  return toLocalDateKey(d);
}

export function formatDateWithWeekday(dateKey: string): string {
  const d = parseDateKey(dateKey);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const wd = WEEKDAY_ZH[d.getDay()] ?? "";
  return `${y}/${m}/${day} (${wd})`;
}

export function formatShortDateWithWeekday(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const wd = WEEKDAY_ZH[d.getDay()] ?? "";
  return `${m}/${day} (${wd})`;
}

export function formatTimeHHmm(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "--:--";
  const h = String(d.getHours()).padStart(2, "0");
  const m = String(d.getMinutes()).padStart(2, "0");
  return `${h}:${m}`;
}

export function formatTimeRange(startIso: string, endIso: string): string {
  return `${formatTimeHHmm(startIso)} – ${formatTimeHHmm(endIso)}`;
}

export function getDayIsoRange(dateKey: string): { from: string; to: string } {
  const start = parseDateKey(dateKey);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return { from: start.toISOString(), to: end.toISOString() };
}

export function getWeekStartDateKey(dateKey: string): string {
  const d = parseDateKey(dateKey);
  const day = d.getDay(); // 0=Sun, 1=Mon
  const diffToMonday = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diffToMonday);
  return toLocalDateKey(d);
}

export function getWeekDateKeys(dateKey: string): ReadonlyArray<string> {
  const monday = getWeekStartDateKey(dateKey);
  return Array.from({ length: 7 }, (_, i) => addDaysToDateKey(monday, i));
}

export function getWeekIsoRange(dateKey: string): { from: string; to: string } {
  const mondayKey = getWeekStartDateKey(dateKey);
  const start = parseDateKey(mondayKey);
  const end = new Date(start);
  end.setDate(end.getDate() + 7);
  return { from: start.toISOString(), to: end.toISOString() };
}

export function combineDateAndTimeToIso(dateKey: string, timeHHmm: string): string {
  const d = parseDateKey(dateKey);
  const [hStr, mStr] = timeHHmm.split(":");
  d.setHours(Number(hStr ?? 0), Number(mStr ?? 0), 0, 0);
  return d.toISOString();
}

export function formatRemainingCountdown(untilIso: string | null): string | null {
  if (!untilIso) return null;
  const targetMs = new Date(untilIso).getTime();
  if (Number.isNaN(targetMs)) return null;
  const diffMs = targetMs - Date.now();
  if (diffMs <= 0) return "即將結束";
  const totalMinutes = Math.floor(diffMs / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0) {
    return `${hours}h ${String(minutes).padStart(2, "0")}m`;
  }
  return `${minutes}m`;
}

export function formatRelativeTime(iso: string | null): string {
  if (!iso) return "尚無互動";
  const timeMs = new Date(iso).getTime();
  if (Number.isNaN(timeMs)) return "";
  const diffMin = Math.floor((Date.now() - timeMs) / 60_000);
  if (diffMin < 1) return "剛剛";
  if (diffMin < 60) return `${diffMin} 分鐘前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} 小時前`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay} 天前`;
  return formatShortDateWithWeekday(iso);
}
