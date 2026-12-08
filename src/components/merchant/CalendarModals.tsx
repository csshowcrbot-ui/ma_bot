"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  CalendarClock,
  Check,
  CheckCircle2,
  Copy,
  MessageSquareHeart,
  Phone,
  XCircle,
} from "lucide-react";
import {
  API_ROUTES,
  VALID_BOOKING_TRANSITIONS,
  VALIDATION_CONSTANTS,
  type BookingDetailDto,
  type BookingListItemDto,
  type BookingSource,
  type CreateBlockedSlotRequest,
  type CreateBlockedSlotResponse,
  type CreateManualBookingRequest,
  type ServiceDto,
  type UpdateMerchantBookingRequest,
} from "@contracts/api";
import {
  combineDateAndTimeToIso,
  createIdempotencyKey,
  formatShortDateWithWeekday,
  formatTimeHHmm,
  formatTimeRange,
  formatTwd,
  getFriendlyErrorMessage,
  merchantFetch,
  normalizeTwPhone,
  toLocalDateKey,
} from "./apiClient";
import {
  BookingStatusBadge,
  MerchantModal,
  Spinner,
  useToast,
} from "./MerchantUi";

const SOURCE_LABELS: Readonly<Record<BookingSource, string>> = {
  AI_ASSISTED: "AI 預約",
  LIFF: "LIFF 預約",
  MANUAL: "手動排班",
};

// ============================================================================
// Booking Detail Modal / Drawer
// ============================================================================

export function BookingDetailModal({
  booking,
  onClose,
  onUpdated,
}: {
  readonly booking: BookingListItemDto | null;
  readonly onClose: () => void;
  readonly onUpdated: () => void;
}) {
  const { showToast } = useToast();
  const [detail, setDetail] = useState<BookingDetailDto | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [copiedPhone, setCopiedPhone] = useState(false);
  const [actionLoading, setActionLoading] = useState<string | null>(null);

  // Reschedule sub-form
  const [showReschedule, setShowReschedule] = useState(false);
  const [rescheduleDate, setRescheduleDate] = useState("");
  const [rescheduleTime, setRescheduleTime] = useState("");
  const [notifyCustomer, setNotifyCustomer] = useState(true);
  const [rescheduleError, setRescheduleError] = useState<string | null>(null);

  // Cancel confirmation
  const [confirmCancel, setConfirmCancel] = useState(false);

  useEffect(() => {
    if (!booking) {
      setDetail(null);
      setShowReschedule(false);
      setConfirmCancel(false);
      setRescheduleError(null);
      return;
    }

    const startDate = new Date(booking.startAt);
    setRescheduleDate(toLocalDateKey(startDate));
    setRescheduleTime(formatTimeHHmm(booking.startAt));
    setShowReschedule(false);
    setConfirmCancel(false);
    setRescheduleError(null);
    setCopiedPhone(false);

    let cancelled = false;
    setLoadingDetail(true);
    const url = API_ROUTES.MERCHANT_BOOKING_DETAIL.replace(
      "[bookingId]",
      encodeURIComponent(booking.id)
    );
    merchantFetch<BookingDetailDto>(url)
      .then((res) => {
        if (!cancelled) setDetail(res);
      })
      .catch(() => {
        // Fallback to list item data silently without logging PII
        if (!cancelled) setDetail(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingDetail(false);
      });

    return () => {
      cancelled = true;
    };
  }, [booking]);

  if (!booking) return null;

  const allowedTransitions = VALID_BOOKING_TRANSITIONS[booking.status];
  const canConfirm = allowedTransitions.includes("CONFIRMED");
  const canCancel = allowedTransitions.includes("CANCELLED");
  const canReschedule =
    booking.status === "PENDING" ||
    booking.status === "CONFIRMED" ||
    booking.status === "RESCHEDULE_REQUESTED";

  const fullPhone = detail?.customerPhone ?? null;
  const displayPhone = fullPhone ?? booking.customerPhoneMasked;

  const handleCopyPhone = async () => {
    if (!fullPhone) return;
    try {
      await navigator.clipboard.writeText(fullPhone);
      setCopiedPhone(true);
      showToast("已複製客人手機號碼", "success");
      setTimeout(() => setCopiedPhone(false), 2000);
    } catch {
      showToast("無法自動複製，請手動選取號碼", "error");
    }
  };

  const handlePatch = async (
    actionKey: string,
    payload: UpdateMerchantBookingRequest,
    successMsg: string
  ) => {
    setActionLoading(actionKey);
    setRescheduleError(null);
    try {
      const url = API_ROUTES.MERCHANT_BOOKING_DETAIL.replace(
        "[bookingId]",
        encodeURIComponent(booking.id)
      );
      await merchantFetch<BookingDetailDto>(url, {
        method: "PATCH",
        body: JSON.stringify(payload),
      });
      showToast(successMsg, "success");
      onUpdated();
      onClose();
    } catch (err) {
      const friendly = getFriendlyErrorMessage(err);
      if (friendly.code === "BOOKING_SLOT_CONFLICT") {
        const conflictLabel = friendly.details?.conflictingBookingLabel;
        setRescheduleError(
          conflictLabel
            ? `此時段與既有預約（${conflictLabel}）重疊，請選擇其他時段`
            : "此時段與既有預約重疊，請選擇其他時段"
        );
      } else {
        showToast(friendly.message, "error", friendly.traceId);
      }
    } finally {
      setActionLoading(null);
    }
  };

  return (
    <MerchantModal
      open={Boolean(booking)}
      onClose={onClose}
      title="預約詳情"
      subtitle={`${formatShortDateWithWeekday(booking.startAt)} · ${formatTimeRange(booking.startAt, booking.endAt)}`}
    >
      <div className="space-y-4">
        {/* Status + Source */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <BookingStatusBadge status={booking.status} />
          <span className="rounded-full bg-[var(--color-bg-subtle)] px-2.5 py-0.5 text-xs font-medium text-[var(--color-text-secondary)]">
            {SOURCE_LABELS[booking.source]}
          </span>
        </div>

        {/* Customer Info */}
        <div className="rounded-xl border border-[var(--color-border-default)] bg-[var(--color-bg-canvas)] p-3.5">
          <p className="text-xs font-medium text-[var(--color-text-secondary)]">
            預約顧客
          </p>
          <p className="mt-0.5 text-base font-semibold text-[var(--color-text-primary)]">
            {booking.customerDisplayName}
          </p>

          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            {loadingDetail ? (
              <span className="h-5 w-32 rounded skeleton-warm" />
            ) : displayPhone ? (
              <span className="text-sm font-medium text-[var(--color-text-primary)] tabular-nums">
                {displayPhone}
              </span>
            ) : (
              <span className="text-xs text-[var(--color-text-muted)]">
                未留手機號碼
              </span>
            )}

            {fullPhone ? (
              <div className="ml-auto flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleCopyPhone()}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[var(--color-border-default)] bg-white px-3 text-xs font-medium text-[var(--color-text-primary)] hover:border-[var(--color-primary)]"
                >
                  {copiedPhone ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-[#15803D]" />
                      已複製
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      複製號碼
                    </>
                  )}
                </button>
                <a
                  href={`tel:${fullPhone}`}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-[var(--color-primary-soft)] px-3 text-xs font-semibold text-[var(--color-primary)] hover:opacity-90"
                >
                  <Phone className="h-3.5 w-3.5" />
                  撥打電話
                </a>
              </div>
            ) : null}
          </div>
        </div>

        {/* Service & Price */}
        <div className="space-y-2 rounded-xl border border-[var(--color-border-default)] p-3.5">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="text-xs text-[var(--color-text-secondary)]">主服務</p>
              <p className="text-sm font-semibold text-[var(--color-text-primary)]">
                {booking.serviceName}
              </p>
            </div>
            <p className="text-base font-bold text-[var(--color-primary)] tabular-nums">
              {formatTwd(booking.priceTwd)}
            </p>
          </div>

          {booking.addonSnapshots.length > 0 ? (
            <div className="border-t border-[var(--color-border-default)] pt-2">
              <p className="text-xs text-[var(--color-text-secondary)]">
                加購選項
              </p>
              <ul className="mt-1 space-y-1">
                {booking.addonSnapshots.map((addon) => (
                  <li
                    key={addon.serviceId}
                    className="flex items-center justify-between text-xs text-[var(--color-text-primary)]"
                  >
                    <span>{addon.name}</span>
                    <span className="tabular-nums text-[var(--color-text-secondary)]">
                      +{addon.durationMinutes} 分鐘 · +{formatTwd(addon.priceTwd)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="flex items-center justify-between border-t border-[var(--color-border-default)] pt-2 text-xs text-[var(--color-text-secondary)]">
            <span>總預計時長</span>
            <span className="font-medium text-[var(--color-text-primary)] tabular-nums">
              {booking.totalDurationMinutes} 分鐘
            </span>
          </div>
        </div>

        {/* Notes */}
        {booking.customerNote || booking.merchantNote ? (
          <div className="space-y-2 rounded-xl bg-[var(--color-bg-subtle)] p-3.5 text-sm">
            {booking.customerNote ? (
              <div>
                <p className="text-xs font-medium text-[var(--color-text-secondary)]">
                  客人備註
                </p>
                <p className="mt-0.5 text-[var(--color-text-primary)]">
                  {booking.customerNote}
                </p>
              </div>
            ) : null}
            {booking.merchantNote ? (
              <div>
                <p className="text-xs font-medium text-[var(--color-text-secondary)]">
                  店家備註
                </p>
                <p className="mt-0.5 text-[var(--color-text-primary)]">
                  {booking.merchantNote}
                </p>
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Inline Reschedule Form */}
        {showReschedule ? (
          <div className="space-y-3 rounded-xl border border-[var(--color-primary)]/40 bg-[var(--color-primary-soft)]/35 p-3.5">
            <p className="text-sm font-semibold text-[var(--color-text-primary)]">
              調整預約時間
            </p>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--color-text-secondary)]">
                  新日期
                </label>
                <input
                  type="date"
                  value={rescheduleDate}
                  onChange={(e) => {
                    setRescheduleDate(e.target.value);
                    setRescheduleError(null);
                  }}
                  className="min-h-[44px] w-full rounded-xl border border-[var(--color-border-default)] bg-white px-3 text-sm tabular-nums"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--color-text-secondary)]">
                  新開始時間
                </label>
                <input
                  type="time"
                  value={rescheduleTime}
                  onChange={(e) => {
                    setRescheduleTime(e.target.value);
                    setRescheduleError(null);
                  }}
                  className="min-h-[44px] w-full rounded-xl border border-[var(--color-border-default)] bg-white px-3 text-sm tabular-nums"
                />
              </div>
            </div>

            <label className="flex min-h-[44px] cursor-pointer items-center gap-2 text-xs text-[var(--color-text-primary)]">
              <input
                type="checkbox"
                checked={notifyCustomer}
                onChange={(e) => setNotifyCustomer(e.target.checked)}
                className="h-4 w-4 accent-[#B86B5A]"
              />
              透過 LINE 通知客人新預約時間
            </label>

            {rescheduleError ? (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl bg-[#FEF2F2] p-2.5 text-xs font-medium text-[#DC2626]"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{rescheduleError}</span>
              </div>
            ) : null}

            <div className="flex gap-2">
              <button
                type="button"
                disabled={actionLoading !== null}
                onClick={() => setShowReschedule(false)}
                className="min-h-[44px] flex-1 rounded-xl border border-[var(--color-border-default)] bg-white text-sm font-medium text-[var(--color-text-secondary)]"
              >
                取消
              </button>
              <button
                type="button"
                disabled={actionLoading !== null || !rescheduleDate || !rescheduleTime}
                onClick={() =>
                  void handlePatch(
                    "reschedule",
                    {
                      startAt: combineDateAndTimeToIso(
                        rescheduleDate,
                        rescheduleTime
                      ),
                      status: "CONFIRMED",
                      notifyCustomer,
                    },
                    "已更新預約時間並確認赴約"
                  )
                }
                className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl bg-[#B86B5A] text-sm font-semibold text-white hover:bg-[#9E5747] disabled:opacity-60"
              >
                {actionLoading === "reschedule" ? <Spinner /> : null}
                確認改期
              </button>
            </div>
          </div>
        ) : null}

        {/* Cancel Confirmation */}
        {confirmCancel ? (
          <div className="space-y-3 rounded-xl border border-[#FCA5A5] bg-[#FEF2F2] p-3.5">
            <p className="text-sm font-semibold text-[#DC2626]">
              確定要取消這筆預約嗎？
            </p>
            <p className="text-xs text-[#991B1B]">
              取消後該時段將立即釋放給其他客人預約。
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={actionLoading !== null}
                onClick={() => setConfirmCancel(false)}
                className="min-h-[44px] flex-1 rounded-xl border border-[var(--color-border-default)] bg-white text-sm font-medium text-[var(--color-text-secondary)]"
              >
                先不取消
              </button>
              <button
                type="button"
                disabled={actionLoading !== null}
                onClick={() =>
                  void handlePatch(
                    "cancel",
                    { status: "CANCELLED", notifyCustomer: true },
                    "已取消預約並釋放時段"
                  )
                }
                className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl bg-[#DC2626] text-sm font-semibold text-white hover:bg-[#B91C1C] disabled:opacity-60"
              >
                {actionLoading === "cancel" ? <Spinner /> : null}
                確認取消
              </button>
            </div>
          </div>
        ) : null}

        {/* Quick Actions */}
        <div className="space-y-2 pt-1">
          {canConfirm ? (
            <button
              type="button"
              disabled={actionLoading !== null}
              onClick={() =>
                void handlePatch(
                  "confirm",
                  { status: "CONFIRMED", notifyCustomer: false },
                  "已標記為「已確認赴約」"
                )
              }
              className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-[#15803D] px-4 text-sm font-semibold text-white transition-opacity hover:opacity-95 disabled:opacity-60"
            >
              {actionLoading === "confirm" ? (
                <Spinner />
              ) : (
                <CheckCircle2 className="h-4 w-4" />
              )}
              標記已確認赴約
            </button>
          ) : null}

          <div className="grid grid-cols-2 gap-2">
            {canReschedule ? (
              <button
                type="button"
                disabled={actionLoading !== null}
                onClick={() => {
                  setShowReschedule((v) => !v);
                  setConfirmCancel(false);
                }}
                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-[var(--color-border-default)] bg-white px-3 text-sm font-medium text-[var(--color-text-primary)] hover:border-[var(--color-primary)]"
              >
                <CalendarClock className="h-4 w-4 text-[var(--color-primary)]" />
                調整時間（改期）
              </button>
            ) : null}

            {canCancel ? (
              <button
                type="button"
                disabled={actionLoading !== null}
                onClick={() => {
                  setConfirmCancel((v) => !v);
                  setShowReschedule(false);
                }}
                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-[#FCA5A5] bg-[#FEF2F2] px-3 text-sm font-medium text-[#DC2626] hover:bg-[#FEE2E2]"
              >
                <XCircle className="h-4 w-4" />
                取消預約
              </button>
            ) : null}
          </div>

          <Link
            href={`/conversations?search=${encodeURIComponent(booking.customerDisplayName)}`}
            onClick={onClose}
            className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-[var(--color-border-default)] bg-[var(--color-bg-canvas)] px-4 text-sm font-medium text-[var(--color-text-primary)] hover:border-[var(--color-primary)] hover:text-[var(--color-primary)]"
          >
            <MessageSquareHeart className="h-4 w-4" />
            前往對話接管
          </Link>
        </div>
      </div>
    </MerchantModal>
  );
}

// ============================================================================
// Manual Booking / Custom Blocked Slot Modal (FAB +)
// ============================================================================

export function CreateScheduleModal({
  open,
  defaultDateKey,
  services,
  onClose,
  onCreated,
}: {
  readonly open: boolean;
  readonly defaultDateKey: string;
  readonly services: ReadonlyArray<ServiceDto>;
  readonly onClose: () => void;
  readonly onCreated: () => void;
}) {
  const { showToast } = useToast();
  const [mode, setMode] = useState<"booking" | "blocked">("booking");
  const [dateKey, setDateKey] = useState(defaultDateKey);
  const [startTime, setStartTime] = useState("14:00");
  const [endTime, setEndTime] = useState("16:00");

  // Manual booking fields
  const mainServices = useMemo(
    () => services.filter((s) => s.serviceType === "MAIN" && s.isActive),
    [services]
  );
  const addonServices = useMemo(
    () => services.filter((s) => s.serviceType === "ADDON" && s.isActive),
    [services]
  );

  const [selectedMainId, setSelectedMainId] = useState("");
  const [selectedAddonIds, setSelectedAddonIds] = useState<ReadonlyArray<string>>(
    []
  );
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [merchantNote, setMerchantNote] = useState("");
  const [blockReason, setBlockReason] = useState("");

  const [idempotencyKey, setIdempotencyKey] = useState(() =>
    createIdempotencyKey()
  );
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [conflictError, setConflictError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setDateKey(defaultDateKey);
    setStartTime("14:00");
    setEndTime("16:00");
    setSelectedMainId(mainServices[0]?.id ?? "");
    setSelectedAddonIds([]);
    setCustomerName("");
    setCustomerPhone("");
    setMerchantNote("");
    setBlockReason("");
    setFieldErrors({});
    setConflictError(null);
    setIdempotencyKey(createIdempotencyKey());
  }, [open, defaultDateKey, mainServices]);

  const regenerateKey = () => {
    setIdempotencyKey(createIdempotencyKey());
    setConflictError(null);
  };

  const selectedMain = mainServices.find((s) => s.id === selectedMainId);
  const computedSummary = useMemo(() => {
    const mainDur = selectedMain?.durationMinutes ?? 0;
    const mainPrice = selectedMain?.priceTwd ?? 0;
    const addons = addonServices.filter((a) => selectedAddonIds.includes(a.id));
    const totalDuration =
      mainDur + addons.reduce((acc, a) => acc + a.durationMinutes, 0);
    const totalPrice =
      mainPrice + addons.reduce((acc, a) => acc + a.priceTwd, 0);
    return { totalDuration, totalPrice };
  }, [selectedMain, addonServices, selectedAddonIds]);

  const toggleAddon = (id: string) => {
    setSelectedAddonIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
    regenerateKey();
  };

  const validateAndSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;

    const errors: Record<string, string> = {};
    setConflictError(null);

    if (!dateKey) errors.dateKey = "請選擇日期";
    if (!startTime) errors.startTime = "請選擇開始時間";

    if (mode === "booking") {
      if (!selectedMainId) errors.serviceId = "請選擇主服務項目";
      const trimmedName = customerName.trim();
      if (
        trimmedName.length < VALIDATION_CONSTANTS.DISPLAY_NAME_MIN_LENGTH ||
        trimmedName.length > VALIDATION_CONSTANTS.DISPLAY_NAME_MAX_LENGTH
      ) {
        errors.customerName = "請輸入客人稱呼（1–50 字）";
      }
      const trimmedPhone = customerPhone.trim();
      if (trimmedPhone.length > 0) {
        const normalized = normalizeTwPhone(trimmedPhone);
        if (!VALIDATION_CONSTANTS.TW_PHONE_REGEX.test(normalized)) {
          errors.customerPhone =
            "請輸入正確的 10 碼台灣手機號碼（例：0912345678）";
        }
      }
      if (merchantNote.trim().length > VALIDATION_CONSTANTS.CUSTOMER_NOTE_MAX_LENGTH) {
        errors.merchantNote = "備註內容請勿超過 200 字";
      }
    } else {
      if (!endTime) {
        errors.endTime = "請選擇結束時間";
      } else if (endTime <= startTime) {
        errors.endTime = "結束時間必須晚於開始時間";
      }
    }

    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;

    setIsSubmitting(true);
    try {
      if (mode === "booking") {
        const normalizedPhone = customerPhone.trim()
          ? normalizeTwPhone(customerPhone.trim())
          : null;
        const payload: CreateManualBookingRequest = {
          serviceId: selectedMainId,
          addonServiceIds: selectedAddonIds,
          startAt: combineDateAndTimeToIso(dateKey, startTime),
          newCustomer: {
            displayName: customerName.trim(),
            phone: normalizedPhone,
          },
          merchantNote: merchantNote.trim() || null,
          idempotencyKey,
        };
        await merchantFetch<BookingDetailDto>(API_ROUTES.MERCHANT_BOOKINGS, {
          method: "POST",
          headers: { "X-Idempotency-Key": idempotencyKey },
          body: JSON.stringify(payload),
        });
        showToast("已建立手動預約排班", "success");
      } else {
        const payload: CreateBlockedSlotRequest = {
          startAt: combineDateAndTimeToIso(dateKey, startTime),
          endAt: combineDateAndTimeToIso(dateKey, endTime),
          reason: blockReason.trim() || "自訂封鎖時段",
        };
        const res = await merchantFetch<CreateBlockedSlotResponse>(
          API_ROUTES.MERCHANT_BLOCKED_SLOTS,
          {
            method: "POST",
            body: JSON.stringify(payload),
          }
        );
        showToast(
          res.overlappingBookingsCount > 0
            ? `已封鎖時段（提醒：該區間已有 ${res.overlappingBookingsCount} 筆既有預約）`
            : "已新增自訂封鎖時段",
          "success"
        );
      }
      onCreated();
      onClose();
    } catch (err) {
      const friendly = getFriendlyErrorMessage(err);
      if (friendly.code === "BOOKING_SLOT_CONFLICT") {
        const label = friendly.details?.conflictingBookingLabel;
        setConflictError(
          label
            ? `此時段與既有預約（${label}）重疊，請選擇其他時段`
            : "此時段與既有預約重疊，請選擇其他時段"
        );
      } else {
        showToast(friendly.message, "error", friendly.traceId);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <MerchantModal
      open={open}
      onClose={onClose}
      title={mode === "booking" ? "手動新增預約" : "自訂封鎖時段"}
      subtitle="熟客電話或現場口頭約時段，即時避免與線上撞單"
    >
      <form onSubmit={(e) => void validateAndSubmit(e)} className="space-y-4">
        {/* Mode Switch */}
        <div className="grid grid-cols-2 rounded-xl bg-[var(--color-bg-subtle)] p-1">
          <button
            type="button"
            onClick={() => {
              setMode("booking");
              setFieldErrors({});
              setConflictError(null);
            }}
            className={`min-h-[44px] rounded-lg text-sm font-semibold transition-colors ${
              mode === "booking"
                ? "bg-white text-[var(--color-primary)] shadow-xs"
                : "text-[var(--color-text-secondary)]"
            }`}
          >
            手動新增預約
          </button>
          <button
            type="button"
            onClick={() => {
              setMode("blocked");
              setFieldErrors({});
              setConflictError(null);
            }}
            className={`min-h-[44px] rounded-lg text-sm font-semibold transition-colors ${
              mode === "blocked"
                ? "bg-white text-[var(--color-primary)] shadow-xs"
                : "text-[var(--color-text-secondary)]"
            }`}
          >
            自訂封鎖時段
          </button>
        </div>

        {/* Date & Time */}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--color-text-secondary)]">
              日期 *
            </label>
            <input
              type="date"
              value={dateKey}
              onChange={(e) => {
                setDateKey(e.target.value);
                regenerateKey();
              }}
              className="min-h-[44px] w-full rounded-xl border border-[var(--color-border-default)] bg-white px-3 text-sm tabular-nums"
            />
            {fieldErrors.dateKey ? (
              <p className="mt-1 text-xs text-[#DC2626]">{fieldErrors.dateKey}</p>
            ) : null}
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--color-text-secondary)]">
              開始時間 *
            </label>
            <input
              type="time"
              value={startTime}
              onChange={(e) => {
                setStartTime(e.target.value);
                regenerateKey();
              }}
              className="min-h-[44px] w-full rounded-xl border border-[var(--color-border-default)] bg-white px-3 text-sm tabular-nums"
            />
            {fieldErrors.startTime ? (
              <p className="mt-1 text-xs text-[#DC2626]">
                {fieldErrors.startTime}
              </p>
            ) : null}
          </div>
        </div>

        {mode === "booking" ? (
          <>
            {/* Main Service */}
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--color-text-secondary)]">
                主服務項目 *
              </label>
              {mainServices.length === 0 ? (
                <p className="rounded-xl bg-[#FEF3C7] p-3 text-xs text-[#B45309]">
                  尚未建立上架中的主服務，請先至「設定」新增服務項目。
                </p>
              ) : (
                <select
                  value={selectedMainId}
                  onChange={(e) => {
                    setSelectedMainId(e.target.value);
                    regenerateKey();
                  }}
                  className="min-h-[44px] w-full rounded-xl border border-[var(--color-border-default)] bg-white px-3 text-sm"
                >
                  {mainServices.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}（{s.durationMinutes} 分鐘 · {formatTwd(s.priceTwd)}）
                    </option>
                  ))}
                </select>
              )}
              {fieldErrors.serviceId ? (
                <p className="mt-1 text-xs text-[#DC2626]">
                  {fieldErrors.serviceId}
                </p>
              ) : null}
            </div>

            {/* Addons */}
            {addonServices.length > 0 ? (
              <div>
                <p className="mb-1.5 text-xs font-medium text-[var(--color-text-secondary)]">
                  加購選項（選填）
                </p>
                <div className="space-y-1.5">
                  {addonServices.map((addon) => {
                    const checked = selectedAddonIds.includes(addon.id);
                    return (
                      <label
                        key={addon.id}
                        className={`flex min-h-[44px] cursor-pointer items-center justify-between rounded-xl border px-3 text-sm transition-colors ${
                          checked
                            ? "border-[var(--color-primary)] bg-[var(--color-primary-soft)]/50"
                            : "border-[var(--color-border-default)] bg-white"
                        }`}
                      >
                        <span className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleAddon(addon.id)}
                            className="h-4 w-4 accent-[#B86B5A]"
                          />
                          <span>{addon.name}</span>
                        </span>
                        <span className="text-xs text-[var(--color-text-secondary)] tabular-nums">
                          +{addon.durationMinutes} 分 · +{formatTwd(addon.priceTwd)}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {/* Summary */}
            {selectedMain ? (
              <div className="flex items-center justify-between rounded-xl bg-[var(--color-bg-canvas)] px-3.5 py-2.5 text-xs">
                <span className="text-[var(--color-text-secondary)]">
                  預估總時長與金額
                </span>
                <span className="font-semibold text-[var(--color-primary)] tabular-nums">
                  {computedSummary.totalDuration} 分鐘 ·{" "}
                  {formatTwd(computedSummary.totalPrice)}
                </span>
              </div>
            ) : null}

            {/* Customer Name & Phone */}
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--color-text-secondary)]">
                客人稱呼 *
              </label>
              <input
                type="text"
                maxLength={50}
                value={customerName}
                onChange={(e) => {
                  setCustomerName(e.target.value);
                  regenerateKey();
                }}
                placeholder="例：林小美"
                className="min-h-[44px] w-full rounded-xl border border-[var(--color-border-default)] bg-white px-3 text-sm"
              />
              {fieldErrors.customerName ? (
                <p className="mt-1 text-xs text-[#DC2626]">
                  {fieldErrors.customerName}
                </p>
              ) : null}
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--color-text-secondary)]">
                手機號碼（選填）
              </label>
              <input
                type="tel"
                inputMode="tel"
                value={customerPhone}
                onChange={(e) => {
                  setCustomerPhone(e.target.value);
                  regenerateKey();
                }}
                placeholder="0912345678"
                className="min-h-[44px] w-full rounded-xl border border-[var(--color-border-default)] bg-white px-3 text-sm tabular-nums"
              />
              {fieldErrors.customerPhone ? (
                <p className="mt-1 text-xs text-[#DC2626]">
                  {fieldErrors.customerPhone}
                </p>
              ) : null}
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between">
                <label className="text-xs font-medium text-[var(--color-text-secondary)]">
                  備註（選填）
                </label>
                <span className="text-xs text-[var(--color-text-muted)] tabular-nums">
                  {merchantNote.length}/200
                </span>
              </div>
              <textarea
                rows={2}
                maxLength={200}
                value={merchantNote}
                onChange={(e) => setMerchantNote(e.target.value)}
                placeholder="例：熟客電話預約、需卸甲"
                className="w-full rounded-xl border border-[var(--color-border-default)] bg-white p-3 text-sm"
              />
              {fieldErrors.merchantNote ? (
                <p className="mt-1 text-xs text-[#DC2626]">
                  {fieldErrors.merchantNote}
                </p>
              ) : null}
            </div>
          </>
        ) : (
          <>
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--color-text-secondary)]">
                結束時間 *
              </label>
              <input
                type="time"
                value={endTime}
                onChange={(e) => setEndTime(e.target.value)}
                className="min-h-[44px] w-full rounded-xl border border-[var(--color-border-default)] bg-white px-3 text-sm tabular-nums"
              />
              {fieldErrors.endTime ? (
                <p className="mt-1 text-xs text-[#DC2626]">{fieldErrors.endTime}</p>
              ) : null}
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--color-text-secondary)]">
                封鎖原因（選填）
              </label>
              <input
                type="text"
                maxLength={60}
                value={blockReason}
                onChange={(e) => setBlockReason(e.target.value)}
                placeholder="例：外出進修、個人休假"
                className="min-h-[44px] w-full rounded-xl border border-[var(--color-border-default)] bg-white px-3 text-sm"
              />
            </div>
          </>
        )}

        {/* 409 Conflict Banner */}
        {conflictError ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-xl border border-[#FCA5A5] bg-[#FEF2F2] p-3 text-xs font-medium text-[#DC2626]"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{conflictError}</span>
          </div>
        ) : null}

        <button
          type="submit"
          disabled={isSubmitting || (mode === "booking" && mainServices.length === 0)}
          className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-[#B86B5A] text-sm font-semibold text-white transition-colors hover:bg-[#9E5747] disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isSubmitting ? <Spinner /> : null}
          {isSubmitting
            ? "送出處理中..."
            : mode === "booking"
              ? "確認新增預約"
              : "確認封鎖此時段"}
        </button>
      </form>
    </MerchantModal>
  );
}
