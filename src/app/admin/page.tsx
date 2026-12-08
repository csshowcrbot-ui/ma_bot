"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Bot,
  Building2,
  CheckCircle2,
  Cpu,
  Link2,
  LogIn,
  LogOut,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import {
  API_ROUTES,
  PLAN_QUOTA_DEFAULTS,
  type AdminListTenantsResponse,
  type AdminTenantOverviewDto,
  type AdminUpdateTenantPlanRequest,
  type AdminUpdateTenantPlanResponse,
  type TenantPlan,
  type TenantStatus,
} from "@contracts/api";
import {
  getFriendlyErrorMessage,
  MerchantApiError,
  merchantFetch,
} from "@/components/merchant/apiClient";
import {
  ErrorRetryCard,
  MerchantModal,
  Spinner,
  ToastProvider,
  useToast,
} from "@/components/merchant/MerchantUi";

type StatusFilter = "ALL" | TenantStatus;

const TENANT_STATUS_META: Readonly<
  Record<
    TenantStatus,
    {
      readonly label: string;
      readonly bgColor: string;
      readonly fgColor: string;
    }
  >
> = {
  ACTIVE: {
    label: "營運中 (ACTIVE)",
    bgColor: "#DCFCE7",
    fgColor: "#15803D",
  },
  TRIAL: {
    label: "試用中 (TRIAL)",
    bgColor: "#FEF3C7",
    fgColor: "#B45309",
  },
  SUSPENDED: {
    label: "已停權 (SUSPENDED)",
    bgColor: "#FEE2E2",
    fgColor: "#B91C1C",
  },
};

const FILTER_OPTIONS: ReadonlyArray<{
  readonly value: StatusFilter;
  readonly label: string;
}> = [
  { value: "ALL", label: "全部" },
  { value: "ACTIVE", label: "ACTIVE" },
  { value: "TRIAL", label: "TRIAL" },
  { value: "SUSPENDED", label: "SUSPENDED" },
];

function formatCreatedDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "--";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}/${m}/${day}`;
}

function getQuotaBarColor(usagePercent: number, isExhausted: boolean): string {
  if (isExhausted || usagePercent >= 100) return "#DC2626";
  if (usagePercent >= 80) return "#F59E0B";
  return "#B86B5A";
}

function TenantStatusBadge({ status }: { readonly status: TenantStatus }) {
  const meta = TENANT_STATUS_META[status];
  return (
    <span
      className="inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium whitespace-nowrap"
      style={{ backgroundColor: meta.bgColor, color: meta.fgColor }}
    >
      {meta.label}
    </span>
  );
}

function AdminSkeleton() {
  return (
    <div className="space-y-5" aria-busy="true" aria-label="載入平台租戶資料中">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
        {Array.from({ length: 4 }).map((_, idx) => (
          <div key={idx} className="card-boutique space-y-3 p-4">
            <div className="h-4 w-24 rounded skeleton-warm" />
            <div className="h-8 w-28 rounded skeleton-warm" />
            <div className="h-3.5 w-36 rounded skeleton-warm" />
          </div>
        ))}
      </div>
      <div className="card-boutique space-y-3 p-5">
        <div className="h-11 w-full rounded-xl skeleton-warm" />
        {Array.from({ length: 4 }).map((_, idx) => (
          <div key={idx} className="h-16 w-full rounded-xl skeleton-warm" />
        ))}
      </div>
    </div>
  );
}

function ManageTenantModal({
  tenant,
  onClose,
  onUpdated,
}: {
  readonly tenant: AdminTenantOverviewDto | null;
  readonly onClose: () => void;
  readonly onUpdated: () => void;
}) {
  const { showToast } = useToast();
  const [plan, setPlan] = useState<TenantPlan>("BASIC");
  const [status, setStatus] = useState<TenantStatus>("ACTIVE");
  const [customQuotaStr, setCustomQuotaStr] = useState("");
  const [quotaError, setQuotaError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!tenant) return;
    setPlan(tenant.plan);
    setStatus(tenant.status);
    setCustomQuotaStr("");
    setQuotaError(null);
  }, [tenant]);

  if (!tenant) return null;

  const defaultPlanConfig = PLAN_QUOTA_DEFAULTS[plan];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setQuotaError(null);

    let customQuotaLimit: number | undefined;
    const trimmedQuota = customQuotaStr.trim();
    if (trimmedQuota.length > 0) {
      if (!/^\d+$/.test(trimmedQuota)) {
        setQuotaError("請輸入 100 至 100,000 之間的正整數額度上限");
        return;
      }
      const parsed = Number(trimmedQuota);
      if (parsed < 100 || parsed > 100000) {
        setQuotaError("請輸入 100 至 100,000 之間的正整數額度上限");
        return;
      }
      customQuotaLimit = parsed;
    }

    setSubmitting(true);
    try {
      const url = API_ROUTES.ADMIN_TENANT_PLAN.replace(
        "[tenantId]",
        encodeURIComponent(tenant.id)
      );
      const payload: AdminUpdateTenantPlanRequest = {
        plan,
        status,
        ...(customQuotaLimit !== undefined ? { customQuotaLimit } : {}),
      };
      const updated = await merchantFetch<AdminUpdateTenantPlanResponse>(url, {
        method: "PATCH",
        body: JSON.stringify(payload),
      });
      showToast(
        `已更新「${tenant.name}」為 ${updated.plan} / ${updated.status}（月額度 ${updated.monthlyQuotaLimit.toLocaleString("zh-TW")} 則）`,
        "success"
      );
      onUpdated();
      onClose();
    } catch (err) {
      const friendly = getFriendlyErrorMessage(err);
      showToast(friendly.message, "error", friendly.traceId);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <MerchantModal
      open={Boolean(tenant)}
      onClose={onClose}
      title="管理租戶方案與狀態"
      subtitle={`${tenant.name}（${tenant.slug}）`}
    >
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        {/* Tenant Status */}
        <div>
          <p className="mb-1.5 text-xs font-medium text-[var(--color-text-secondary)]">
            租戶狀態 *
          </p>
          <div className="grid grid-cols-3 gap-2">
            {(["TRIAL", "ACTIVE", "SUSPENDED"] as const).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setStatus(s)}
                className={`min-h-[44px] rounded-xl border px-2 text-xs font-semibold transition-colors ${
                  status === s
                    ? "border-[var(--color-primary)] bg-[var(--color-primary-soft)] text-[var(--color-primary)]"
                    : "border-[var(--color-border-default)] bg-white text-[var(--color-text-secondary)]"
                }`}
              >
                {s === "TRIAL"
                  ? "試用 (TRIAL)"
                  : s === "ACTIVE"
                    ? "營運 (ACTIVE)"
                    : "停權 (SUSPENDED)"}
              </button>
            ))}
          </div>
          {status === "SUSPENDED" ? (
            <p className="mt-1.5 text-xs font-medium text-[#DC2626]">
              停權後該租戶將暫停 LINE AI 自動回覆與 LIFF 線上預約服務。
            </p>
          ) : null}
        </div>

        {/* Subscription Plan */}
        <div>
          <p className="mb-1.5 text-xs font-medium text-[var(--color-text-secondary)]">
            訂閱方案 *
          </p>
          <div className="grid grid-cols-2 gap-2.5">
            {(["BASIC", "PRO"] as const).map((p) => {
              const cfg = PLAN_QUOTA_DEFAULTS[p];
              return (
                <button
                  key={p}
                  type="button"
                  onClick={() => setPlan(p)}
                  className={`flex min-h-[72px] flex-col items-start justify-center rounded-xl border p-3 text-left transition-colors ${
                    plan === p
                      ? "border-[var(--color-primary)] bg-[var(--color-primary-soft)]/70 text-[var(--color-text-primary)]"
                      : "border-[var(--color-border-default)] bg-white text-[var(--color-text-secondary)]"
                  }`}
                >
                  <span className="text-sm font-bold tabular-nums">
                    {p} · NT${cfg.priceTwd}/月
                  </span>
                  <span className="mt-0.5 text-xs opacity-80 tabular-nums">
                    {cfg.maxStaffSlots} 位設計師 ·{" "}
                    {cfg.monthlyAiQuota.toLocaleString("zh-TW")} 則 AI
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Optional Custom Monthly AI Quota */}
        <div>
          <label
            htmlFor="admin-custom-quota"
            className="mb-1 block text-xs font-medium text-[var(--color-text-secondary)]"
          >
            自訂本月 AI 額度上限（選填）
          </label>
          <input
            id="admin-custom-quota"
            type="number"
            inputMode="numeric"
            min={100}
            max={100000}
            value={customQuotaStr}
            onChange={(e) => {
              setCustomQuotaStr(e.target.value);
              setQuotaError(null);
            }}
            placeholder={`留空則套用方案預設 ${defaultPlanConfig.monthlyAiQuota.toLocaleString("zh-TW")} 則`}
            className="min-h-[44px] w-full rounded-xl border border-[var(--color-border-default)] bg-white px-3 text-sm tabular-nums"
          />
          <p className="mt-1 text-xs text-[var(--color-text-muted)] tabular-nums">
            目前本月已使用：{tenant.aiQuota.usedCount.toLocaleString("zh-TW")} /{" "}
            {tenant.aiQuota.quotaLimit.toLocaleString("zh-TW")} 則
          </p>
          {quotaError ? (
            <p className="mt-1 text-xs font-medium text-[#DC2626]">
              {quotaError}
            </p>
          ) : null}
        </div>

        <div className="flex gap-2 pt-1">
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="min-h-[48px] flex-1 rounded-xl border border-[var(--color-border-default)] bg-white text-sm font-medium text-[var(--color-text-secondary)]"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-xl bg-[#B86B5A] text-sm font-semibold text-white transition-colors hover:bg-[#9E5747] disabled:cursor-not-allowed disabled:opacity-60"
          >
            {submitting ? <Spinner /> : null}
            {submitting ? "儲存更新中..." : "確認更新設定"}
          </button>
        </div>
      </form>
    </MerchantModal>
  );
}

function AdminDashboardInner() {
  const router = useRouter();
  const { showToast } = useToast();

  const [tenants, setTenants] = useState<ReadonlyArray<AdminTenantOverviewDto>>(
    []
  );
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [authBlocked, setAuthBlocked] = useState(false);
  const [error, setError] = useState<{
    readonly message: string;
    readonly traceId: string | null;
  } | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("ALL");
  const [editingTenant, setEditingTenant] =
    useState<AdminTenantOverviewDto | null>(null);

  const loadTenants = useCallback(async (isManualRefresh = false) => {
    if (isManualRefresh) setRefreshing(true);
    else setLoading(true);
    setError(null);
    setAuthBlocked(false);

    try {
      const res = await merchantFetch<AdminListTenantsResponse>(
        API_ROUTES.ADMIN_TENANTS
      );
      setTenants(res.tenants);
    } catch (err) {
      if (
        err instanceof MerchantApiError &&
        (err.status === 401 ||
          err.status === 403 ||
          err.code === "UNAUTHORIZED" ||
          err.code === "FORBIDDEN")
      ) {
        setAuthBlocked(true);
      } else {
        const friendly = getFriendlyErrorMessage(err);
        setError({ message: friendly.message, traceId: friendly.traceId });
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadTenants(false);
  }, [loadTenants]);

  const handleLogout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await fetch("/api/auth/logout", {
        method: "POST",
        credentials: "same-origin",
      });
      router.push("/login");
    } catch {
      showToast("登出時發生異常，請重試", "error");
      setLoggingOut(false);
    }
  };

  const stats = useMemo(() => {
    let activeCount = 0;
    let trialCount = 0;
    let suspendedCount = 0;
    let lineConfiguredCount = 0;
    let totalAiReplies = 0;
    let totalInputTokens = 0;
    let totalOutputTokens = 0;

    for (const t of tenants) {
      if (t.status === "ACTIVE") activeCount += 1;
      else if (t.status === "TRIAL") trialCount += 1;
      else if (t.status === "SUSPENDED") suspendedCount += 1;

      if (t.lineConfigured) lineConfiguredCount += 1;
      totalAiReplies += t.aiQuota.usedCount;
      totalInputTokens += t.totalInputTokens;
      totalOutputTokens += t.totalOutputTokens;
    }

    return {
      total: tenants.length,
      activeCount,
      trialCount,
      suspendedCount,
      lineConfiguredCount,
      totalAiReplies,
      totalInputTokens,
      totalOutputTokens,
      totalTokens: totalInputTokens + totalOutputTokens,
    };
  }, [tenants]);

  const filteredTenants = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return tenants.filter((t) => {
      if (statusFilter !== "ALL" && t.status !== statusFilter) return false;
      if (q) {
        const nameMatch = t.name.toLowerCase().includes(q);
        const slugMatch = t.slug.toLowerCase().includes(q);
        if (!nameMatch && !slugMatch) return false;
      }
      return true;
    });
  }, [tenants, statusFilter, searchQuery]);

  return (
    <div className="min-h-dvh bg-[var(--color-bg-canvas)] text-[var(--color-text-primary)]">
      {/* Top Navigation Bar */}
      <header className="sticky top-0 z-30 border-b border-[var(--color-border-default)] bg-[var(--color-bg-surface)]/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1200px] flex-wrap items-center justify-between gap-3 px-4 py-3 md:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#B86B5A] text-white">
              <Sparkles className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <p className="truncate text-sm font-bold text-[var(--color-text-primary)] sm:text-base">
                美約助手 AI · 平台管理後台（SYS_ADMIN）
              </p>
              <p className="truncate text-xs text-[var(--color-text-secondary)]">
                全站多租戶訂閱方案、AI 額度與用量監控中心
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={loading || refreshing}
              onClick={() => void loadTenants(true)}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[var(--color-border-default)] bg-white px-3.5 text-sm font-medium text-[var(--color-text-primary)] transition-colors hover:border-[#B86B5A] hover:text-[#B86B5A] disabled:opacity-60"
            >
              <RefreshCw
                className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`}
              />
              <span className="hidden sm:inline">重新整理</span>
            </button>

            <button
              type="button"
              disabled={loggingOut}
              onClick={() => void handleLogout()}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[var(--color-border-default)] bg-[var(--color-bg-canvas)] px-3.5 text-sm font-medium text-[var(--color-text-secondary)] transition-colors hover:border-[#DC2626] hover:text-[#DC2626] disabled:opacity-60"
            >
              {loggingOut ? <Spinner /> : <LogOut className="h-4 w-4" />}
              <span>登出</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1200px] space-y-5 px-4 py-6 md:px-6 lg:px-8">
        {loading ? (
          <AdminSkeleton />
        ) : authBlocked ? (
          <div
            role="alert"
            className="card-boutique mx-auto flex max-w-lg flex-col items-center gap-4 border-[#F59E0B]/50 bg-white p-8 text-center"
          >
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[#FEF3C7] text-[#B45309]">
              <ShieldAlert className="h-7 w-7" />
            </div>
            <div className="space-y-1.5">
              <h1 className="text-[18px] font-bold text-[var(--color-text-primary)]">
                請以系統管理員（SYS_ADMIN）帳號登入
              </h1>
              <p className="text-sm text-[var(--color-text-secondary)]">
                此頁面僅限平台系統管理員存取，請使用管理員帳號登入後再進入。
              </p>
            </div>
            <Link
              href="/login"
              className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl bg-[#B86B5A] px-6 text-sm font-semibold text-white transition-colors hover:bg-[#9E5747]"
            >
              <LogIn className="h-4 w-4" />
              前往登入
            </Link>
          </div>
        ) : error ? (
          <ErrorRetryCard
            message={error.message}
            traceId={error.traceId}
            onRetry={() => void loadTenants(false)}
          />
        ) : (
          <>
            {/* 4 Platform KPI Cards */}
            <section aria-label="全站營運統計指標">
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
                <div className="card-boutique flex flex-col justify-between p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-[var(--color-text-secondary)]">
                      總租戶數
                    </span>
                    <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--color-primary-soft)] text-[var(--color-primary)]">
                      <Building2 className="h-4 w-4" />
                    </span>
                  </div>
                  <p className="mt-2 text-[26px] font-bold leading-tight text-[var(--color-text-primary)] tabular-nums">
                    {stats.total.toLocaleString("zh-TW")}
                    <span className="ml-1 text-sm font-medium text-[var(--color-text-secondary)]">
                      間
                    </span>
                  </p>
                  <p className="mt-1.5 text-xs text-[var(--color-text-secondary)] tabular-nums">
                    營運 {stats.activeCount} · 試用 {stats.trialCount} · 停權{" "}
                    {stats.suspendedCount}
                  </p>
                </div>

                <div className="card-boutique flex flex-col justify-between p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-[var(--color-text-secondary)]">
                      LINE 已綁定店家數
                    </span>
                    <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#DCFCE7] text-[#15803D]">
                      <Link2 className="h-4 w-4" />
                    </span>
                  </div>
                  <p className="mt-2 text-[26px] font-bold leading-tight text-[var(--color-text-primary)] tabular-nums">
                    {stats.lineConfiguredCount.toLocaleString("zh-TW")}
                    <span className="ml-1 text-sm font-medium text-[var(--color-text-secondary)]">
                      / {stats.total}
                    </span>
                  </p>
                  <p className="mt-1.5 text-xs text-[var(--color-text-secondary)] tabular-nums">
                    綁定率{" "}
                    {stats.total > 0
                      ? `${Math.round((stats.lineConfiguredCount / stats.total) * 100)}%`
                      : "0%"}
                  </p>
                </div>

                <div className="card-boutique flex flex-col justify-between p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-[var(--color-text-secondary)]">
                      本月全站 AI 回覆總則數
                    </span>
                    <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#E0F2FE] text-[#0369A1]">
                      <Bot className="h-4 w-4" />
                    </span>
                  </div>
                  <p className="mt-2 text-[26px] font-bold leading-tight text-[var(--color-text-primary)] tabular-nums">
                    {stats.totalAiReplies.toLocaleString("zh-TW")}
                    <span className="ml-1 text-sm font-medium text-[var(--color-text-secondary)]">
                      則
                    </span>
                  </p>
                  <p className="mt-1.5 text-xs text-[var(--color-text-secondary)]">
                    全租戶當月累計 AI 對話次數
                  </p>
                </div>

                <div className="card-boutique flex flex-col justify-between p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-[var(--color-text-secondary)]">
                      本月全站 AI Token 總消耗
                    </span>
                    <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#FEF3C7] text-[#B45309]">
                      <Cpu className="h-4 w-4" />
                    </span>
                  </div>
                  <p className="mt-2 text-[24px] font-bold leading-tight text-[var(--color-text-primary)] tabular-nums">
                    {stats.totalTokens.toLocaleString("zh-TW")}
                  </p>
                  <p className="mt-1.5 text-xs text-[var(--color-text-secondary)] tabular-nums">
                    In {stats.totalInputTokens.toLocaleString("zh-TW")} · Out{" "}
                    {stats.totalOutputTokens.toLocaleString("zh-TW")}
                  </p>
                </div>
              </div>
            </section>

            {/* Search & Status Filter Bar */}
            <section
              aria-label="搜尋與篩選租戶"
              className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="relative w-full sm:max-w-xs">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--color-text-muted)]" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="搜尋店家名稱或 slug..."
                  className="min-h-[44px] w-full rounded-xl border border-[var(--color-border-default)] bg-white pl-9 pr-3 text-sm"
                />
              </div>

              <div
                role="tablist"
                aria-label="租戶狀態篩選"
                className="flex gap-2 overflow-x-auto pb-0.5"
              >
                {FILTER_OPTIONS.map((opt) => {
                  const active = statusFilter === opt.value;
                  const count =
                    opt.value === "ALL"
                      ? stats.total
                      : opt.value === "ACTIVE"
                        ? stats.activeCount
                        : opt.value === "TRIAL"
                          ? stats.trialCount
                          : stats.suspendedCount;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setStatusFilter(opt.value)}
                      className={`inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-full border px-4 text-sm font-medium transition-colors ${
                        active
                          ? "border-[#B86B5A] bg-[#B86B5A] text-white"
                          : "border-[var(--color-border-default)] bg-white text-[var(--color-text-secondary)] hover:border-[#B86B5A]/50"
                      }`}
                    >
                      <span>{opt.label}</span>
                      <span className="text-xs opacity-80 tabular-nums">
                        ({count})
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Tenant List (Empty / Desktop Table / Mobile Cards) */}
            {tenants.length === 0 ? (
              <div className="card-boutique flex flex-col items-center gap-2 px-6 py-12 text-center">
                <Building2 className="h-9 w-9 text-[var(--color-text-muted)]" />
                <p className="text-sm font-semibold text-[var(--color-text-primary)]">
                  目前尚無任何註冊租戶
                </p>
                <p className="text-xs text-[var(--color-text-secondary)]">
                  店家完成註冊後將會自動顯示於此管理清單。
                </p>
              </div>
            ) : filteredTenants.length === 0 ? (
              <div className="card-boutique flex flex-col items-center gap-3 px-6 py-10 text-center">
                <p className="text-sm font-medium text-[var(--color-text-secondary)]">
                  找不到符合搜尋或狀態條件的租戶
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery("");
                    setStatusFilter("ALL");
                  }}
                  className="inline-flex min-h-[44px] items-center rounded-xl border border-[var(--color-border-default)] bg-white px-4 text-sm font-medium text-[var(--color-text-primary)] hover:border-[#B86B5A]"
                >
                  清除篩選條件
                </button>
              </div>
            ) : (
              <>
                {/* Desktop Table (>= 768px) */}
                <div className="card-boutique hidden overflow-hidden md:block">
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-left text-sm">
                      <thead>
                        <tr className="border-b border-[var(--color-border-default)] bg-[var(--color-bg-canvas)] text-xs font-semibold text-[var(--color-text-secondary)]">
                          <th className="px-4 py-3">店家 / Slug</th>
                          <th className="px-4 py-3">LINE 綁定</th>
                          <th className="px-4 py-3">狀態</th>
                          <th className="px-4 py-3">方案與設計師</th>
                          <th className="px-4 py-3">本月 AI 額度</th>
                          <th className="px-4 py-3 text-right">操作</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--color-border-default)]">
                        {filteredTenants.map((tenant) => {
                          const pct = Math.min(
                            100,
                            Math.max(0, tenant.aiQuota.usagePercent)
                          );
                          const barColor = getQuotaBarColor(
                            pct,
                            tenant.aiQuota.isExhausted
                          );
                          return (
                            <tr
                              key={tenant.id}
                              className="transition-colors hover:bg-[var(--color-bg-canvas)]/60"
                            >
                              <td className="px-4 py-3.5">
                                <p className="font-semibold text-[var(--color-text-primary)]">
                                  {tenant.name}
                                </p>
                                <p className="mt-0.5 text-xs text-[var(--color-text-secondary)] tabular-nums">
                                  {tenant.slug} · 建立於{" "}
                                  {formatCreatedDate(tenant.createdAt)}
                                </p>
                              </td>

                              <td className="px-4 py-3.5">
                                {tenant.lineConfigured ? (
                                  <span className="inline-flex items-center gap-1 rounded-full bg-[#DCFCE7] px-2.5 py-0.5 text-xs font-medium text-[#15803D]">
                                    <CheckCircle2 className="h-3.5 w-3.5" />
                                    已綁定
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center rounded-full bg-[var(--color-bg-subtle)] px-2.5 py-0.5 text-xs font-medium text-[var(--color-text-secondary)]">
                                    未綁定
                                  </span>
                                )}
                              </td>

                              <td className="px-4 py-3.5">
                                <TenantStatusBadge status={tenant.status} />
                              </td>

                              <td className="px-4 py-3.5">
                                <p className="font-semibold text-[var(--color-text-primary)]">
                                  {tenant.plan}
                                </p>
                                <p className="text-xs text-[var(--color-text-secondary)] tabular-nums">
                                  {tenant.maxStaffSlots} 位設計師
                                </p>
                              </td>

                              <td className="min-w-[180px] px-4 py-3.5">
                                <div className="flex items-center justify-between text-xs tabular-nums">
                                  <span className="font-semibold text-[var(--color-text-primary)]">
                                    {tenant.aiQuota.usedCount.toLocaleString(
                                      "zh-TW"
                                    )}{" "}
                                    /{" "}
                                    {tenant.aiQuota.quotaLimit.toLocaleString(
                                      "zh-TW"
                                    )}
                                  </span>
                                  <span className="text-[var(--color-text-secondary)]">
                                    {pct.toFixed(0)}%
                                  </span>
                                </div>
                                <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-[var(--color-bg-subtle)]">
                                  <div
                                    className="h-full rounded-full transition-all"
                                    style={{
                                      width: `${pct}%`,
                                      backgroundColor: barColor,
                                    }}
                                  />
                                </div>
                              </td>

                              <td className="px-4 py-3.5 text-right">
                                <button
                                  type="button"
                                  onClick={() => setEditingTenant(tenant)}
                                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[var(--color-border-default)] bg-white px-3.5 text-xs font-semibold text-[var(--color-text-primary)] transition-colors hover:border-[#B86B5A] hover:text-[#B86B5A]"
                                >
                                  <SlidersHorizontal className="h-3.5 w-3.5" />
                                  管理方案與狀態
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Mobile Cards (< 768px) */}
                <div className="space-y-3 md:hidden">
                  {filteredTenants.map((tenant) => {
                    const pct = Math.min(
                      100,
                      Math.max(0, tenant.aiQuota.usagePercent)
                    );
                    const barColor = getQuotaBarColor(
                      pct,
                      tenant.aiQuota.isExhausted
                    );
                    return (
                      <article
                        key={tenant.id}
                        className="card-boutique space-y-3 p-4"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <h2 className="truncate text-[16px] font-semibold text-[var(--color-text-primary)]">
                              {tenant.name}
                            </h2>
                            <p className="mt-0.5 text-xs text-[var(--color-text-secondary)] tabular-nums">
                              {tenant.slug} · {formatCreatedDate(tenant.createdAt)}
                            </p>
                          </div>
                          <TenantStatusBadge status={tenant.status} />
                        </div>

                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="rounded-full bg-[var(--color-bg-subtle)] px-2.5 py-0.5 font-semibold text-[var(--color-text-primary)] tabular-nums">
                            {tenant.plan} · {tenant.maxStaffSlots} 位設計師
                          </span>
                          {tenant.lineConfigured ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-[#DCFCE7] px-2.5 py-0.5 font-medium text-[#15803D]">
                              <ShieldCheck className="h-3.5 w-3.5" />
                              LINE 已綁定
                            </span>
                          ) : (
                            <span className="rounded-full bg-[var(--color-bg-subtle)] px-2.5 py-0.5 text-[var(--color-text-secondary)]">
                              LINE 未綁定
                            </span>
                          )}
                        </div>

                        <div>
                          <div className="flex items-center justify-between text-xs tabular-nums">
                            <span className="text-[var(--color-text-secondary)]">
                              本月 AI 額度
                            </span>
                            <span className="font-semibold text-[var(--color-text-primary)]">
                              {tenant.aiQuota.usedCount.toLocaleString("zh-TW")}{" "}
                              /{" "}
                              {tenant.aiQuota.quotaLimit.toLocaleString("zh-TW")}{" "}
                              則 ({pct.toFixed(0)}%)
                            </span>
                          </div>
                          <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-[var(--color-bg-subtle)]">
                            <div
                              className="h-full rounded-full"
                              style={{
                                width: `${pct}%`,
                                backgroundColor: barColor,
                              }}
                            />
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => setEditingTenant(tenant)}
                          className="inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl border border-[var(--color-primary)] bg-[var(--color-primary-soft)]/50 text-sm font-semibold text-[var(--color-primary)]"
                        >
                          <SlidersHorizontal className="h-4 w-4" />
                          管理方案與狀態
                        </button>
                      </article>
                    );
                  })}
                </div>
              </>
            )}
          </>
        )}
      </main>

      <ManageTenantModal
        tenant={editingTenant}
        onClose={() => setEditingTenant(null)}
        onUpdated={() => void loadTenants(true)}
      />
    </div>
  );
}

export default function AdminPage() {
  return (
    <ToastProvider>
      <AdminDashboardInner />
    </ToastProvider>
  );
}
