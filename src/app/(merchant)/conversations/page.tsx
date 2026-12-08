"use client";

import React, { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  Bot,
  ExternalLink,
  MessageSquareHeart,
  Search,
  UserCheck,
} from "lucide-react";
import {
  API_ROUTES,
  VALIDATION_CONSTANTS,
  type AiQuotaSummaryDto,
  type CustomerListItemDto,
  type DashboardMetricsResponse,
  type ListCustomersResponse,
  type TenantDetailDto,
  type ToggleTakeoverRequest,
  type ToggleTakeoverResponse,
} from "@contracts/api";
import {
  formatRelativeTime,
  formatRemainingCountdown,
  getFriendlyErrorMessage,
  merchantFetch,
} from "@/components/merchant/apiClient";
import {
  ErrorRetryCard,
  MerchantSwitch,
  useToast,
} from "@/components/merchant/MerchantUi";

type ConversationFilter = "all" | "needs_attention" | "takeover";

function ConversationsSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="載入對話管理中">
      <div className="h-8 w-44 rounded-lg skeleton-warm" />
      <div className="card-boutique space-y-3 p-4">
        <div className="h-4 w-48 rounded skeleton-warm" />
        <div className="h-3 w-full rounded-full skeleton-warm" />
      </div>
      <div className="space-y-3">
        {Array.from({ length: 4 }).map((_, idx) => (
          <div key={idx} className="card-boutique h-24 skeleton-warm" />
        ))}
      </div>
    </div>
  );
}

function ConversationsPageInner() {
  const searchParams = useSearchParams();
  const initialFilterParam = searchParams.get("filter");
  const initialSearchParam = searchParams.get("search") ?? "";

  const { showToast } = useToast();
  const [filter, setFilter] = useState<ConversationFilter>(
    initialFilterParam === "needs_attention"
      ? "needs_attention"
      : initialFilterParam === "takeover"
        ? "takeover"
        : "all"
  );
  const [searchQuery, setSearchQuery] = useState(initialSearchParam);

  const [customers, setCustomers] = useState<ReadonlyArray<CustomerListItemDto>>(
    []
  );
  const [quota, setQuota] = useState<AiQuotaSummaryDto | null>(null);
  const [lineConfigured, setLineConfigured] = useState(true);
  const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(new Set());

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{
    readonly message: string;
    readonly traceId: string | null;
  } | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [customersRes, metricsRes, tenantRes] = await Promise.all([
        merchantFetch<ListCustomersResponse>(
          `${API_ROUTES.MERCHANT_CUSTOMERS}?pageSize=100`
        ),
        merchantFetch<DashboardMetricsResponse>(
          API_ROUTES.MERCHANT_DASHBOARD_METRICS
        ),
        merchantFetch<TenantDetailDto>(API_ROUTES.MERCHANT_TENANT),
      ]);

      setCustomers(customersRes.customers);
      setQuota(metricsRes.aiQuota);
      setLineConfigured(tenantRes.lineConfigured);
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

  const needsAttentionCount = useMemo(
    () => customers.filter((c) => c.needsAttention).length,
    [customers]
  );

  const takeoverCount = useMemo(
    () => customers.filter((c) => c.humanTakeoverActive).length,
    [customers]
  );

  const sortedAndFiltered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return [...customers]
      .filter((c) => {
        if (filter === "needs_attention" && !c.needsAttention) return false;
        if (filter === "takeover" && !c.humanTakeoverActive) return false;
        if (q) {
          const nameMatch = c.displayName.toLowerCase().includes(q);
          const previewMatch = (c.lastMessagePreview ?? "")
            .toLowerCase()
            .includes(q);
          if (!nameMatch && !previewMatch) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (a.needsAttention !== b.needsAttention) {
          return a.needsAttention ? -1 : 1;
        }
        const tA = a.lastInteractionAt
          ? new Date(a.lastInteractionAt).getTime()
          : 0;
        const tB = b.lastInteractionAt
          ? new Date(b.lastInteractionAt).getTime()
          : 0;
        return tB - tA;
      });
  }, [customers, filter, searchQuery]);

  const handleToggleTakeover = async (
    customer: CustomerListItemDto,
    enableHuman: boolean
  ) => {
    if (pendingIds.has(customer.id)) return;

    const previousState = customer;
    const optimisticUntil = enableHuman
      ? new Date(
          Date.now() +
            VALIDATION_CONSTANTS.HUMAN_TAKEOVER_DEFAULT_HOURS * 3_600_000
        ).toISOString()
      : null;

    // Lock this row & apply optimistic update
    setPendingIds((prev) => new Set(prev).add(customer.id));
    setCustomers((prev) =>
      prev.map((c) =>
        c.id === customer.id
          ? {
              ...c,
              humanTakeoverActive: enableHuman,
              humanTakeoverUntil: optimisticUntil,
            }
          : c
      )
    );

    try {
      const url = API_ROUTES.MERCHANT_CUSTOMER_TAKEOVER.replace(
        "[customerId]",
        encodeURIComponent(customer.id)
      );
      const payload: ToggleTakeoverRequest = {
        mode: enableHuman ? "ENABLE" : "DISABLE",
        durationHours: VALIDATION_CONSTANTS.HUMAN_TAKEOVER_DEFAULT_HOURS,
      };
      const res = await merchantFetch<ToggleTakeoverResponse>(url, {
        method: "POST",
        body: JSON.stringify(payload),
      });

      setCustomers((prev) =>
        prev.map((c) =>
          c.id === customer.id
            ? {
                ...c,
                humanTakeoverActive: res.humanTakeoverActive,
                humanTakeoverUntil: res.humanTakeoverUntil,
                humanTakeoverReason: res.humanTakeoverReason,
              }
            : c
        )
      );

      showToast(
        res.humanTakeoverActive
          ? "已切換為人工模式，AI 將對該客人靜默 24 小時，您可隨時重新開啟"
          : "已恢復 AI 24 小時自動回覆服務",
        "success"
      );
    } catch (err) {
      // Automatic rollback on failure
      setCustomers((prev) =>
        prev.map((c) => (c.id === customer.id ? previousState : c))
      );
      const friendly = getFriendlyErrorMessage(err);
      showToast(
        friendly.message || "狀態更新失敗，請稍後再試",
        "error",
        friendly.traceId
      );
    } finally {
      setPendingIds((prev) => {
        const next = new Set(prev);
        next.delete(customer.id);
        return next;
      });
    }
  };

  if (loading) {
    return <ConversationsSkeleton />;
  }

  if (error) {
    return (
      <div className="space-y-4">
        <h1 className="text-[22px] font-bold leading-[30px]">
          AI 自動回覆與人工接管
        </h1>
        <ErrorRetryCard
          message={error.message}
          traceId={error.traceId}
          onRetry={() => void loadData()}
        />
      </div>
    );
  }

  const usagePercent = quota ? Math.min(100, Math.max(0, quota.usagePercent)) : 0;
  const isExhausted = quota ? quota.isExhausted || usagePercent >= 100 : false;
  const isNearLimit = quota ? !isExhausted && (quota.isNearLimit || usagePercent >= 80) : false;

  const progressColor = isExhausted
    ? "#DC2626"
    : isNearLimit
      ? "#F59E0B"
      : "#B86B5A";

  return (
    <div className="space-y-4">
      <h1 className="text-[22px] font-bold leading-[30px] text-[var(--color-text-primary)]">
        AI 自動回覆與人工接管
      </h1>

      {/* Top AI Quota Card */}
      {quota ? (
        <section
          aria-label="本月 AI 自動回覆額度"
          className={`card-boutique p-4 ${
            isExhausted
              ? "border-[#FCA5A5] bg-[#FEF2F2]"
              : isNearLimit
                ? "border-[#F59E0B]/50 bg-[#FFFBEB]"
                : ""
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Bot className="h-4 w-4 text-[var(--color-primary)]" />
              <span className="text-sm font-semibold text-[var(--color-text-primary)]">
                本月 AI 自動回覆額度
              </span>
            </div>
            <span className="text-sm font-bold text-[var(--color-text-primary)] tabular-nums">
              {quota.usedCount.toLocaleString("zh-TW")} /{" "}
              {quota.quotaLimit.toLocaleString("zh-TW")} 則
              <span className="ml-1.5 text-xs font-medium text-[var(--color-text-secondary)]">
                ({usagePercent.toFixed(0)}%)
              </span>
            </span>
          </div>

          <div className="mt-2.5 h-2.5 w-full overflow-hidden rounded-full bg-[var(--color-bg-subtle)]">
            <div
              className="h-full rounded-full transition-all duration-300"
              style={{
                width: `${usagePercent}%`,
                backgroundColor: progressColor,
              }}
            />
          </div>

          {isExhausted ? (
            <p className="mt-2 flex items-center gap-1.5 text-xs font-semibold text-[#DC2626]">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              本月 AI 額度已用盡，目前暫停自動回覆（仍保留免費 LIFF 預約卡片導流），可升級方案或改為手動回覆。
            </p>
          ) : isNearLimit ? (
            <p className="mt-2 flex items-center gap-1.5 text-xs font-medium text-[#B45309]">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              即將達本月上限，達 100% 時將自動切換為安全降級模式。
            </p>
          ) : (
            <p className="mt-1.5 text-xs text-[var(--color-text-secondary)]">
              帳單週期：{quota.billingMonth} · 開啟單一客人人工接管後 AI 將自動靜默 24 小時
            </p>
          )}
        </section>
      ) : null}

      {/* Filter Tabs & Search */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div
          role="tablist"
          aria-label="對話篩選"
          className="flex gap-2 overflow-x-auto pb-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={filter === "all"}
            onClick={() => setFilter("all")}
            className={`inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-full border px-4 text-sm font-medium transition-colors ${
              filter === "all"
                ? "border-[var(--color-primary)] bg-[var(--color-primary)] text-white"
                : "border-[var(--color-border-default)] bg-white text-[var(--color-text-secondary)]"
            }`}
          >
            全部對話
            <span className="text-xs opacity-80 tabular-nums">
              ({customers.length})
            </span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={filter === "needs_attention"}
            onClick={() => setFilter("needs_attention")}
            className={`inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-full border px-4 text-sm font-medium transition-colors ${
              filter === "needs_attention"
                ? "border-[#B91C1C] bg-[#B91C1C] text-white"
                : "border-[var(--color-border-default)] bg-white text-[var(--color-text-secondary)]"
            }`}
          >
            需人工接手
            {needsAttentionCount > 0 ? (
              <span
                className={`inline-flex h-5 min-w-[20px] items-center justify-center rounded-full px-1.5 text-[11px] font-bold tabular-nums ${
                  filter === "needs_attention"
                    ? "bg-white text-[#B91C1C]"
                    : "bg-[#EF4444] text-white"
                }`}
              >
                {needsAttentionCount}
              </span>
            ) : null}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={filter === "takeover"}
            onClick={() => setFilter("takeover")}
            className={`inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-full border px-4 text-sm font-medium transition-colors ${
              filter === "takeover"
                ? "border-[#7E22CE] bg-[#7E22CE] text-white"
                : "border-[var(--color-border-default)] bg-white text-[var(--color-text-secondary)]"
            }`}
          >
            人工接管中
            <span className="text-xs opacity-80 tabular-nums">
              ({takeoverCount})
            </span>
          </button>
        </div>

        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--color-text-muted)]" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="搜尋客人名稱或訊息..."
            className="min-h-[44px] w-full rounded-xl border border-[var(--color-border-default)] bg-white pl-9 pr-3 text-sm"
          />
        </div>
      </div>

      {/* Customer List */}
      {customers.length === 0 ? (
        <div className="card-boutique flex flex-col items-center gap-3 px-6 py-10 text-center">
          <MessageSquareHeart className="h-9 w-9 text-[var(--color-primary)]/70" />
          <p className="text-sm font-semibold text-[var(--color-text-primary)]">
            還沒有收到客人訊息！
          </p>
          <p className="max-w-md text-xs leading-relaxed text-[var(--color-text-secondary)]">
            {lineConfigured
              ? "把您的 LINE 官方帳號連結放到 IG 簡介，讓 AI 開始幫您 24 小時接單吧！"
              : "您尚未完成 LINE 官方帳號綁定，完成後即可開始自動接待客人。"}
          </p>
          {!lineConfigured ? (
            <Link
              href="/onboarding/line"
              className="mt-1 inline-flex min-h-[44px] items-center justify-center rounded-xl bg-[#B86B5A] px-5 text-sm font-semibold text-white hover:bg-[#9E5747]"
            >
              前往綁定 LINE OA
            </Link>
          ) : null}
        </div>
      ) : sortedAndFiltered.length === 0 ? (
        <div className="card-boutique flex flex-col items-center gap-3 px-6 py-8 text-center">
          <p className="text-sm font-medium text-[var(--color-text-secondary)]">
            目前沒有符合篩選條件的客人對話
          </p>
          <button
            type="button"
            onClick={() => {
              setFilter("all");
              setSearchQuery("");
            }}
            className="inline-flex min-h-[44px] items-center rounded-xl border border-[var(--color-border-default)] bg-white px-4 text-sm font-medium text-[var(--color-text-primary)]"
          >
            顯示全部對話
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          {sortedAndFiltered.map((customer) => {
            const isPending = pendingIds.has(customer.id);
            const countdown = customer.humanTakeoverActive
              ? formatRemainingCountdown(customer.humanTakeoverUntil)
              : null;
            const initialChar = customer.displayName.slice(0, 1) || "客";

            return (
              <article
                key={customer.id}
                className={`card-boutique overflow-hidden p-4 transition-colors ${
                  customer.needsAttention
                    ? "border-[#FCA5A5]"
                    : ""
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  {/* Left: Avatar & Info */}
                  <div className="flex min-w-0 flex-1 items-start gap-3">
                    <div
                      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--color-primary-soft)] text-sm font-bold text-[var(--color-primary)]"
                      aria-hidden="true"
                    >
                      {initialChar}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="truncate text-[16px] font-semibold text-[var(--color-text-primary)]">
                          {customer.displayName}
                        </h2>
                        <span className="text-xs text-[var(--color-text-muted)] tabular-nums">
                          {formatRelativeTime(customer.lastInteractionAt)}
                        </span>
                      </div>

                      {/* Status Badge */}
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        {customer.humanTakeoverActive ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-[#F3E8FF] px-2.5 py-0.5 text-xs font-medium text-[#7E22CE] tabular-nums">
                            <UserCheck className="h-3.5 w-3.5" />
                            人工接管中
                            {countdown ? ` · AI 靜默剩餘 ${countdown}` : ""}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-full bg-[#E0F2FE] px-2.5 py-0.5 text-xs font-medium text-[#0369A1]">
                            <Bot className="h-3.5 w-3.5" />
                            AI 服務中
                          </span>
                        )}

                        {customer.needsAttention ? (
                          <span className="inline-flex items-center rounded-full bg-[#FEE2E2] px-2.5 py-0.5 text-xs font-semibold text-[#B91C1C]">
                            需人工接手
                          </span>
                        ) : null}

                        {customer.phoneMasked ? (
                          <span className="text-xs text-[var(--color-text-muted)] tabular-nums">
                            {customer.phoneMasked}
                          </span>
                        ) : null}
                      </div>

                      {/* Last Message Preview */}
                      <p className="mt-2 truncate text-sm text-[var(--color-text-secondary)]">
                        {customer.lastMessagePreview ?? "尚無最近對話摘要"}
                      </p>
                    </div>
                  </div>

                  {/* Right: Optimistic Takeover Switch */}
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    <MerchantSwitch
                      checked={customer.humanTakeoverActive}
                      loading={isPending}
                      disabled={isPending}
                      label={`切換 ${customer.displayName} 人工接管模式`}
                      onChange={(next) =>
                        void handleToggleTakeover(customer, next)
                      }
                    />
                    <span className="text-[11px] font-medium text-[var(--color-text-secondary)]">
                      {customer.humanTakeoverActive ? "人工接管" : "AI 回覆"}
                    </span>
                  </div>
                </div>

                {/* Needs Attention Red Strip */}
                {customer.needsAttention ? (
                  <div className="mt-3 flex flex-col gap-2 rounded-xl bg-[#FEE2E2] px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between">
                    <p className="text-xs font-medium text-[#B91C1C]">
                      {customer.humanTakeoverReason ??
                        "AI 偵測到客人詢問特殊需求或客訴，建議您親自回覆"}
                    </p>
                    <a
                      href="https://chat.line.biz/"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-xl bg-white px-3.5 text-xs font-semibold text-[#B91C1C] shadow-xs hover:bg-[#FEF2F2]"
                    >
                      開啟 LINE 官方帳號回覆
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function ConversationsPage() {
  return (
    <Suspense fallback={<ConversationsSkeleton />}>
      <ConversationsPageInner />
    </Suspense>
  );
}
