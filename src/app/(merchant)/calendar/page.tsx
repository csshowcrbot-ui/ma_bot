"use client";

import React, { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  ChevronLeft,
  ChevronRight,
  Coffee,
  Plus,
  StickyNote,
} from "lucide-react";
import {
  API_ROUTES,
  BOOKING_STATUS_UI_META,
  type BookingListItemDto,
  type BookingSource,
  type BookingStatus,
  type ListMerchantBookingsResponse,
  type ListServicesResponse,
  type ServiceDto,
} from "@contracts/api";
import {
  addDaysToDateKey,
  formatDateWithWeekday,
  formatTimeRange,
  formatTwd,
  getDayIsoRange,
  getFriendlyErrorMessage,
  getWeekDateKeys,
  getWeekIsoRange,
  merchantFetch,
  parseDateKey,
  toLocalDateKey,
} from "@/components/merchant/apiClient";
import {
  BookingStatusBadge,
  ErrorRetryCard,
} from "@/components/merchant/MerchantUi";
import {
  BookingDetailModal,
  CreateScheduleModal,
} from "@/components/merchant/CalendarModals";

type ViewMode = "day" | "week";
type FilterStatus = "ALL" | "PENDING" | "CONFIRMED" | "RESCHEDULE_REQUESTED" | "CANCELLED";

const FILTER_OPTIONS: ReadonlyArray<{
  readonly value: FilterStatus;
  readonly label: string;
}> = [
  { value: "ALL", label: "全部" },
  { value: "PENDING", label: "待確認" },
  { value: "CONFIRMED", label: "已確認赴約" },
  { value: "RESCHEDULE_REQUESTED", label: "改期申請" },
  { value: "CANCELLED", label: "已取消" },
];

const SOURCE_LABELS: Readonly<Record<BookingSource, string>> = {
  AI_ASSISTED: "AI 預約",
  LIFF: "LIFF 預約",
  MANUAL: "手動排班",
};

const WEEKDAY_SHORT = ["日", "一", "二", "三", "四", "五", "六"] as const;

function CalendarCard({
  booking,
  onClick,
}: {
  readonly booking: BookingListItemDto;
  readonly onClick: () => void;
}) {
  const meta = BOOKING_STATUS_UI_META[booking.status];
  const addonText =
    booking.addonSnapshots.length > 0
      ? ` + ${booking.addonSnapshots.map((a) => a.name).join("、")}`
      : "";
  const notePreview = booking.customerNote || booking.merchantNote;

  return (
    <button
      type="button"
      onClick={onClick}
      className="card-boutique flex w-full overflow-hidden text-left transition-transform active:scale-[0.995] hover:border-[var(--color-primary)]/50"
    >
      <span
        className="w-1 shrink-0"
        style={{ backgroundColor: meta.borderColor }}
        aria-hidden="true"
      />
      <div className="min-w-0 flex-1 space-y-1.5 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-sm font-bold text-[var(--color-text-primary)] tabular-nums">
              {formatTimeRange(booking.startAt, booking.endAt)}
            </span>
            <span className="rounded-md bg-[var(--color-bg-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-text-secondary)]">
              {SOURCE_LABELS[booking.source]}
            </span>
          </div>
          <BookingStatusBadge status={booking.status} />
        </div>

        <div className="flex items-baseline justify-between gap-2">
          <p className="min-w-0 truncate text-sm text-[var(--color-text-primary)]">
            <span className="font-semibold">{booking.customerDisplayName}</span>
            <span className="mx-1.5 text-[var(--color-text-muted)]">·</span>
            <span className="text-[var(--color-text-secondary)]">
              {booking.serviceName}
              {addonText}
            </span>
          </p>
          <span className="shrink-0 text-sm font-bold text-[var(--color-text-primary)] tabular-nums">
            {formatTwd(booking.priceTwd)}
          </span>
        </div>

        {notePreview || booking.status === "RESCHEDULE_REQUESTED" ? (
          <div className="flex items-center gap-1.5 pt-0.5 text-xs text-[var(--color-text-secondary)]">
            <StickyNote className="h-3.5 w-3.5 shrink-0 text-[var(--color-text-muted)]" />
            <p className="truncate">
              {notePreview ?? "客人已透過防爽約卡片申請改期，請點擊處理"}
            </p>
          </div>
        ) : null}
      </div>
    </button>
  );
}

function CalendarPageInner() {
  const searchParams = useSearchParams();
  const initialStatusParam = searchParams.get("status") as FilterStatus | null;

  const todayKey = useMemo(() => toLocalDateKey(new Date()), []);
  const [viewMode, setViewMode] = useState<ViewMode>("day");
  const [selectedDateKey, setSelectedDateKey] = useState(todayKey);
  const [statusFilter, setStatusFilter] = useState<FilterStatus>(
    initialStatusParam &&
      FILTER_OPTIONS.some((o) => o.value === initialStatusParam)
      ? initialStatusParam
      : "ALL"
  );

  const [bookings, setBookings] = useState<ReadonlyArray<BookingListItemDto>>(
    []
  );
  const [countsByStatus, setCountsByStatus] = useState<
    Partial<Record<BookingStatus, number>>
  >({});
  const [services, setServices] = useState<ReadonlyArray<ServiceDto>>([]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{
    readonly message: string;
    readonly traceId: string | null;
  } | null>(null);

  const [activeBooking, setActiveBooking] = useState<BookingListItemDto | null>(
    null
  );
  const [showCreateModal, setShowCreateModal] = useState(false);

  const loadBookings = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const range =
        viewMode === "day"
          ? getDayIsoRange(selectedDateKey)
          : getWeekIsoRange(selectedDateKey);
      const url = `${API_ROUTES.MERCHANT_BOOKINGS}?from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`;
      const res = await merchantFetch<ListMerchantBookingsResponse>(url);
      const sorted = [...res.bookings].sort(
        (a, b) => new Date(a.startAt).getTime() - new Date(b.startAt).getTime()
      );
      setBookings(sorted);
      setCountsByStatus(res.countsByStatus);
    } catch (err) {
      const friendly = getFriendlyErrorMessage(err);
      setError({ message: friendly.message, traceId: friendly.traceId });
    } finally {
      setLoading(false);
    }
  }, [viewMode, selectedDateKey]);

  const loadServices = useCallback(async () => {
    try {
      const res = await merchantFetch<ListServicesResponse>(
        API_ROUTES.MERCHANT_SERVICES
      );
      setServices(res.services);
    } catch {
      // Non-blocking for calendar render
    }
  }, []);

  useEffect(() => {
    void loadBookings();
  }, [loadBookings]);

  useEffect(() => {
    void loadServices();
  }, [loadServices]);

  const weekKeys = useMemo(
    () => getWeekDateKeys(selectedDateKey),
    [selectedDateKey]
  );

  const filteredBookings = useMemo(() => {
    if (statusFilter === "ALL") return bookings;
    return bookings.filter((b) => b.status === statusFilter);
  }, [bookings, statusFilter]);

  const bookingsByDateKey = useMemo(() => {
    const map = new Map<string, BookingListItemDto[]>();
    for (const b of filteredBookings) {
      const key = toLocalDateKey(new Date(b.startAt));
      const arr = map.get(key) ?? [];
      arr.push(b);
      map.set(key, arr);
    }
    return map;
  }, [filteredBookings]);

  const allBookingsByDateKey = useMemo(() => {
    const map = new Map<string, BookingListItemDto[]>();
    for (const b of bookings) {
      const key = toLocalDateKey(new Date(b.startAt));
      const arr = map.get(key) ?? [];
      arr.push(b);
      map.set(key, arr);
    }
    return map;
  }, [bookings]);

  const displayedDayBookings =
    viewMode === "day"
      ? filteredBookings
      : (bookingsByDateKey.get(selectedDateKey) ?? []);

  const rescheduleCount = countsByStatus.RESCHEDULE_REQUESTED ?? 0;

  const handleNavigate = (direction: -1 | 1) => {
    const step = viewMode === "day" ? 1 : 7;
    setSelectedDateKey((prev) => addDaysToDateKey(prev, direction * step));
  };

  return (
    <div className="space-y-4">
      {/* Header + View Switch */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-[22px] font-bold leading-[30px] text-[var(--color-text-primary)]">
          預約行事曆
        </h1>

        <div
          role="tablist"
          aria-label="行事曆視圖切換"
          className="inline-grid grid-cols-2 rounded-xl bg-[var(--color-bg-subtle)] p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "day"}
            onClick={() => setViewMode("day")}
            className={`min-h-[44px] rounded-lg px-4 text-sm font-semibold transition-colors ${
              viewMode === "day"
                ? "bg-white text-[var(--color-primary)] shadow-xs"
                : "text-[var(--color-text-secondary)]"
            }`}
          >
            今日
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "week"}
            onClick={() => setViewMode("week")}
            className={`min-h-[44px] rounded-lg px-4 text-sm font-semibold transition-colors ${
              viewMode === "week"
                ? "bg-white text-[var(--color-primary)] shadow-xs"
                : "text-[var(--color-text-secondary)]"
            }`}
          >
            本週
          </button>
        </div>
      </div>

      {/* Date Navigation Bar */}
      <div className="card-boutique flex items-center justify-between gap-2 p-2.5">
        <button
          type="button"
          onClick={() => handleNavigate(-1)}
          aria-label={viewMode === "day" ? "前一天" : "上一週"}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-[var(--color-text-primary)] hover:bg-[var(--color-bg-subtle)]"
        >
          <ChevronLeft className="h-5 w-5" />
        </button>

        <div className="flex flex-wrap items-center justify-center gap-2">
          <span className="text-sm font-semibold text-[var(--color-text-primary)] tabular-nums sm:text-base">
            {formatDateWithWeekday(selectedDateKey)}
          </span>
          {selectedDateKey !== todayKey ? (
            <button
              type="button"
              onClick={() => setSelectedDateKey(todayKey)}
              className="min-h-[36px] rounded-full bg-[var(--color-primary-soft)] px-3 text-xs font-semibold text-[var(--color-primary)] hover:opacity-90"
            >
              回到今天
            </button>
          ) : null}
        </div>

        <button
          type="button"
          onClick={() => handleNavigate(1)}
          aria-label={viewMode === "day" ? "後一天" : "下一週"}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-[var(--color-text-primary)] hover:bg-[var(--color-bg-subtle)]"
        >
          <ChevronRight className="h-5 w-5" />
        </button>
      </div>

      {/* Status Filter Pills */}
      <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 md:mx-0 md:px-0">
        {FILTER_OPTIONS.map((opt) => {
          const active = statusFilter === opt.value;
          const showBadge =
            opt.value === "RESCHEDULE_REQUESTED" && rescheduleCount > 0;
          return (
            <button
              key={opt.value}
              type="button"
              onClick={() => setStatusFilter(opt.value)}
              className={`inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-full border px-4 text-sm font-medium transition-colors ${
                active
                  ? "border-[var(--color-primary)] bg-[var(--color-primary)] text-white"
                  : "border-[var(--color-border-default)] bg-[var(--color-bg-surface)] text-[var(--color-text-secondary)] hover:border-[var(--color-primary)]/50"
              }`}
            >
              <span>{opt.label}</span>
              {showBadge ? (
                <span
                  className={`inline-flex h-5 min-w-[20px] items-center justify-center rounded-full px-1.5 text-[11px] font-bold tabular-nums ${
                    active
                      ? "bg-white text-[#C2410C]"
                      : "bg-[#EF4444] text-white"
                  }`}
                >
                  {rescheduleCount}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      {/* Week 7-Day Strip (shown in week mode) */}
      {viewMode === "week" ? (
        <div className="card-boutique grid grid-cols-7 gap-1 p-2">
          {weekKeys.map((dayKey) => {
            const d = parseDateKey(dayKey);
            const dayBookings = allBookingsByDateKey.get(dayKey) ?? [];
            const hasReschedule = dayBookings.some(
              (b) => b.status === "RESCHEDULE_REQUESTED"
            );
            const active = dayKey === selectedDateKey;
            const isToday = dayKey === todayKey;
            return (
              <button
                key={dayKey}
                type="button"
                onClick={() => setSelectedDateKey(dayKey)}
                className={`flex min-h-[64px] flex-col items-center justify-center gap-1 rounded-xl py-1.5 transition-colors ${
                  active
                    ? "bg-[var(--color-primary)] text-white"
                    : isToday
                      ? "bg-[var(--color-primary-soft)] text-[var(--color-primary)]"
                      : "hover:bg-[var(--color-bg-subtle)]"
                }`}
              >
                <span className="text-[11px] opacity-80">
                  {WEEKDAY_SHORT[d.getDay()]}
                </span>
                <span className="text-sm font-bold tabular-nums">
                  {d.getDate()}
                </span>
                <span className="flex h-2 items-center gap-0.5">
                  {dayBookings.length > 0 ? (
                    <span
                      className="h-1.5 w-1.5 rounded-full"
                      style={{
                        backgroundColor: hasReschedule
                          ? "#F97316"
                          : active
                            ? "#FFFFFF"
                            : "#B86B5A",
                      }}
                    />
                  ) : null}
                </span>
              </button>
            );
          })}
        </div>
      ) : null}

      {/* Main List / Grid Content */}
      {loading ? (
        <div className="space-y-3" aria-busy="true" aria-label="載入行事曆中">
          {Array.from({ length: 3 }).map((_, idx) => (
            <div key={idx} className="card-boutique h-24 skeleton-warm" />
          ))}
        </div>
      ) : error ? (
        <ErrorRetryCard
          message={error.message}
          traceId={error.traceId}
          onRetry={() => void loadBookings()}
        />
      ) : viewMode === "week" ? (
        <>
          {/* Mobile/Tablet: selected day list */}
          <div className="space-y-2.5 lg:hidden">
            {displayedDayBookings.length === 0 ? (
              <EmptyBookingsCard
                isFiltered={statusFilter !== "ALL"}
                onClearFilter={() => setStatusFilter("ALL")}
                onOpenCreate={() => setShowCreateModal(true)}
              />
            ) : (
              displayedDayBookings.map((booking) => (
                <CalendarCard
                  key={booking.id}
                  booking={booking}
                  onClick={() => setActiveBooking(booking)}
                />
              ))
            )}
          </div>

          {/* Desktop: 7-column week grid */}
          <div className="hidden gap-3 lg:grid lg:grid-cols-7">
            {weekKeys.map((dayKey) => {
              const d = parseDateKey(dayKey);
              const items = bookingsByDateKey.get(dayKey) ?? [];
              const isToday = dayKey === todayKey;
              return (
                <div
                  key={dayKey}
                  className={`card-boutique flex min-h-[280px] flex-col p-2.5 ${
                    isToday ? "border-[var(--color-primary)]" : ""
                  }`}
                >
                  <div className="mb-2 flex items-center justify-between border-b border-[var(--color-border-default)] pb-1.5">
                    <span className="text-xs font-semibold text-[var(--color-text-secondary)]">
                      週{WEEKDAY_SHORT[d.getDay()]}
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-xs font-bold tabular-nums ${
                        isToday
                          ? "bg-[var(--color-primary)] text-white"
                          : "text-[var(--color-text-primary)]"
                      }`}
                    >
                      {d.getMonth() + 1}/{d.getDate()}
                    </span>
                  </div>

                  {items.length === 0 ? (
                    <p className="py-6 text-center text-xs text-[var(--color-text-muted)]">
                      無預約
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {items.map((booking) => {
                        const meta = BOOKING_STATUS_UI_META[booking.status];
                        return (
                          <button
                            key={booking.id}
                            type="button"
                            onClick={() => setActiveBooking(booking)}
                            className="w-full rounded-xl border border-[var(--color-border-default)] bg-[var(--color-bg-canvas)] p-2 text-left transition-colors hover:border-[var(--color-primary)]"
                            style={{
                              borderLeftWidth: "3px",
                              borderLeftColor: meta.borderColor,
                            }}
                          >
                            <p className="text-xs font-bold text-[var(--color-text-primary)] tabular-nums">
                              {formatTimeRange(booking.startAt, booking.endAt)}
                            </p>
                            <p className="mt-0.5 truncate text-xs font-medium text-[var(--color-text-primary)]">
                              {booking.customerDisplayName}
                            </p>
                            <p className="truncate text-[11px] text-[var(--color-text-secondary)]">
                              {booking.serviceName}
                            </p>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </>
      ) : displayedDayBookings.length === 0 ? (
        <EmptyBookingsCard
          isFiltered={statusFilter !== "ALL"}
          onClearFilter={() => setStatusFilter("ALL")}
          onOpenCreate={() => setShowCreateModal(true)}
        />
      ) : (
        <div className="space-y-2.5">
          {displayedDayBookings.map((booking) => (
            <CalendarCard
              key={booking.id}
              booking={booking}
              onClick={() => setActiveBooking(booking)}
            />
          ))}
        </div>
      )}

      {/* Floating Action Button (+) */}
      <button
        type="button"
        onClick={() => setShowCreateModal(true)}
        aria-label="手動新增預約或封鎖時段"
        className="fixed bottom-24 right-4 z-20 flex h-14 w-14 items-center justify-center rounded-full bg-[#B86B5A] text-white shadow-lg transition-transform hover:bg-[#9E5747] active:scale-95 lg:bottom-8 lg:right-8"
      >
        <Plus className="h-6 w-6" />
      </button>

      {/* Modals */}
      <BookingDetailModal
        booking={activeBooking}
        onClose={() => setActiveBooking(null)}
        onUpdated={() => void loadBookings()}
      />

      <CreateScheduleModal
        open={showCreateModal}
        defaultDateKey={selectedDateKey}
        services={services}
        onClose={() => setShowCreateModal(false)}
        onCreated={() => void loadBookings()}
      />
    </div>
  );
}

function EmptyBookingsCard({
  isFiltered,
  onClearFilter,
  onOpenCreate,
}: {
  readonly isFiltered: boolean;
  readonly onClearFilter: () => void;
  readonly onOpenCreate: () => void;
}) {
  return (
    <div className="card-boutique flex flex-col items-center gap-3 px-6 py-10 text-center">
      <Coffee className="h-9 w-9 text-[var(--color-primary)]/70" />
      <p className="text-sm font-semibold text-[var(--color-text-primary)]">
        {isFiltered
          ? "沒有符合此狀態的預約"
          : "今天目前沒有預約，好好享受悠閒時光吧！"}
      </p>
      {isFiltered ? (
        <button
          type="button"
          onClick={onClearFilter}
          className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-[var(--color-border-default)] bg-white px-5 text-sm font-medium text-[var(--color-text-primary)] hover:border-[var(--color-primary)]"
        >
          清除篩選
        </button>
      ) : (
        <button
          type="button"
          onClick={onOpenCreate}
          className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-[var(--color-primary)] bg-[var(--color-primary-soft)] px-5 text-sm font-semibold text-[var(--color-primary)] hover:opacity-90"
        >
          <Plus className="h-4 w-4" />
          手動新增預約
        </button>
      )}
    </div>
  );
}

export default function CalendarPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <div className="h-8 w-36 rounded-lg skeleton-warm" />
          <div className="h-14 w-full rounded-2xl skeleton-warm" />
          <div className="h-24 w-full rounded-2xl skeleton-warm" />
        </div>
      }
    >
      <CalendarPageInner />
    </Suspense>
  );
}
