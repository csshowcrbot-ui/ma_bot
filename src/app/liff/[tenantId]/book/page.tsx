"use client";

import React, {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useParams, useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  Calendar,
  CalendarX2,
  Check,
  CheckCircle2,
  ChevronLeft,
  Clock,
  CreditCard,
  RefreshCw,
  Sparkles,
  Store,
} from "lucide-react";
import {
  VALIDATION_CONSTANTS,
  type ApiResponse,
  type AvailableSlotDto,
  type CreateLiffBookingRequest,
  type CreateLiffBookingResponse,
  type LiffAvailabilityResponse,
  type LiffServicesResponse,
  type ServiceDto,
  type TenantPublicDto,
} from "@contracts/api";
import { Button } from "@/components/ui/Button";
import { BookingStatusBadge } from "@/components/ui/StatusBadge";
import { ServiceCardSkeleton, SlotGridSkeleton } from "@/components/ui/Skeleton";
import { ToastContainer, useToast } from "@/components/ui/Toast";
import {
  formatTwd,
  generateUuidV4,
  normalizeTwPhone,
  validateCustomerNote,
  validateDisplayName,
  validateTwPhone,
} from "@/components/ui/validation";

interface LiffProfile {
  readonly displayName?: string;
}

interface LiffGlobal {
  readonly isInClient?: () => boolean;
  readonly isLoggedIn?: () => boolean;
  readonly getIDToken?: () => string | null;
  readonly getProfile?: () => Promise<LiffProfile>;
  readonly closeWindow?: () => void;
}

declare global {
  interface Window {
    liff?: LiffGlobal;
  }
}

interface DateOption {
  readonly isoDate: string; // YYYY-MM-DD
  readonly monthDay: string; // M/D
  readonly weekdayLabel: string; // 日..六
  readonly isToday: boolean;
}

const WEEKDAY_LABELS = ["日", "一", "二", "三", "四", "五", "六"] as const;
const TAIPEI_TIMEZONE = "Asia/Taipei";

function formatDateInTimezone(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);

  const year = parts.find((p) => p.type === "year")?.value ?? "2026";
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  const day = parts.find((p) => p.type === "day")?.value ?? "01";
  return `${year}-${month}-${day}`;
}

function buildNext30Days(timeZone: string): ReadonlyArray<DateOption> {
  const result: DateOption[] = [];
  const todayIso = formatDateInTimezone(new Date(), timeZone);
  const [yStr, mStr, dStr] = todayIso.split("-");
  const baseUtc = new Date(
    Date.UTC(Number(yStr), Number(mStr) - 1, Number(dStr), 12, 0, 0),
  );

  for (let offset = 0; offset < 30; offset += 1) {
    const d = new Date(baseUtc.getTime() + offset * 86_400_000);
    const isoDate = formatDateInTimezone(d, timeZone);
    const [, mm, dd] = isoDate.split("-");
    const weekdayIdx = d.getUTCDay();
    result.push({
      isoDate,
      monthDay: `${Number(mm)}/${Number(dd)}`,
      weekdayLabel: WEEKDAY_LABELS[weekdayIdx] ?? "",
      isToday: offset === 0,
    });
  }
  return result;
}

function formatIsoTimeRange(
  startIso: string,
  endIso: string,
  timeZone: string,
): { readonly dateLabel: string; readonly timeRange: string } {
  const start = new Date(startIso);
  const end = new Date(endIso);

  const dateFmt = new Intl.DateTimeFormat("zh-TW", {
    timeZone,
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
  });
  const timeFmt = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

  return {
    dateLabel: dateFmt.format(start),
    timeRange: `${timeFmt.format(start)}–${timeFmt.format(end)}`,
  };
}

function formatReadableDate(isoDate: string): string {
  const [y, m, d] = isoDate.split("-");
  if (!y || !m || !d) return isoDate;
  const dateObj = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d), 12));
  const weekday = WEEKDAY_LABELS[dateObj.getUTCDay()] ?? "";
  return `${Number(m)}/${Number(d)} (${weekday})`;
}

type BookingStep = 1 | 2 | 3;

interface FormFieldErrors {
  readonly displayName?: string | null;
  readonly phone?: string | null;
  readonly customerNote?: string | null;
}

function LiffBookingContent() {
  const params = useParams<{ tenantId: string }>();
  const searchParams = useSearchParams();
  const tenantId = typeof params.tenantId === "string" ? params.tenantId : "";

  const { toasts, showToast, dismissToast } = useToast();

  // Step & tenant/services state
  const [step, setStep] = useState<BookingStep>(1);
  const [tenant, setTenant] = useState<TenantPublicDto | null>(null);
  const [mainServices, setMainServices] = useState<ReadonlyArray<ServiceDto>>(
    [],
  );
  const [addonServices, setAddonServices] = useState<ReadonlyArray<ServiceDto>>(
    [],
  );
  const [servicesLoading, setServicesLoading] = useState(true);
  const [servicesError, setServicesError] = useState<{
    readonly message: string;
    readonly traceId?: string;
  } | null>(null);

  // Selection state (Step 1)
  const [selectedMainServiceId, setSelectedMainServiceId] =
    useState<string>("");
  const [selectedAddonIds, setSelectedAddonIds] = useState<
    ReadonlyArray<string>
  >([]);
  const [selectedDate, setSelectedDate] = useState<string>(() => {
    const queryDate = searchParams.get("date");
    if (queryDate && VALIDATION_CONSTANTS.DATE_YYYY_MM_DD_REGEX.test(queryDate)) {
      return queryDate;
    }
    return formatDateInTimezone(new Date(), TAIPEI_TIMEZONE);
  });
  const [selectedSlot, setSelectedSlot] = useState<AvailableSlotDto | null>(
    null,
  );

  // Availability state
  const [availability, setAvailability] =
    useState<LiffAvailabilityResponse | null>(null);
  const [availabilityLoading, setAvailabilityLoading] = useState(false);
  const [availabilityError, setAvailabilityError] = useState<string | null>(
    null,
  );
  const [availabilityReloadTick, setAvailabilityReloadTick] = useState(0);

  // Contact form state (Step 2)
  const [displayName, setDisplayName] = useState("");
  const [phone, setPhone] = useState("");
  const [customerNote, setCustomerNote] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FormFieldErrors>({});
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() =>
    generateUuidV4(),
  );
  const [isSubmitting, setIsSubmitting] = useState(false);
  const isSubmittingRef = useRef(false);

  // Conflict modal & auth error state
  const [conflictModalOpen, setConflictModalOpen] = useState(false);
  const [liffAuthError, setLiffAuthError] = useState<string | null>(null);

  // Completed booking (Step 3)
  const [completedBooking, setCompletedBooking] =
    useState<CreateLiffBookingResponse | null>(null);

  // Refs for error scroll & focus
  const displayNameInputRef = useRef<HTMLInputElement>(null);
  const phoneInputRef = useRef<HTMLInputElement>(null);
  const noteTextareaRef = useRef<HTMLTextAreaElement>(null);

  const timezone = tenant?.timezone ?? TAIPEI_TIMEZONE;
  const dateOptions = useMemo(() => buildNext30Days(timezone), [timezone]);

  const selectedMainService = useMemo(
    () => mainServices.find((s) => s.id === selectedMainServiceId) ?? null,
    [mainServices, selectedMainServiceId],
  );

  const selectedAddons = useMemo(
    () => addonServices.filter((s) => selectedAddonIds.includes(s.id)),
    [addonServices, selectedAddonIds],
  );

  const totalPriceTwd = useMemo(() => {
    const base = selectedMainService?.priceTwd ?? 0;
    const addonsSum = selectedAddons.reduce((sum, item) => sum + item.priceTwd, 0);
    return base + addonsSum;
  }, [selectedMainService, selectedAddons]);

  const totalDurationMinutes = useMemo(() => {
    const base = selectedMainService?.durationMinutes ?? 0;
    const addonsSum = selectedAddons.reduce(
      (sum, item) => sum + item.durationMinutes,
      0,
    );
    return base + addonsSum;
  }, [selectedMainService, selectedAddons]);

  // Attempt to prefill display name from LIFF SDK if running inside LINE
  useEffect(() => {
    let active = true;
    const loadLiffProfile = async () => {
      try {
        if (typeof window !== "undefined" && window.liff?.getProfile) {
          const profile = await window.liff.getProfile();
          if (active && profile.displayName) {
            setDisplayName((prev) => (prev ? prev : profile.displayName ?? ""));
          }
        }
      } catch {
        // Fallback silently; user can type their display name manually
      }
    };
    void loadLiffProfile();
    return () => {
      active = false;
    };
  }, []);

  // Load tenant & services
  const fetchServices = useCallback(async () => {
    if (!tenantId) return;
    setServicesLoading(true);
    setServicesError(null);

    try {
      const response = await fetch(
        `/api/liff/${encodeURIComponent(tenantId)}/services`,
        {
          method: "GET",
          headers: { Accept: "application/json" },
          cache: "no-store",
        },
      );
      const body = (await response.json()) as ApiResponse<LiffServicesResponse>;

      if (!response.ok || !body.ok) {
        const message = !body.ok
          ? body.error.message || "無法載入店家服務清單，請稍後再試"
          : "無法載入店家服務清單，請稍後再試";
        setServicesError({
          message,
          traceId: body.meta?.traceId,
        });
        return;
      }

      setTenant(body.data.tenant);
      setMainServices(body.data.mainServices);
      setAddonServices(body.data.addonServices);

      // Query string pre-selection (serviceId / serviceIds)
      const queryServiceId = searchParams.get("serviceId");
      const queryServiceIdsRaw = searchParams.get("serviceIds");
      const candidateIds = [
        ...(queryServiceId ? [queryServiceId] : []),
        ...(queryServiceIdsRaw
          ? queryServiceIdsRaw
              .split(",")
              .map((id) => id.trim())
              .filter(Boolean)
          : []),
      ];

      const matchedMain = body.data.mainServices.find((s) =>
        candidateIds.includes(s.id),
      );
      if (matchedMain) {
        setSelectedMainServiceId(matchedMain.id);
      }

      const matchedAddons = body.data.addonServices
        .filter((s) => candidateIds.includes(s.id))
        .map((s) => s.id);
      if (matchedAddons.length > 0) {
        setSelectedAddonIds(matchedAddons);
      }
    } catch {
      setServicesError({
        message: "連線異常，無法載入服務項目，請檢查網路後再試一次",
      });
    } finally {
      setServicesLoading(false);
    }
  }, [tenantId, searchParams]);

  useEffect(() => {
    void fetchServices();
  }, [fetchServices]);

  // Load availability whenever main service, add-ons, or selectedDate changes
  useEffect(() => {
    if (!tenantId || !selectedMainServiceId || !selectedDate) {
      setAvailability(null);
      setAvailabilityError(null);
      return;
    }

    const controller = new AbortController();
    const loadAvailability = async () => {
      setAvailabilityLoading(true);
      setAvailabilityError(null);

      try {
        const query = new URLSearchParams({
          serviceId: selectedMainServiceId,
          date: selectedDate,
        });
        if (selectedAddonIds.length > 0) {
          query.set("addonServiceIds", selectedAddonIds.join(","));
        }

        const response = await fetch(
          `/api/liff/${encodeURIComponent(tenantId)}/availability?${query.toString()}`,
          {
            method: "GET",
            headers: { Accept: "application/json" },
            cache: "no-store",
            signal: controller.signal,
          },
        );
        const body =
          (await response.json()) as ApiResponse<LiffAvailabilityResponse>;

        if (!response.ok || !body.ok) {
          setAvailability(null);
          setAvailabilityError("目前無法查詢可用時段，請點擊重試");
          return;
        }

        setAvailability(body.data);
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") {
          return;
        }
        setAvailability(null);
        setAvailabilityError("連線異常，無法載入可用時段，請檢查網路後再試一次");
      } finally {
        if (!controller.signal.aborted) {
          setAvailabilityLoading(false);
        }
      }
    };

    void loadAvailability();
    return () => {
      controller.abort();
    };
  }, [
    tenantId,
    selectedMainServiceId,
    selectedAddonIds,
    selectedDate,
    availabilityReloadTick,
  ]);

  const handleSelectMainService = (serviceId: string) => {
    setSelectedMainServiceId(serviceId);
    setSelectedSlot(null);
    setIdempotencyKey(generateUuidV4());
  };

  const handleToggleAddon = (addonId: string) => {
    setSelectedAddonIds((prev) =>
      prev.includes(addonId)
        ? prev.filter((id) => id !== addonId)
        : [...prev, addonId],
    );
    setSelectedSlot(null);
    setIdempotencyKey(generateUuidV4());
  };

  const handleSelectDate = (isoDate: string) => {
    if (isoDate === selectedDate) return;
    setSelectedDate(isoDate);
    setSelectedSlot(null);
    setIdempotencyKey(generateUuidV4());
  };

  const handleSelectSlot = (slot: AvailableSlotDto) => {
    setSelectedSlot(slot);
    setIdempotencyKey(generateUuidV4());
  };

  const handleGoToStep2 = () => {
    if (!selectedMainService || !selectedSlot) return;
    setLiffAuthError(null);
    setStep(2);
    if (typeof window !== "undefined") {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  };

  const handleBackToStep1 = () => {
    setStep(1);
    if (typeof window !== "undefined") {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  };

  // Field blur validators
  const handleDisplayNameBlur = () => {
    const res = validateDisplayName(displayName);
    setDisplayName(res.normalized);
    setFieldErrors((prev) => ({ ...prev, displayName: res.error }));
  };

  const handlePhoneBlur = () => {
    const normalized = normalizeTwPhone(phone);
    setPhone(normalized);
    const res = validateTwPhone(normalized, true);
    setFieldErrors((prev) => ({ ...prev, phone: res.error }));
  };

  const handleNoteBlur = () => {
    const res = validateCustomerNote(customerNote);
    setFieldErrors((prev) => ({ ...prev, customerNote: res.error }));
  };

  const handleConflictReselect = () => {
    setConflictModalOpen(false);
    setSelectedSlot(null);
    setIdempotencyKey(generateUuidV4());
    setStep(1);
    setAvailabilityReloadTick((prev) => prev + 1);
    if (typeof window !== "undefined") {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  };

  const resolveLiffIdToken = (): string | null => {
    if (typeof window !== "undefined" && window.liff?.getIDToken) {
      const sdkToken = window.liff.getIDToken();
      if (sdkToken) return sdkToken;
    }
    const queryToken = searchParams.get("idToken");
    if (queryToken) return queryToken;
    // Allow demo preview environments to proceed with a demo token if backend supports it
    return "demo-liff-token";
  };

  const handleSubmitBooking = async (event: React.FormEvent) => {
    event.preventDefault();

    // Synchronous double-submit prevention
    if (isSubmittingRef.current || isSubmitting) {
      return;
    }
    if (!selectedMainService || !selectedSlot) {
      setStep(1);
      return;
    }

    const nameCheck = validateDisplayName(displayName);
    const phoneCheck = validateTwPhone(phone, true);
    const noteCheck = validateCustomerNote(customerNote);

    setDisplayName(nameCheck.normalized);
    setPhone(phoneCheck.normalized);

    const nextErrors: FormFieldErrors = {
      displayName: nameCheck.error,
      phone: phoneCheck.error,
      customerNote: noteCheck.error,
    };
    setFieldErrors(nextErrors);

    if (!nameCheck.valid) {
      displayNameInputRef.current?.focus();
      displayNameInputRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
      return;
    }
    if (!phoneCheck.valid) {
      phoneInputRef.current?.focus();
      phoneInputRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
      return;
    }
    if (!noteCheck.valid) {
      noteTextareaRef.current?.focus();
      noteTextareaRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
      return;
    }

    isSubmittingRef.current = true;
    setIsSubmitting(true);
    setLiffAuthError(null);

    try {
      const token = resolveLiffIdToken();
      const payload: CreateLiffBookingRequest = {
        serviceId: selectedMainService.id,
        addonServiceIds:
          selectedAddonIds.length > 0 ? selectedAddonIds : undefined,
        startAt: selectedSlot.startAt,
        displayName: nameCheck.normalized,
        phone: phoneCheck.normalized,
        customerNote: noteCheck.normalized || undefined,
        idempotencyKey,
      };

      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        Accept: "application/json",
        "Idempotency-Key": idempotencyKey,
      };
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }

      const response = await fetch(
        `/api/liff/${encodeURIComponent(tenantId)}/bookings`,
        {
          method: "POST",
          headers,
          body: JSON.stringify(payload),
        },
      );

      const body =
        (await response.json()) as ApiResponse<CreateLiffBookingResponse>;

      if (response.status === 409 || (!body.ok && body.error.code === "BOOKING_SLOT_CONFLICT")) {
        setConflictModalOpen(true);
        return;
      }

      if (response.status === 401 || (!body.ok && body.error.code === "UNAUTHORIZED")) {
        setLiffAuthError("請透過 LINE 官方帳號對話內的連結開啟預約頁");
        showToast("請透過 LINE 官方帳號對話內的連結開啟預約頁", "error", {
          traceId: body.meta?.traceId,
        });
        return;
      }

      if (!response.ok || !body.ok) {
        const message = !body.ok
          ? body.error.code === "VALIDATION_ERROR"
            ? body.error.message || "請確認輸入資料格式是否正確"
            : "連線異常，請檢查網路後再試一次"
          : "連線異常，請檢查網路後再試一次";
        showToast(message, "error", {
          traceId: body.meta?.traceId,
        });
        return;
      }

      setCompletedBooking(body.data);
      setStep(3);
      if (typeof window !== "undefined") {
        window.scrollTo({ top: 0, behavior: "smooth" });
      }
    } catch {
      showToast("連線異常，請檢查網路後再試一次", "error");
    } finally {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleCloseToLine = () => {
    if (
      typeof window !== "undefined" &&
      window.liff?.isInClient?.() &&
      window.liff?.closeWindow
    ) {
      window.liff.closeWindow();
      return;
    }
    showToast("請關閉此視窗即可返回 LINE 聊天室", "info");
  };

  const selectedSlotFormatted = useMemo(() => {
    if (!selectedSlot) return null;
    return formatIsoTimeRange(
      selectedSlot.startAt,
      selectedSlot.endAt,
      timezone,
    );
  }, [selectedSlot, timezone]);

  const completedSlotFormatted = useMemo(() => {
    if (!completedBooking) return null;
    return formatIsoTimeRange(
      completedBooking.startAt,
      completedBooking.endAt,
      timezone,
    );
  }, [completedBooking, timezone]);

  const noteCount = customerNote.length;
  const noteMax = VALIDATION_CONSTANTS.CUSTOMER_NOTE_MAX_LENGTH;

  return (
    <div className="min-h-dvh bg-[var(--color-bg-canvas)] text-[var(--color-text-primary)]">
      <ToastContainer toasts={toasts} onDismiss={dismissToast} />

      {/* Compact LIFF Header with 2-step progress indicator (No extra navigation bar) */}
      <header className="sticky top-0 z-30 border-b border-[var(--color-border-default)] bg-[var(--color-bg-surface)]/95 backdrop-blur-sm">
        <div className="mx-auto max-w-lg px-4 py-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--color-primary-soft)] text-[var(--color-primary)]">
                <Sparkles className="h-4 w-4" aria-hidden="true" />
              </div>
              <h1 className="truncate text-base font-semibold leading-6 text-[var(--color-text-primary)]">
                {tenant?.name ?? "線上快速預約"}
              </h1>
            </div>
            <span className="shrink-0 rounded-full bg-[var(--color-bg-subtle)] px-2.5 py-0.5 text-xs font-medium text-[var(--color-text-secondary)]">
              24H 線上預約
            </span>
          </div>

          {step !== 3 ? (
            <nav aria-label="預約步驟" className="mt-3">
              <ol className="grid grid-cols-2 gap-2">
                <li
                  aria-current={step === 1 ? "step" : undefined}
                  className={[
                    "flex items-center gap-2 rounded-[10px] px-3 py-1.5 text-xs font-medium transition-colors",
                    step === 1
                      ? "bg-[var(--color-primary-soft)] text-[var(--color-primary)]"
                      : "bg-[var(--color-bg-subtle)] text-[var(--color-text-secondary)]",
                  ].join(" ")}
                >
                  <span
                    className={[
                      "flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold tabular-nums",
                      step === 1
                        ? "bg-[var(--color-primary)] text-white"
                        : "bg-[#15803D] text-white",
                    ].join(" ")}
                  >
                    {step > 1 ? (
                      <Check className="h-3 w-3" aria-hidden="true" />
                    ) : (
                      "1"
                    )}
                  </span>
                  <span className="truncate">1. 選服務與時段</span>
                </li>

                <li
                  aria-current={step === 2 ? "step" : undefined}
                  className={[
                    "flex items-center gap-2 rounded-[10px] px-3 py-1.5 text-xs font-medium transition-colors",
                    step === 2
                      ? "bg-[var(--color-primary-soft)] text-[var(--color-primary)]"
                      : "bg-[var(--color-bg-subtle)] text-[var(--color-text-muted)]",
                  ].join(" ")}
                >
                  <span
                    className={[
                      "flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold tabular-nums",
                      step === 2
                        ? "bg-[var(--color-primary)] text-white"
                        : "bg-[var(--color-border-default)] text-[var(--color-text-secondary)]",
                    ].join(" ")}
                  >
                    2
                  </span>
                  <span className="truncate">2. 填寫聯絡資料</span>
                </li>
              </ol>
            </nav>
          ) : null}
        </div>
      </header>

      <main className="mx-auto max-w-lg px-4 pt-5 pb-28">
        {/* Loading initial services */}
        {servicesLoading ? (
          <div className="space-y-6">
            <section>
              <div className="mb-3 h-5 w-32 rounded-[6px] skeleton-warm" />
              <ServiceCardSkeleton count={3} />
            </section>
            <section>
              <div className="mb-3 h-5 w-28 rounded-[6px] skeleton-warm" />
              <SlotGridSkeleton count={6} />
            </section>
          </div>
        ) : servicesError ? (
          /* Error loading services */
          <div className="card-boutique p-6 text-center">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[#FEF2F2] text-[#DC2626]">
              <AlertTriangle className="h-6 w-6" aria-hidden="true" />
            </div>
            <h2 className="mt-4 text-lg font-semibold text-[var(--color-text-primary)]">
              暫時無法載入預約頁面
            </h2>
            <p className="mt-2 text-sm leading-[22px] text-[var(--color-text-secondary)]">
              {servicesError.message}
            </p>
            {servicesError.traceId ? (
              <p className="mt-2 text-xs text-[var(--color-text-muted)] tabular-nums">
                追蹤代碼：{servicesError.traceId}
              </p>
            ) : null}
            <div className="mt-5">
              <Button
                variant="primary"
                size="lg"
                onClick={() => void fetchServices()}
                leftIcon={<RefreshCw className="h-4 w-4" />}
              >
                重新載入
              </Button>
            </div>
          </div>
        ) : mainServices.length === 0 ? (
          /* Empty state: merchant has no active main services */
          <div className="card-boutique p-8 text-center">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-[var(--color-primary-soft)] text-[var(--color-primary)]">
              <Store className="h-7 w-7" aria-hidden="true" />
            </div>
            <h2 className="mt-4 text-lg font-semibold text-[var(--color-text-primary)]">
              價目表整理中
            </h2>
            <p className="mt-2 text-sm leading-[22px] text-[var(--color-text-secondary)]">
              店家正在整理價目表中，請直接於 LINE 聊天室私訊詢問。
            </p>
            <div className="mt-6">
              <Button
                variant="outline"
                size="lg"
                onClick={handleCloseToLine}
              >
                返回 LINE 聊天室
              </Button>
            </div>
          </div>
        ) : step === 1 ? (
          /* STEP 1: Select Service + Add-ons + Date + Slot */
          <div className="space-y-6">
            {/* Main Services (Single-select, required) */}
            <section aria-labelledby="main-service-heading">
              <div className="mb-3 flex items-baseline justify-between">
                <h2
                  id="main-service-heading"
                  className="text-[18px] font-semibold leading-[26px] text-[var(--color-text-primary)]"
                >
                  選擇主服務
                </h2>
                <span className="text-xs font-medium text-[var(--color-primary)]">
                  必選 1 項
                </span>
              </div>

              <div className="space-y-2.5" role="radiogroup" aria-label="主服務項目">
                {mainServices.map((service) => {
                  const isSelected = service.id === selectedMainServiceId;
                  return (
                    <button
                      key={service.id}
                      type="button"
                      role="radio"
                      aria-checked={isSelected}
                      onClick={() => handleSelectMainService(service.id)}
                      className={[
                        "w-full min-h-[44px] rounded-[16px] p-4 text-left transition-all",
                        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-primary)]",
                        isSelected
                          ? "border-2 border-[#B86B5A] bg-[#F8EAE6] shadow-[0_2px_12px_rgba(184,107,90,0.14)]"
                          : "border border-[var(--color-border-default)] bg-[var(--color-bg-surface)] shadow-[0_2px_12px_rgba(46,36,33,0.06)] hover:border-[#B86B5A]/50",
                      ].join(" ")}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span
                              className={[
                                "flex h-5 w-5 shrink-0 items-center justify-center rounded-full border transition-colors",
                                isSelected
                                  ? "border-[#B86B5A] bg-[#B86B5A] text-white"
                                  : "border-[var(--color-border-default)] bg-white",
                              ].join(" ")}
                              aria-hidden="true"
                            >
                              {isSelected ? (
                                <Check className="h-3 w-3" />
                              ) : null}
                            </span>
                            <span className="text-base font-semibold leading-6 text-[var(--color-text-primary)]">
                              {service.name}
                            </span>
                          </div>
                          {service.description ? (
                            <p className="mt-1.5 pl-7 text-xs leading-[18px] text-[var(--color-text-secondary)]">
                              {service.description}
                            </p>
                          ) : null}
                        </div>

                        <div className="shrink-0 text-right tabular-nums">
                          <p className="text-base font-bold text-[var(--color-text-primary)]">
                            {formatTwd(service.priceTwd)}
                          </p>
                          <p className="mt-0.5 text-xs text-[var(--color-text-secondary)]">
                            {service.durationMinutes} 分鐘
                          </p>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Add-on Services (Multi-select, optional) */}
            {addonServices.length > 0 ? (
              <section aria-labelledby="addon-service-heading">
                <div className="mb-3 flex items-baseline justify-between">
                  <h2
                    id="addon-service-heading"
                    className="text-[18px] font-semibold leading-[26px] text-[var(--color-text-primary)]"
                  >
                    加購選項
                  </h2>
                  <span className="text-xs font-medium text-[var(--color-text-secondary)]">
                    可複選（選填）
                  </span>
                </div>

                <div className="space-y-2">
                  {addonServices.map((addon) => {
                    const checked = selectedAddonIds.includes(addon.id);
                    return (
                      <button
                        key={addon.id}
                        type="button"
                        role="checkbox"
                        aria-checked={checked}
                        onClick={() => handleToggleAddon(addon.id)}
                        className={[
                          "flex w-full min-h-[44px] items-center justify-between gap-3 rounded-[14px] px-4 py-3 text-left transition-all",
                          "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-primary)]",
                          checked
                            ? "border-2 border-[#B86B5A] bg-[#F8EAE6]"
                            : "border border-[var(--color-border-default)] bg-[var(--color-bg-surface)] hover:border-[#B86B5A]/50",
                        ].join(" ")}
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span
                            className={[
                              "flex h-5 w-5 shrink-0 items-center justify-center rounded-[6px] border transition-colors",
                              checked
                                ? "border-[#B86B5A] bg-[#B86B5A] text-white"
                                : "border-[var(--color-border-default)] bg-white",
                            ].join(" ")}
                            aria-hidden="true"
                          >
                            {checked ? <Check className="h-3.5 w-3.5" /> : null}
                          </span>
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-[var(--color-text-primary)]">
                              {addon.name}
                            </p>
                            {addon.description ? (
                              <p className="text-xs text-[var(--color-text-secondary)]">
                                {addon.description}
                              </p>
                            ) : null}
                          </div>
                        </div>

                        <div className="shrink-0 text-right text-xs tabular-nums">
                          <p className="font-semibold text-[var(--color-text-primary)]">
                            +{formatTwd(addon.priceTwd)}
                          </p>
                          <p className="text-[var(--color-text-secondary)]">
                            +{addon.durationMinutes} 分鐘
                          </p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>
            ) : null}

            {/* Date Picker (Next 30 days horizontal scroll) */}
            <section aria-labelledby="date-picker-heading">
              <div className="mb-3 flex items-center justify-between">
                <h2
                  id="date-picker-heading"
                  className="flex items-center gap-1.5 text-[18px] font-semibold leading-[26px] text-[var(--color-text-primary)]"
                >
                  <Calendar
                    className="h-4 w-4 text-[var(--color-primary)]"
                    aria-hidden="true"
                  />
                  <span>選擇日期</span>
                </h2>
                <span className="text-xs text-[var(--color-text-secondary)] tabular-nums">
                  開放未來 30 天
                </span>
              </div>

              <div className="-mx-4 overflow-x-auto px-4 pb-2">
                <div className="flex gap-2">
                  {dateOptions.map((item) => {
                    const isSelected = item.isoDate === selectedDate;
                    const isRecommendedNext =
                      !isSelected &&
                      availability?.slots.length === 0 &&
                      availability.nextAvailableDate === item.isoDate;

                    return (
                      <button
                        key={item.isoDate}
                        type="button"
                        onClick={() => handleSelectDate(item.isoDate)}
                        aria-pressed={isSelected}
                        className={[
                          "flex min-h-[64px] min-w-[60px] shrink-0 flex-col items-center justify-center rounded-[12px] px-2 py-2 transition-all tabular-nums",
                          "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-primary)]",
                          isSelected
                            ? "border-2 border-[#B86B5A] bg-[#B86B5A] text-white shadow-xs"
                            : isRecommendedNext
                              ? "border-2 border-[#B86B5A] bg-[#F8EAE6] text-[#B86B5A]"
                              : "border border-[var(--color-border-default)] bg-[var(--color-bg-surface)] text-[var(--color-text-primary)] hover:border-[#B86B5A]/50",
                        ].join(" ")}
                      >
                        <span
                          className={[
                            "text-[11px] font-medium",
                            isSelected
                              ? "text-white/90"
                              : "text-[var(--color-text-secondary)]",
                          ].join(" ")}
                        >
                          {item.isToday ? "今天" : `週${item.weekdayLabel}`}
                        </span>
                        <span className="mt-0.5 text-sm font-bold">
                          {item.monthDay}
                        </span>
                        {isRecommendedNext ? (
                          <span className="mt-0.5 text-[10px] font-semibold">
                            有空檔
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            </section>

            {/* Available Time Slots */}
            <section aria-labelledby="slot-grid-heading">
              <div className="mb-3 flex items-center justify-between">
                <h2
                  id="slot-grid-heading"
                  className="flex items-center gap-1.5 text-[18px] font-semibold leading-[26px] text-[var(--color-text-primary)]"
                >
                  <Clock
                    className="h-4 w-4 text-[var(--color-primary)]"
                    aria-hidden="true"
                  />
                  <span>選擇時段</span>
                </h2>
                {selectedMainService ? (
                  <span className="text-xs text-[var(--color-text-secondary)] tabular-nums">
                    {formatReadableDate(selectedDate)} · 需 {totalDurationMinutes}{" "}
                    分鐘
                  </span>
                ) : null}
              </div>

              {!selectedMainService ? (
                <div className="card-boutique p-5 text-center text-sm text-[var(--color-text-secondary)]">
                  請先於上方選擇 1 項主服務，即可查看當日真實可用時段。
                </div>
              ) : availabilityLoading ? (
                <SlotGridSkeleton count={6} />
              ) : availabilityError ? (
                <div className="card-boutique p-5 text-center">
                  <p className="text-sm text-[#DC2626]">{availabilityError}</p>
                  <div className="mt-3">
                    <Button
                      variant="outline"
                      size="md"
                      onClick={() =>
                        setAvailabilityReloadTick((prev) => prev + 1)
                      }
                      leftIcon={<RefreshCw className="h-4 w-4" />}
                    >
                      重新查詢時段
                    </Button>
                  </div>
                </div>
              ) : availability && availability.slots.length === 0 ? (
                <div className="card-boutique p-6 text-center">
                  <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-[var(--color-bg-subtle)] text-[var(--color-text-secondary)]">
                    <CalendarX2 className="h-5 w-5" aria-hidden="true" />
                  </div>
                  <p className="mt-3 text-sm font-medium text-[var(--color-text-primary)]">
                    這一天已經約滿囉！試試看其他日期吧
                  </p>
                  {availability.nextAvailableDate ? (
                    <div className="mt-4">
                      <Button
                        variant="outline"
                        size="md"
                        onClick={() =>
                          handleSelectDate(availability.nextAvailableDate!)
                        }
                        className="border-[#B86B5A] bg-[#F8EAE6] text-[#B86B5A] hover:bg-[#F3DCD5]"
                      >
                        前往最近可約日：{formatReadableDate(availability.nextAvailableDate)}
                      </Button>
                    </div>
                  ) : null}
                </div>
              ) : (
                <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-4">
                  {(availability?.slots ?? []).map((slot) => {
                    const isSelected = selectedSlot?.startAt === slot.startAt;
                    return (
                      <button
                        key={slot.startAt}
                        type="button"
                        aria-pressed={isSelected}
                        onClick={() => handleSelectSlot(slot)}
                        className={[
                          "min-h-[44px] rounded-[12px] px-2 py-2.5 text-sm font-semibold transition-all tabular-nums",
                          "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-primary)]",
                          isSelected
                            ? "border-2 border-[#B86B5A] bg-[#F8EAE6] text-[#B86B5A] shadow-xs"
                            : "border border-[var(--color-border-default)] bg-[var(--color-bg-surface)] text-[var(--color-text-primary)] hover:border-[#B86B5A]/50",
                        ].join(" ")}
                      >
                        {slot.localLabel}
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        ) : step === 2 ? (
          /* STEP 2: Booking Summary + Contact Form + Payment Notice */
          <form onSubmit={(e) => void handleSubmitBooking(e)} noValidate className="space-y-5">
            {liffAuthError ? (
              <div
                role="alert"
                className="flex items-start gap-2.5 rounded-[12px] border border-[#DC2626]/30 bg-[#FEF2F2] p-3.5 text-sm text-[#DC2626]"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{liffAuthError}</span>
              </div>
            ) : null}

            {/* Read-only Booking Summary Card */}
            <section className="card-boutique p-4" aria-label="預約摘要">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-xs font-medium text-[var(--color-text-secondary)]">
                    預約明細
                  </p>
                  <p className="mt-1 text-base font-bold text-[var(--color-text-primary)] tabular-nums">
                    {selectedSlotFormatted
                      ? `${selectedSlotFormatted.dateLabel} ${selectedSlotFormatted.timeRange}`
                      : formatReadableDate(selectedDate)}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleBackToStep1}
                  disabled={isSubmitting}
                  className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1 rounded-[10px] px-2.5 text-sm font-medium text-[var(--color-primary)] transition-colors hover:bg-[var(--color-primary-soft)] disabled:opacity-50"
                >
                  <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                  <span>修改</span>
                </button>
              </div>

              <div className="mt-3 space-y-1.5 border-t border-[var(--color-border-default)] pt-3 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[var(--color-text-primary)]">
                    {selectedMainService?.name}
                  </span>
                  <span className="font-medium text-[var(--color-text-primary)] tabular-nums">
                    {formatTwd(selectedMainService?.priceTwd ?? 0)}
                  </span>
                </div>

                {selectedAddons.map((addon) => (
                  <div
                    key={addon.id}
                    className="flex items-center justify-between gap-2 text-xs text-[var(--color-text-secondary)]"
                  >
                    <span>+ {addon.name}</span>
                    <span className="tabular-nums">
                      +{formatTwd(addon.priceTwd)}
                    </span>
                  </div>
                ))}

                <div className="flex items-center justify-between border-t border-dashed border-[var(--color-border-default)] pt-2.5 font-semibold">
                  <span className="text-[var(--color-text-secondary)] tabular-nums">
                    總計（約 {totalDurationMinutes} 分鐘）
                  </span>
                  <span className="text-base text-[var(--color-primary)] tabular-nums">
                    {formatTwd(totalPriceTwd)}
                  </span>
                </div>
              </div>
            </section>

            {/* Contact Form */}
            <section className="card-boutique space-y-4 p-4 sm:p-5">
              <h2 className="text-[18px] font-semibold leading-[26px] text-[var(--color-text-primary)]">
                聯絡資料
              </h2>

              {/* LINE Display Name */}
              <div>
                <label
                  htmlFor="booking-display-name"
                  className="block text-sm font-medium text-[var(--color-text-primary)]"
                >
                  LINE 顯示名稱 <span className="text-[#DC2626]">*</span>
                </label>
                <input
                  ref={displayNameInputRef}
                  id="booking-display-name"
                  name="displayName"
                  type="text"
                  maxLength={VALIDATION_CONSTANTS.DISPLAY_NAME_MAX_LENGTH}
                  value={displayName}
                  onChange={(e) => {
                    setDisplayName(e.target.value);
                    if (fieldErrors.displayName) {
                      setFieldErrors((prev) => ({ ...prev, displayName: null }));
                    }
                  }}
                  onBlur={handleDisplayNameBlur}
                  disabled={isSubmitting}
                  placeholder="例：王小美"
                  aria-invalid={Boolean(fieldErrors.displayName)}
                  aria-describedby={
                    fieldErrors.displayName ? "display-name-error" : undefined
                  }
                  className={[
                    "mt-1.5 min-h-[44px] w-full rounded-[12px] border bg-[var(--color-bg-surface)] px-3.5 py-2.5 text-sm text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)] transition-colors",
                    "focus:border-[var(--color-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/20 disabled:bg-[var(--color-bg-subtle)]",
                    fieldErrors.displayName
                      ? "border-[#DC2626]"
                      : "border-[var(--color-border-default)]",
                  ].join(" ")}
                />
                {fieldErrors.displayName ? (
                  <p
                    id="display-name-error"
                    className="mt-1 text-xs font-medium text-[#DC2626]"
                  >
                    {fieldErrors.displayName}
                  </p>
                ) : null}
              </div>

              {/* Taiwan Mobile Phone */}
              <div>
                <label
                  htmlFor="booking-phone"
                  className="block text-sm font-medium text-[var(--color-text-primary)]"
                >
                  台灣手機號碼 <span className="text-[#DC2626]">*</span>
                </label>
                <input
                  ref={phoneInputRef}
                  id="booking-phone"
                  name="phone"
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  value={phone}
                  onChange={(e) => {
                    setPhone(e.target.value);
                    if (fieldErrors.phone) {
                      setFieldErrors((prev) => ({ ...prev, phone: null }));
                    }
                  }}
                  onBlur={handlePhoneBlur}
                  disabled={isSubmitting}
                  placeholder="0912345678"
                  aria-invalid={Boolean(fieldErrors.phone)}
                  aria-describedby={
                    fieldErrors.phone ? "phone-error" : "phone-hint"
                  }
                  className={[
                    "mt-1.5 min-h-[44px] w-full rounded-[12px] border bg-[var(--color-bg-surface)] px-3.5 py-2.5 text-sm text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)] tabular-nums transition-colors",
                    "focus:border-[var(--color-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/20 disabled:bg-[var(--color-bg-subtle)]",
                    fieldErrors.phone
                      ? "border-[#DC2626]"
                      : "border-[var(--color-border-default)]",
                  ].join(" ")}
                />
                {fieldErrors.phone ? (
                  <p
                    id="phone-error"
                    className="mt-1 text-xs font-medium text-[#DC2626]"
                  >
                    {fieldErrors.phone}
                  </p>
                ) : (
                  <p
                    id="phone-hint"
                    className="mt-1 text-xs text-[var(--color-text-muted)]"
                  >
                    支援輸入 0912-345-678 或 +886 格式，系統將自動整理為 10 碼手機號
                  </p>
                )}
              </div>

              {/* Customer Note (max 200 chars with live counter) */}
              <div>
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="booking-note"
                    className="block text-sm font-medium text-[var(--color-text-primary)]"
                  >
                    備註事項（選填）
                  </label>
                  <span
                    className={[
                      "text-xs tabular-nums",
                      noteCount > noteMax
                        ? "font-semibold text-[#DC2626]"
                        : "text-[var(--color-text-muted)]",
                    ].join(" ")}
                  >
                    {noteCount}/{noteMax}
                  </span>
                </div>
                <textarea
                  ref={noteTextareaRef}
                  id="booking-note"
                  name="customerNote"
                  rows={3}
                  value={customerNote}
                  onChange={(e) => {
                    setCustomerNote(e.target.value);
                    if (fieldErrors.customerNote) {
                      setFieldErrors((prev) => ({
                        ...prev,
                        customerNote: null,
                      }));
                    }
                  }}
                  onBlur={handleNoteBlur}
                  disabled={isSubmitting}
                  placeholder="例：想做貓眼款式、指甲較薄需溫和卸甲"
                  aria-invalid={Boolean(fieldErrors.customerNote)}
                  aria-describedby={
                    fieldErrors.customerNote ? "note-error" : undefined
                  }
                  className={[
                    "mt-1.5 w-full rounded-[12px] border bg-[var(--color-bg-surface)] px-3.5 py-2.5 text-sm leading-[22px] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)] transition-colors",
                    "focus:border-[var(--color-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/20 disabled:bg-[var(--color-bg-subtle)]",
                    fieldErrors.customerNote
                      ? "border-[#DC2626]"
                      : "border-[var(--color-border-default)]",
                  ].join(" ")}
                />
                {fieldErrors.customerNote ? (
                  <p
                    id="note-error"
                    className="mt-1 text-xs font-medium text-[#DC2626]"
                  >
                    {fieldErrors.customerNote}
                  </p>
                ) : null}
              </div>
            </section>

            {/* Payment & Booking Notice Card */}
            <section
              className="rounded-[16px] border border-[var(--color-border-default)] bg-[var(--color-bg-subtle)]/75 p-4"
              aria-label="付款與預約須知"
            >
              <div className="flex items-center gap-2 text-sm font-semibold text-[var(--color-text-primary)]">
                <CreditCard
                  className="h-4 w-4 text-[var(--color-primary)]"
                  aria-hidden="true"
                />
                <span>店家付款與預約須知</span>
              </div>
              <p className="mt-2 whitespace-pre-line text-xs leading-[20px] text-[var(--color-text-secondary)]">
                {tenant?.paymentNotice?.trim() ||
                  "本工作室採現場付款；預約前一天將透過 LINE 傳送防爽約提醒卡片，若需更改時間或取消請提前告知。"}
              </p>
            </section>

            <Button
              type="submit"
              variant="primary"
              size="lg"
              fullWidth
              isLoading={isSubmitting}
              loadingText="預約鎖定中..."
            >
              確認送出預約
            </Button>
          </form>
        ) : completedBooking ? (
          /* STEP 3: Booking Completed */
          <section className="card-boutique p-6 text-center" aria-label="預約完成">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-[#DCFCE7] text-[#15803D]">
              <CheckCircle2 className="h-9 w-9" aria-hidden="true" />
            </div>

            <h2 className="mt-4 text-[22px] font-bold leading-[30px] text-[var(--color-text-primary)]">
              預約已建立成功！
            </h2>

            <div className="mt-2 flex items-center justify-center gap-2">
              <BookingStatusBadge status={completedBooking.status} />
            </div>

            <p className="mt-3 text-sm leading-[22px] text-[var(--color-text-secondary)]">
              我們已傳送預約確認卡至您的 LINE 聊天室，並將於預約前一天提醒您！
            </p>

            <div className="mt-5 rounded-[14px] border border-[var(--color-border-default)] bg-[var(--color-bg-canvas)] p-4 text-left text-sm">
              <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[var(--color-border-default)]">
                <span className="text-xs text-[var(--color-text-secondary)]">
                  預約編號
                </span>
                <span className="font-mono text-xs font-semibold text-[var(--color-text-primary)] tabular-nums">
                  {completedBooking.bookingId}
                </span>
              </div>

              <div className="mt-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[var(--color-text-secondary)]">
                    預約時間
                  </span>
                  <span className="font-semibold text-[var(--color-text-primary)] tabular-nums">
                    {completedSlotFormatted
                      ? `${completedSlotFormatted.dateLabel} ${completedSlotFormatted.timeRange}`
                      : completedBooking.startAt}
                  </span>
                </div>

                <div className="flex items-start justify-between gap-2">
                  <span className="shrink-0 text-[var(--color-text-secondary)]">
                    服務項目
                  </span>
                  <span className="text-right font-medium text-[var(--color-text-primary)]">
                    {completedBooking.serviceName}
                    {completedBooking.addonNames.length > 0
                      ? ` + ${completedBooking.addonNames.join("、")}`
                      : ""}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <span className="text-[var(--color-text-secondary)]">
                    預估時長
                  </span>
                  <span className="font-medium text-[var(--color-text-primary)] tabular-nums">
                    {completedBooking.totalDurationMinutes} 分鐘
                  </span>
                </div>

                <div className="flex items-center justify-between gap-2 pt-2 border-t border-dashed border-[var(--color-border-default)]">
                  <span className="font-medium text-[var(--color-text-secondary)]">
                    總計金額
                  </span>
                  <span className="text-base font-bold text-[var(--color-primary)] tabular-nums">
                    {formatTwd(completedBooking.priceTwd)}
                  </span>
                </div>
              </div>

              {completedBooking.paymentNotice ? (
                <div className="mt-3 rounded-[10px] bg-[var(--color-bg-subtle)] p-3 text-xs leading-[18px] text-[var(--color-text-secondary)]">
                  <p className="font-semibold text-[var(--color-text-primary)]">
                    付款須知
                  </p>
                  <p className="mt-1 whitespace-pre-line">
                    {completedBooking.paymentNotice}
                  </p>
                </div>
              ) : null}
            </div>

            <div className="mt-6">
              <Button
                variant="primary"
                size="lg"
                fullWidth
                onClick={handleCloseToLine}
              >
                返回 LINE 聊天室
              </Button>
            </div>
          </section>
        ) : null}
      </main>

      {/* Sticky Footer for Step 1 */}
      {!servicesLoading &&
      !servicesError &&
      mainServices.length > 0 &&
      step === 1 ? (
        <footer className="fixed inset-x-0 bottom-0 z-30 border-t border-[var(--color-border-default)] bg-[var(--color-bg-surface)]/95 backdrop-blur-sm">
          <div className="mx-auto flex max-w-lg items-center justify-between gap-4 px-4 py-3">
            <div className="min-w-0 tabular-nums">
              <p className="text-xs text-[var(--color-text-secondary)]">
                已選總計
              </p>
              {selectedMainService ? (
                <p className="truncate text-base font-bold text-[var(--color-text-primary)]">
                  {formatTwd(totalPriceTwd)}{" "}
                  <span className="text-xs font-medium text-[var(--color-text-secondary)]">
                    · {totalDurationMinutes} 分鐘
                  </span>
                </p>
              ) : (
                <p className="text-sm font-medium text-[var(--color-text-muted)]">
                  尚未選擇服務
                </p>
              )}
            </div>

            <Button
              variant="primary"
              size="lg"
              disabled={!selectedMainService || !selectedSlot}
              onClick={handleGoToStep2}
              className="shrink-0 px-7"
            >
              下一步
            </Button>
          </div>
        </footer>
      ) : null}

      {/* 409 Slot Conflict Modal */}
      {conflictModalOpen ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="conflict-dialog-title"
          className="fixed inset-0 z-50 flex items-end justify-center bg-[#2E2421]/45 p-4 sm:items-center"
        >
          <div className="w-full max-w-md rounded-[20px] bg-[var(--color-bg-surface)] p-6 shadow-xl">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[#FFEDD5] text-[#C2410C]">
              <AlertTriangle className="h-6 w-6" aria-hidden="true" />
            </div>
            <h2
              id="conflict-dialog-title"
              className="mt-4 text-center text-lg font-semibold text-[var(--color-text-primary)]"
            >
              哎呀！這個時段剛剛被搶先一步預約了
            </h2>
            <p className="mt-2 text-center text-sm leading-[22px] text-[var(--color-text-secondary)]">
              我們已為您保留剛剛選擇的服務項目、手機號碼與備註，請重新挑選其他可用時段即可完成預約。
            </p>
            <div className="mt-6">
              <Button
                variant="primary"
                size="lg"
                fullWidth
                onClick={handleConflictReselect}
              >
                重新挑選其他時段
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default function LiffBookingPage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-lg px-4 py-8">
          <ServiceCardSkeleton count={3} />
        </div>
      }
    >
      <LiffBookingContent />
    </Suspense>
  );
}
