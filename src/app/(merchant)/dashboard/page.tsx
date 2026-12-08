"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Bot,
  CalendarCheck2,
  CalendarClock,
  CheckCircle2,
  ChevronRight,
  Clock,
  MessageSquareWarning,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import {
  API_ROUTES,
  BOOKING_STATUS_UI_META,
  type BookingListItemDto,
  type BookingStatus,
  type DashboardMetricsResponse,
  type ListMerchantBookingsResponse,
  type TenantDetailDto,
} from "@contracts/api";
import {
  formatTimeRange,
  formatTwd,
  getDayIsoRange,
  getFriendlyErrorMessage,
  merchantFetch,
  toLocalDateKey,
} from "@/components/merchant/apiClient";
import {
  BookingStatusBadge,
  ErrorRetryCard,
} from "@/components/merchant/MerchantUi";

interface DashboardState {
  readonly metrics: DashboardMetricsResponse | null;
  readonly tenant: TenantDetailDto | null;
  readonly todayBookings: ReadonlyArray<BookingListItemDto>;
}

const DISTRIBUTION_STATUSES: ReadonlyArray<BookingStatus> = [
  "CONFIRMED",
  "PENDING",
  "RESCHEDULE_REQUESTED",
  "COMPLETED",
  "CANCELLED",
  "NO_SHOW",
];

function DashboardSkeleton() {
  return (
    <div className="space-y-5" aria-busy="true" aria-label="載入營運總覽中">
      <div className="h-8 w-44 rounded-lg skeleton-warm" />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
        {Array.from({ length: 4 }).map((_, idx) => (
          <div key={idx} className="card-boutique space-y-3 p-4">
            <div className="h-4 w-24 rounded skeleton-warm" />
            <div className="h-8 w-28 rounded skeleton-warm" />
            <div className="h-3.5 w-32 rounded skeleton-warm" />
          </div>
        ))}
      </div>
      <div className="card-boutique space-y-3 p-5">
        <div className="h-5 w-36 rounded skeleton-warm" />
        {Array.from({ length: 3 }).map((_, idx) => (
          <div key={idx} className="h-16 w-full rounded-xl skeleton-warm" />
        ))}
      </div>
      <div className="card-boutique space-y-3 p-5">
        <div className="h-5 w-40 rounded skeleton-warm" />
        <div className="h-4 w-full rounded-full skeleton-warm" />
      </div>
    </div>
  );
}

export default function DashboardPage() {
  const [data, setData] = useState<DashboardState>({
    metrics: null,
    tenant: null,
    todayBookings: [],
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{
    readonly message: string;
    readonly traceId: string | null;
  } | null>(null);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const todayKey = toLocalDateKey(new Date());
      const { from, to } = getDayIsoRange(todayKey);
      const bookingsUrl = `${API_ROUTES.MERCHANT_BOOKINGS}?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;

      const [metrics, tenant, bookingsRes] = await Promise.all([
        merchantFetch<DashboardMetricsResponse>(API_ROUTES.MERCHANT_DASHBOARD_METRICS),
        merchantFetch<TenantDetailDto>(API_ROUTES.MERCHANT_TENANT),
        merchantFetch<ListMerchantBookingsResponse>(bookingsUrl),
      ]);

      const upcoming = [...bookingsRes.bookings]
        .filter((b) => b.status !== "CANCELLED")
        .sort(
          (a, b) => new Date(a.startAt).getTime() - new Date(b.startAt).getTime()
        )
        .slice(0, 3);

      setData({ metrics, tenant, todayBookings: upcoming });
    } catch (err) {
      const friendly = getFriendlyErrorMessage(err);
      setError({ message: friendly.message, traceId: friendly.traceId });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  if (loading) {
    return <DashboardSkeleton />;
  }

  if (error || !data.metrics || !data.tenant) {
    return (
      <div className="space-y-4">
        <h1 className="text-[22px] font-bold leading-[30px]">營運總覽</h1>
        <ErrorRetryCard
          message={error?.message ?? "無法載入儀表板數據，請稍後再試。"}
          traceId={error?.traceId}
          onRetry={() => void loadDashboard()}
        />
      </div>
    );
  }

  const { metrics, tenant, todayBookings } = data;
  const savedMinutes =
    metrics.estimatedMinutesSaved > 0
      ? metrics.estimatedMinutesSaved
      : metrics.aiHandledConversations * 1.5;
  const savedHours = (savedMinutes / 60).toFixed(1);

  const isEmptyNewMerchant =
    metrics.totalBookings === 0 && metrics.aiHandledConversations === 0;

  const totalDistCount = DISTRIBUTION_STATUSES.reduce(
    (sum, status) => sum + (metrics.countsByStatus[status] ?? 0),
    0
  );

  const hasAlerts =
    !tenant.lineConfigured ||
    metrics.pendingRescheduleCount > 0 ||
    metrics.needsAttentionCustomerCount > 0;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="text-xs font-medium text-[var(--color-text-secondary)]">
            {tenant.name}
          </p>
          <h1 className="text-[22px] font-bold leading-[30px] text-[var(--color-text-primary)]">
            本月省時與防爽約效益
          </h1>
        </div>
        <span className="rounded-full bg-[var(--color-bg-subtle)] px-3 py-1 text-xs font-medium text-[var(--color-text-secondary)] tabular-nums">
          統計月份：{metrics.month}
        </span>
      </div>

      {/* Block 1: 待辦警示條 */}
      {hasAlerts ? (
        <section aria-label="待辦提醒" className="space-y-2.5">
          {!tenant.lineConfigured ? (
            <div className="card-boutique flex flex-col gap-3 border-[#F59E0B]/50 bg-[#FEF3C7] p-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-start gap-3">
                <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-[#B45309]" />
                <div>
                  <p className="text-sm font-semibold text-[#92400E]">
                    距離 24 小時自動接單只差一步：5 分鐘綁定 LINE OA
                  </p>
                  <p className="mt-0.5 text-xs text-[#B45309]">
                    完成憑證與 Webhook 設定後，AI 即可開始自動回覆詢價與導流預約。
                  </p>
                </div>
              </div>
              <Link
                href="/onboarding/line"
                className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-xl bg-[#B86B5A] px-4 text-sm font-medium text-white transition-colors hover:bg-[#9E5747]"
              >
                立即綁定 LINE OA
                <ChevronRight className="h-4 w-4" />
              </Link>
            </div>
          ) : null}

          {metrics.pendingRescheduleCount > 0 ||
          metrics.needsAttentionCustomerCount > 0 ? (
            <div className="flex flex-wrap gap-2.5">
              {metrics.pendingRescheduleCount > 0 ? (
                <Link
                  href="/calendar?status=RESCHEDULE_REQUESTED"
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-full border border-[#F97316]/40 bg-[#FFEDD5] px-4 text-sm font-semibold text-[#C2410C] transition-opacity hover:opacity-90"
                >
                  <CalendarClock className="h-4 w-4 shrink-0" />
                  <span className="tabular-nums">
                    {metrics.pendingRescheduleCount} 筆改期申請待處理
                  </span>
                  <ChevronRight className="h-4 w-4" />
                </Link>
              ) : null}

              {metrics.needsAttentionCustomerCount > 0 ? (
                <Link
                  href="/conversations?filter=needs_attention"
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-full border border-[#EF4444]/40 bg-[#FEE2E2] px-4 text-sm font-semibold text-[#B91C1C] transition-opacity hover:opacity-90"
                >
                  <MessageSquareWarning className="h-4 w-4 shrink-0" />
                  <span className="tabular-nums">
                    {metrics.needsAttentionCustomerCount} 位客人需人工接手
                  </span>
                  <ChevronRight className="h-4 w-4" />
                </Link>
              ) : null}
            </div>
          ) : null}
        </section>
      ) : null}

      {/* Block 2: 本月營運效益 KPI (2x2 Mobile / 4-col Desktop) */}
      <section aria-label="本月營運效益指標">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
          {/* KPI 1: AI Auto Replies */}
          <div className="card-boutique flex flex-col justify-between p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-[var(--color-text-secondary)]">
                本月 AI 自動回覆
              </span>
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--color-primary-soft)] text-[var(--color-primary)]">
                <Bot className="h-4 w-4" />
              </span>
            </div>
            <p className="mt-2 text-[26px] font-bold leading-tight text-[var(--color-text-primary)] tabular-nums">
              {metrics.aiHandledConversations.toLocaleString("zh-TW")}
              <span className="ml-1 text-sm font-medium text-[var(--color-text-secondary)]">
                則
              </span>
            </p>
            <p className="mt-1.5 text-xs text-[var(--color-text-secondary)] tabular-nums">
              約幫您省下{" "}
              <strong className="font-semibold text-[var(--color-primary)]">
                {savedHours} 小時
              </strong>{" "}
              回訊時間
            </p>
          </div>

          {/* KPI 2: Completed / Total Bookings */}
          <div className="card-boutique flex flex-col justify-between p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-[var(--color-text-secondary)]">
                本月完成預約數
              </span>
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#E0F2FE] text-[#0369A1]">
                <CalendarCheck2 className="h-4 w-4" />
              </span>
            </div>
            <p className="mt-2 text-[26px] font-bold leading-tight text-[var(--color-text-primary)] tabular-nums">
              {metrics.totalBookings.toLocaleString("zh-TW")}
              <span className="ml-1 text-sm font-medium text-[var(--color-text-secondary)]">
                筆
              </span>
            </p>
            <p className="mt-1.5 text-xs text-[var(--color-text-secondary)] tabular-nums">
              AI 導流 {metrics.aiAssistedBookings} 筆 · 手動{" "}
              {metrics.manualBookings} 筆
            </p>
          </div>

          {/* KPI 3: Confirmation Rate */}
          <div className="card-boutique flex flex-col justify-between p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-[var(--color-text-secondary)]">
                已確認赴約率
              </span>
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#DCFCE7] text-[#15803D]">
                <CheckCircle2 className="h-4 w-4" />
              </span>
            </div>
            <p className="mt-2 text-[26px] font-bold leading-tight text-[var(--color-text-primary)] tabular-nums">
              {metrics.confirmRatePercent.toFixed(1)}%
            </p>
            <p className="mt-1.5 text-xs text-[var(--color-text-secondary)] tabular-nums">
              已確認 {metrics.confirmedBookings} / {metrics.totalBookings} 筆
            </p>
          </div>

          {/* KPI 4: Protected Revenue */}
          <div className="card-boutique flex flex-col justify-between p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-[var(--color-text-secondary)]">
                防爽約挽回效益
              </span>
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#FEF3C7] text-[#B45309]">
                <ShieldCheck className="h-4 w-4" />
              </span>
            </div>
            <p className="mt-2 text-[24px] font-bold leading-tight text-[var(--color-text-primary)] tabular-nums">
              {formatTwd(metrics.protectedRevenueTwd)}
            </p>
            <p className="mt-1.5 text-xs text-[var(--color-text-secondary)] tabular-nums">
              已確認預約金額 · 爽約 {metrics.noShowCount} 筆
            </p>
          </div>
        </div>
      </section>

      {/* Empty State: New Merchant 3-Step Quick Start */}
      {isEmptyNewMerchant ? (
        <section
          aria-label="新店家快速啟動指南"
          className="card-boutique border-[var(--color-primary)]/30 bg-[var(--color-primary-soft)]/50 p-5"
        >
          <div className="flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-[var(--color-primary)]" />
            <h2 className="text-[18px] font-semibold text-[var(--color-text-primary)]">
              準備好迎接第一位 AI 預約客人了嗎？
            </h2>
          </div>
          <p className="mt-1 text-sm text-[var(--color-text-secondary)]">
            完成以下 3 個簡單步驟，即可開啟 24 小時 LINE 自動接單與防爽約提醒：
          </p>
          <div className="mt-4 grid gap-3 md:grid-cols-3">
            <Link
              href="/onboarding/line"
              className="flex min-h-[64px] items-center justify-between gap-3 rounded-xl border border-[var(--color-border-default)] bg-[var(--color-bg-surface)] p-3.5 transition-colors hover:border-[var(--color-primary)]"
            >
              <div className="min-w-0">
                <p className="text-sm font-semibold text-[var(--color-text-primary)]">
                  1. 綁定 LINE OA
                </p>
                <p className="text-xs text-[var(--color-text-secondary)]">
                  {tenant.lineConfigured ? "已完成連線設定 ✓" : "5 分鐘貼上憑證與測試"}
                </p>
              </div>
              <ChevronRight className="h-4 w-4 shrink-0 text-[var(--color-text-muted)]" />
            </Link>

            <Link
              href="/settings"
              className="flex min-h-[64px] items-center justify-between gap-3 rounded-xl border border-[var(--color-border-default)] bg-[var(--color-bg-surface)] p-3.5 transition-colors hover:border-[var(--color-primary)]"
            >
              <div className="min-w-0">
                <p className="text-sm font-semibold text-[var(--color-text-primary)]">
                  2. 建立服務項目
                </p>
                <p className="text-xs text-[var(--color-text-secondary)]">
                  設定價目、時長與每週營業時間
                </p>
              </div>
              <ChevronRight className="h-4 w-4 shrink-0 text-[var(--color-text-muted)]" />
            </Link>

            <Link
              href="/conversations"
              className="flex min-h-[64px] items-center justify-between gap-3 rounded-xl border border-[var(--color-border-default)] bg-[var(--color-bg-surface)] p-3.5 transition-colors hover:border-[var(--color-primary)]"
            >
              <div className="min-w-0">
                <p className="text-sm font-semibold text-[var(--color-text-primary)]">
                  3. 分享 LINE 連結
                </p>
                <p className="text-xs text-[var(--color-text-secondary)]">
                  放到 IG 簡介讓客人直接私訊預約
                </p>
              </div>
              <ChevronRight className="h-4 w-4 shrink-0 text-[var(--color-text-muted)]" />
            </Link>
          </div>
        </section>
      ) : null}

      {/* Block 3: 今日即將到來預約 (最多 3 筆) */}
      <section aria-label="今日即將到來預約" className="card-boutique p-5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-[18px] font-semibold text-[var(--color-text-primary)]">
            今日即將到來預約
          </h2>
          <Link
            href="/calendar"
            className="inline-flex min-h-[44px] items-center gap-1 px-2 text-sm font-medium text-[var(--color-primary)] hover:underline"
          >
            查看完整行事曆
            <ChevronRight className="h-4 w-4" />
          </Link>
        </div>

        {todayBookings.length === 0 ? (
          <div className="mt-3 rounded-xl bg-[var(--color-bg-canvas)] px-4 py-6 text-center">
            <Clock className="mx-auto h-7 w-7 text-[var(--color-text-muted)]" />
            <p className="mt-2 text-sm font-medium text-[var(--color-text-primary)]">
              今天目前沒有待服務的預約
            </p>
            <p className="mt-0.5 text-xs text-[var(--color-text-secondary)]">
              若有熟客電話預約，可前往行事曆手動新增排班。
            </p>
          </div>
        ) : (
          <div className="mt-3 space-y-2.5">
            {todayBookings.map((booking) => {
              const statusMeta = BOOKING_STATUS_UI_META[booking.status];
              const addonText =
                booking.addonSnapshots.length > 0
                  ? ` + ${booking.addonSnapshots.map((a) => a.name).join("、")}`
                  : "";
              return (
                <Link
                  key={booking.id}
                  href="/calendar"
                  className="flex items-center justify-between gap-3 overflow-hidden rounded-xl border border-[var(--color-border-default)] bg-[var(--color-bg-surface)] pr-4 transition-colors hover:bg-[var(--color-bg-canvas)]"
                >
                  <div className="flex min-w-0 flex-1 items-stretch gap-3">
                    <span
                      className="w-1 shrink-0"
                      style={{ backgroundColor: statusMeta.borderColor }}
                      aria-hidden="true"
                    />
                    <div className="min-w-0 py-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-bold text-[var(--color-text-primary)] tabular-nums">
                          {formatTimeRange(booking.startAt, booking.endAt)}
                        </span>
                        <BookingStatusBadge status={booking.status} />
                      </div>
                      <p className="mt-1 truncate text-sm text-[var(--color-text-primary)]">
                        <span className="font-semibold">
                          {booking.customerDisplayName}
                        </span>
                        <span className="mx-1.5 text-[var(--color-text-muted)]">
                          ·
                        </span>
                        <span className="text-[var(--color-text-secondary)]">
                          {booking.serviceName}
                          {addonText}
                        </span>
                      </p>
                    </div>
                  </div>
                  <span className="shrink-0 text-sm font-semibold text-[var(--color-text-primary)] tabular-nums">
                    {formatTwd(booking.priceTwd)}
                  </span>
                </Link>
              );
            })}
          </div>
        )}
      </section>

      {/* Block 4: 本月預約狀態分佈橫向堆疊比例條 */}
      <section aria-label="本月預約狀態分佈" className="card-boutique p-5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-[18px] font-semibold text-[var(--color-text-primary)]">
            本月預約狀態分佈
          </h2>
          <span className="text-xs text-[var(--color-text-secondary)] tabular-nums">
            總計 {totalDistCount} 筆
          </span>
        </div>

        {totalDistCount === 0 ? (
          <p className="mt-3 text-sm text-[var(--color-text-secondary)]">
            本月尚無預約狀態統計資料。
          </p>
        ) : (
          <>
            <div
              className="mt-4 flex h-4 w-full overflow-hidden rounded-full bg-[var(--color-bg-subtle)]"
              role="img"
              aria-label="本月預約狀態比例長條圖"
            >
              {DISTRIBUTION_STATUSES.map((status) => {
                const count = metrics.countsByStatus[status] ?? 0;
                if (count <= 0) return null;
                const percent = (count / totalDistCount) * 100;
                const meta = BOOKING_STATUS_UI_META[status];
                return (
                  <div
                    key={status}
                    style={{
                      width: `${percent}%`,
                      backgroundColor: meta.borderColor,
                    }}
                    title={`${meta.label}：${count} 筆 (${percent.toFixed(0)}%)`}
                  />
                );
              })}
            </div>

            <div className="mt-3.5 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
              {DISTRIBUTION_STATUSES.map((status) => {
                const count = metrics.countsByStatus[status] ?? 0;
                const meta = BOOKING_STATUS_UI_META[status];
                const pct =
                  totalDistCount > 0
                    ? Math.round((count / totalDistCount) * 100)
                    : 0;
                return (
                  <div
                    key={status}
                    className="flex items-center gap-2 rounded-xl bg-[var(--color-bg-canvas)] px-3 py-2"
                  >
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: meta.borderColor }}
                    />
                    <div className="min-w-0">
                      <p className="truncate text-xs font-medium text-[var(--color-text-secondary)]">
                        {meta.label}
                      </p>
                      <p className="text-sm font-semibold text-[var(--color-text-primary)] tabular-nums">
                        {count} 筆{" "}
                        <span className="text-xs font-normal text-[var(--color-text-muted)]">
                          ({pct}%)
                        </span>
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
