"use client";

import React, { useCallback, useEffect, useState } from "react";
import { CalendarOff, CopyCheck, Plus, Trash2 } from "lucide-react";
import {
  API_ROUTES,
  type BlockedSlotDto,
  type BusinessHourDto,
  type BusinessHoursResponse,
  type CreateBlockedSlotRequest,
  type CreateBlockedSlotResponse,
  type DayOfWeek,
  type DeleteBlockedSlotResponse,
  type ListBlockedSlotsResponse,
  type SlotIntervalMinutes,
  type UpdateBusinessHoursRequest,
} from "@contracts/api";
import {
  combineDateAndTimeToIso,
  formatShortDateWithWeekday,
  formatTimeRange,
  getFriendlyErrorMessage,
  merchantFetch,
  toLocalDateKey,
} from "./apiClient";
import {
  ErrorRetryCard,
  MerchantModal,
  MerchantSwitch,
  Spinner,
  useToast,
} from "./MerchantUi";

const DAY_ORDER: ReadonlyArray<{
  readonly dayOfWeek: DayOfWeek;
  readonly label: string;
}> = [
  { dayOfWeek: 1, label: "週一" },
  { dayOfWeek: 2, label: "週二" },
  { dayOfWeek: 3, label: "週三" },
  { dayOfWeek: 4, label: "週四" },
  { dayOfWeek: 5, label: "週五" },
  { dayOfWeek: 6, label: "週六" },
  { dayOfWeek: 0, label: "週日" },
];

function createDefaultHours(): ReadonlyArray<BusinessHourDto> {
  return DAY_ORDER.map(({ dayOfWeek }) => ({
    dayOfWeek,
    isClosed: dayOfWeek === 0,
    openTime: "10:00",
    closeTime: "20:00",
    slotIntervalMinutes: 30,
  }));
}

export function SettingsHoursTab() {
  const { showToast } = useToast();
  const [hours, setHours] = useState<ReadonlyArray<BusinessHourDto>>(
    createDefaultHours()
  );
  const [blockedSlots, setBlockedSlots] = useState<ReadonlyArray<BlockedSlotDto>>(
    []
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{
    readonly message: string;
    readonly traceId: string | null;
  } | null>(null);

  const [savingHours, setSavingHours] = useState(false);
  const [hourErrors, setHourErrors] = useState<Record<number, string>>({});

  // Blocked slot modal
  const [blockModalOpen, setBlockModalOpen] = useState(false);
  const [blockDate, setBlockDate] = useState(() => toLocalDateKey(new Date()));
  const [allDay, setAllDay] = useState(true);
  const [blockStartTime, setBlockStartTime] = useState("10:00");
  const [blockEndTime, setBlockEndTime] = useState("18:00");
  const [blockReason, setBlockReason] = useState("");
  const [blockTimeError, setBlockTimeError] = useState<string | null>(null);
  const [savingBlock, setSavingBlock] = useState(false);
  const [deletingSlotId, setDeletingSlotId] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const now = new Date();
      const from = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate()
      ).toISOString();
      const to = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() + 90
      ).toISOString();

      const [hoursRes, slotsRes] = await Promise.all([
        merchantFetch<BusinessHoursResponse>(API_ROUTES.MERCHANT_BUSINESS_HOURS),
        merchantFetch<ListBlockedSlotsResponse>(
          `${API_ROUTES.MERCHANT_BLOCKED_SLOTS}?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`
        ),
      ]);

      const byDay = new Map<DayOfWeek, BusinessHourDto>();
      for (const h of hoursRes.hours) {
        byDay.set(h.dayOfWeek, h);
      }

      const normalized = DAY_ORDER.map(
        ({ dayOfWeek }) =>
          byDay.get(dayOfWeek) ?? {
            dayOfWeek,
            isClosed: dayOfWeek === 0,
            openTime: "10:00",
            closeTime: "20:00",
            slotIntervalMinutes: 30 as SlotIntervalMinutes,
          }
      );

      setHours(normalized);
      setBlockedSlots(
        [...slotsRes.slots].sort(
          (a, b) => new Date(a.startAt).getTime() - new Date(b.startAt).getTime()
        )
      );
    } catch (err) {
      const friendly = getFriendlyErrorMessage(err);
      setError({ message: friendly.message, traceId: friendly.traceId });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const updateHourRow = (
    dayOfWeek: DayOfWeek,
    patch: Partial<BusinessHourDto>
  ) => {
    setHours((prev) =>
      prev.map((row) => {
        if (row.dayOfWeek !== dayOfWeek) return row;
        const next = { ...row, ...patch };
        setHourErrors((prevErr) => {
          const copy = { ...prevErr };
          if (!next.isClosed && next.closeTime <= next.openTime) {
            copy[dayOfWeek] = "結束時間必須晚於開始時間";
          } else {
            delete copy[dayOfWeek];
          }
          return copy;
        });
        return next;
      })
    );
  };

  const handleApplyToWeekdays = () => {
    const monday = hours.find((h) => h.dayOfWeek === 1);
    if (!monday) return;
    setHours((prev) =>
      prev.map((row) =>
        row.dayOfWeek >= 1 && row.dayOfWeek <= 5
          ? {
              ...row,
              isClosed: monday.isClosed,
              openTime: monday.openTime,
              closeTime: monday.closeTime,
              slotIntervalMinutes: monday.slotIntervalMinutes,
            }
          : row
      )
    );
    setHourErrors((prev) => {
      const next = { ...prev };
      for (const d of [1, 2, 3, 4, 5]) {
        if (!monday.isClosed && monday.closeTime <= monday.openTime) {
          next[d] = "結束時間必須晚於開始時間";
        } else {
          delete next[d];
        }
      }
      return next;
    });
    showToast("已將週一設定套用至週一～週五", "info");
  };

  const handleSaveHours = async () => {
    if (savingHours) return;
    const errors: Record<number, string> = {};
    for (const h of hours) {
      if (!h.isClosed && h.closeTime <= h.openTime) {
        errors[h.dayOfWeek] = "結束時間必須晚於開始時間";
      }
    }
    setHourErrors(errors);
    if (Object.keys(errors).length > 0) {
      showToast("請先修正結束時間晚於開始時間", "error");
      return;
    }

    setSavingHours(true);
    try {
      const payload: UpdateBusinessHoursRequest = { hours };
      await merchantFetch<BusinessHoursResponse>(
        API_ROUTES.MERCHANT_BUSINESS_HOURS,
        {
          method: "PUT",
          body: JSON.stringify(payload),
        }
      );
      showToast("已儲存每週營業時間", "success");
    } catch (err) {
      const friendly = getFriendlyErrorMessage(err);
      showToast(friendly.message, "error", friendly.traceId);
    } finally {
      setSavingHours(false);
    }
  };

  const handleCreateBlockedSlot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingBlock) return;
    setBlockTimeError(null);

    if (!allDay && blockEndTime <= blockStartTime) {
      setBlockTimeError("結束時間必須晚於開始時間");
      return;
    }

    setSavingBlock(true);
    try {
      const startIso = allDay
        ? combineDateAndTimeToIso(blockDate, "00:00")
        : combineDateAndTimeToIso(blockDate, blockStartTime);
      const endIso = allDay
        ? combineDateAndTimeToIso(blockDate, "23:59")
        : combineDateAndTimeToIso(blockDate, blockEndTime);

      const payload: CreateBlockedSlotRequest = {
        startAt: startIso,
        endAt: endIso,
        reason: blockReason.trim() || (allDay ? "全天公休" : "特定封鎖時段"),
      };
      const res = await merchantFetch<CreateBlockedSlotResponse>(
        API_ROUTES.MERCHANT_BLOCKED_SLOTS,
        {
          method: "POST",
          body: JSON.stringify(payload),
        }
      );
      setBlockedSlots((prev) =>
        [...prev, res.slot].sort(
          (a, b) => new Date(a.startAt).getTime() - new Date(b.startAt).getTime()
        )
      );
      setBlockModalOpen(false);
      setBlockReason("");
      showToast(
        res.overlappingBookingsCount > 0
          ? `已新增公休（提醒：此時段已有 ${res.overlappingBookingsCount} 筆既有預約）`
          : "已新增特定公休 / 封鎖時段",
        "success"
      );
    } catch (err) {
      const friendly = getFriendlyErrorMessage(err);
      showToast(friendly.message, "error", friendly.traceId);
    } finally {
      setSavingBlock(false);
    }
  };

  const handleDeleteBlockedSlot = async (slotId: string) => {
    if (deletingSlotId) return;
    setDeletingSlotId(slotId);
    try {
      const url = API_ROUTES.MERCHANT_BLOCKED_SLOT_DETAIL.replace(
        "[slotId]",
        encodeURIComponent(slotId)
      );
      await merchantFetch<DeleteBlockedSlotResponse>(url, { method: "DELETE" });
      setBlockedSlots((prev) => prev.filter((s) => s.id !== slotId));
      showToast("已移除該公休時段", "success");
    } catch (err) {
      const friendly = getFriendlyErrorMessage(err);
      showToast(friendly.message, "error", friendly.traceId);
    } finally {
      setDeletingSlotId(null);
    }
  };

  if (loading) {
    return (
      <div className="space-y-3" aria-busy="true">
        <div className="card-boutique h-64 skeleton-warm" />
        <div className="card-boutique h-36 skeleton-warm" />
      </div>
    );
  }

  if (error) {
    return (
      <ErrorRetryCard
        message={error.message}
        traceId={error.traceId}
        onRetry={() => void loadData()}
      />
    );
  }

  return (
    <div className="space-y-6">
      {/* Weekly Business Hours */}
      <section className="card-boutique space-y-4 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-[16px] font-semibold text-[var(--color-text-primary)]">
              每週固定營業時間
            </h2>
            <p className="text-xs text-[var(--color-text-secondary)]">
              設定每週開放預約的時段與區間
            </p>
          </div>
          <button
            type="button"
            onClick={handleApplyToWeekdays}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[var(--color-border-default)] bg-[var(--color-bg-canvas)] px-3.5 text-xs font-semibold text-[var(--color-primary)] hover:border-[var(--color-primary)]"
          >
            <CopyCheck className="h-4 w-4" />
            套用至所有平日
          </button>
        </div>

        <div className="divide-y divide-[var(--color-border-default)]">
          {DAY_ORDER.map(({ dayOfWeek, label }) => {
            const row = hours.find((h) => h.dayOfWeek === dayOfWeek);
            if (!row) return null;
            const rowErr = hourErrors[dayOfWeek];

            return (
              <div key={dayOfWeek} className="py-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <span className="w-10 text-sm font-semibold text-[var(--color-text-primary)]">
                      {label}
                    </span>
                    <MerchantSwitch
                      checked={!row.isClosed}
                      label={`${label} 營業開關`}
                      onChange={(isOpen) =>
                        updateHourRow(dayOfWeek, { isClosed: !isOpen })
                      }
                    />
                    <span className="text-xs font-medium text-[var(--color-text-secondary)]">
                      {row.isClosed ? "公休" : "營業"}
                    </span>
                  </div>

                  {!row.isClosed ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="time"
                        aria-label={`${label} 開始時間`}
                        value={row.openTime}
                        onChange={(e) =>
                          updateHourRow(dayOfWeek, { openTime: e.target.value })
                        }
                        className="min-h-[44px] rounded-xl border border-[var(--color-border-default)] bg-white px-2.5 text-sm tabular-nums"
                      />
                      <span className="text-xs text-[var(--color-text-muted)]">
                        至
                      </span>
                      <input
                        type="time"
                        aria-label={`${label} 結束時間`}
                        value={row.closeTime}
                        onChange={(e) =>
                          updateHourRow(dayOfWeek, { closeTime: e.target.value })
                        }
                        className="min-h-[44px] rounded-xl border border-[var(--color-border-default)] bg-white px-2.5 text-sm tabular-nums"
                      />
                    </div>
                  ) : null}
                </div>
                {rowErr ? (
                  <p className="mt-1.5 text-xs font-medium text-[#DC2626]">
                    {rowErr}
                  </p>
                ) : null}
              </div>
            );
          })}
        </div>

        <button
          type="button"
          disabled={savingHours}
          onClick={() => void handleSaveHours()}
          className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-[#B86B5A] text-sm font-semibold text-white hover:bg-[#9E5747] disabled:opacity-60 sm:w-auto sm:px-6"
        >
          {savingHours ? <Spinner /> : null}
          {savingHours ? "儲存中..." : "儲存營業時間"}
        </button>
      </section>

      {/* Specific Closed Dates / Blocked Slots */}
      <section className="card-boutique space-y-4 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-[16px] font-semibold text-[var(--color-text-primary)]">
              特定公休 / 封鎖時段
            </h2>
            <p className="text-xs text-[var(--color-text-secondary)]">
              連假公休、外出進修或個人排休，AI 與線上預約將自動避開
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setBlockTimeError(null);
              setBlockModalOpen(true);
            }}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-[var(--color-primary-soft)] px-4 text-sm font-semibold text-[var(--color-primary)] hover:opacity-90"
          >
            <Plus className="h-4 w-4" />
            新增公休/封鎖
          </button>
        </div>

        {blockedSlots.length === 0 ? (
          <div className="flex flex-col items-center gap-2 rounded-xl bg-[var(--color-bg-canvas)] py-6 text-center">
            <CalendarOff className="h-6 w-6 text-[var(--color-text-muted)]" />
            <p className="text-sm text-[var(--color-text-secondary)]">
              目前沒有設定特定公休日
            </p>
          </div>
        ) : (
          <ul className="space-y-2">
            {blockedSlots.map((slot) => (
              <li
                key={slot.id}
                className="flex items-center justify-between gap-3 rounded-xl border border-[var(--color-border-default)] bg-[var(--color-bg-canvas)] px-3.5 py-2.5"
              >
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-[var(--color-text-primary)] tabular-nums">
                    {formatShortDateWithWeekday(slot.startAt)}{" "}
                    <span className="font-normal text-[var(--color-text-secondary)]">
                      {formatTimeRange(slot.startAt, slot.endAt)}
                    </span>
                  </p>
                  {slot.reason ? (
                    <p className="truncate text-xs text-[var(--color-text-secondary)]">
                      {slot.reason}
                    </p>
                  ) : null}
                </div>
                <button
                  type="button"
                  disabled={deletingSlotId === slot.id}
                  onClick={() => void handleDeleteBlockedSlot(slot.id)}
                  aria-label="刪除公休時段"
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-[var(--color-text-secondary)] hover:bg-[#FEF2F2] hover:text-[#DC2626] disabled:opacity-50"
                >
                  {deletingSlotId === slot.id ? (
                    <Spinner />
                  ) : (
                    <Trash2 className="h-4 w-4" />
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Add Blocked Slot Modal */}
      <MerchantModal
        open={blockModalOpen}
        onClose={() => setBlockModalOpen(false)}
        title="新增特定公休 / 封鎖時段"
      >
        <form
          onSubmit={(e) => void handleCreateBlockedSlot(e)}
          className="space-y-4"
        >
          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--color-text-secondary)]">
              日期 *
            </label>
            <input
              type="date"
              required
              value={blockDate}
              onChange={(e) => setBlockDate(e.target.value)}
              className="min-h-[44px] w-full rounded-xl border border-[var(--color-border-default)] bg-white px-3 text-sm tabular-nums"
            />
          </div>

          <label className="flex min-h-[44px] cursor-pointer items-center justify-between rounded-xl border border-[var(--color-border-default)] px-3.5 text-sm">
            <span className="font-medium text-[var(--color-text-primary)]">
              全天公休
            </span>
            <input
              type="checkbox"
              checked={allDay}
              onChange={(e) => {
                setAllDay(e.target.checked);
                setBlockTimeError(null);
              }}
              className="h-4 w-4 accent-[#B86B5A]"
            />
          </label>

          {!allDay ? (
            <div className="space-y-1.5">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--color-text-secondary)]">
                    開始時間 *
                  </label>
                  <input
                    type="time"
                    value={blockStartTime}
                    onChange={(e) => {
                      setBlockStartTime(e.target.value);
                      setBlockTimeError(null);
                    }}
                    className="min-h-[44px] w-full rounded-xl border border-[var(--color-border-default)] bg-white px-3 text-sm tabular-nums"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--color-text-secondary)]">
                    結束時間 *
                  </label>
                  <input
                    type="time"
                    value={blockEndTime}
                    onChange={(e) => {
                      setBlockEndTime(e.target.value);
                      setBlockTimeError(null);
                    }}
                    className="min-h-[44px] w-full rounded-xl border border-[var(--color-border-default)] bg-white px-3 text-sm tabular-nums"
                  />
                </div>
              </div>
              {blockTimeError ? (
                <p className="text-xs font-medium text-[#DC2626]">
                  {blockTimeError}
                </p>
              ) : null}
            </div>
          ) : null}

          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--color-text-secondary)]">
              公休 / 封鎖說明（選填）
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

          <button
            type="submit"
            disabled={savingBlock}
            className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-[#B86B5A] text-sm font-semibold text-white hover:bg-[#9E5747] disabled:opacity-60"
          >
            {savingBlock ? <Spinner /> : null}
            {savingBlock ? "新增中..." : "確認新增公休"}
          </button>
        </form>
      </MerchantModal>
    </div>
  );
}
