"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { CheckCircle2, ChevronRight, Link2, AlertCircle } from "lucide-react";
import { API_ROUTES, type TenantDetailDto } from "@contracts/api";
import {
  getFriendlyErrorMessage,
  merchantFetch,
} from "@/components/merchant/apiClient";
import { ErrorRetryCard } from "@/components/merchant/MerchantUi";
import { SettingsServicesTab } from "@/components/merchant/SettingsServicesTab";
import { SettingsHoursTab } from "@/components/merchant/SettingsHoursTab";
import { SettingsReminderTab } from "@/components/merchant/SettingsReminderTab";

type SettingsTab = "services" | "hours" | "reminder";

export default function SettingsPage() {
  const [activeTab, setActiveTab] = useState<SettingsTab>("services");
  const [tenant, setTenant] = useState<TenantDetailDto | null>(null);
  const [loadingTenant, setLoadingTenant] = useState(true);
  const [tenantError, setTenantError] = useState<{
    readonly message: string;
    readonly traceId: string | null;
  } | null>(null);

  const loadTenant = useCallback(async () => {
    setLoadingTenant(true);
    setTenantError(null);
    try {
      const res = await merchantFetch<TenantDetailDto>(
        API_ROUTES.MERCHANT_TENANT
      );
      setTenant(res);
    } catch (err) {
      const friendly = getFriendlyErrorMessage(err);
      setTenantError({ message: friendly.message, traceId: friendly.traceId });
    } finally {
      setLoadingTenant(false);
    }
  }, []);

  useEffect(() => {
    void loadTenant();
  }, [loadTenant]);

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-[22px] font-bold leading-[30px] text-[var(--color-text-primary)]">
          工作室設定
        </h1>
        <p className="mt-0.5 text-xs text-[var(--color-text-secondary)]">
          管理服務價目、每週營業時間、防爽約提醒與 LINE OA 連線
        </p>
      </div>

      {/* Top LINE OA Quick Card */}
      <Link
        href="/onboarding/line"
        className="card-boutique flex min-h-[72px] items-center justify-between gap-3 p-4 transition-colors hover:border-[var(--color-primary)]"
      >
        <div className="flex min-w-0 items-center gap-3">
          <div
            className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${
              tenant?.lineConfigured
                ? "bg-[#DCFCE7] text-[#15803D]"
                : "bg-[#FEF3C7] text-[#B45309]"
            }`}
          >
            <Link2 className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm font-semibold text-[var(--color-text-primary)]">
                LINE OA 綁定與連線測試
              </p>
              {!loadingTenant && tenant ? (
                tenant.lineConfigured ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-[#DCFCE7] px-2 py-0.5 text-[11px] font-medium text-[#15803D]">
                    <CheckCircle2 className="h-3 w-3" />
                    已連線
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-full bg-[#FEF3C7] px-2 py-0.5 text-[11px] font-medium text-[#B45309]">
                    <AlertCircle className="h-3 w-3" />
                    尚未綁定
                  </span>
                )
              ) : null}
            </div>
            <p className="mt-0.5 truncate text-xs text-[var(--color-text-secondary)]">
              {tenant?.lineConfigured
                ? "檢視專屬 Webhook URL、更新憑證或執行連線診斷"
                : "5 分鐘完成 LINE 官方帳號憑證與 Webhook 串接"}
            </p>
          </div>
        </div>
        <ChevronRight className="h-5 w-5 shrink-0 text-[var(--color-text-muted)]" />
      </Link>

      {/* 3 Segmented Tabs */}
      <div
        role="tablist"
        aria-label="設定分類"
        className="grid grid-cols-3 rounded-2xl bg-[var(--color-bg-subtle)] p-1"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "services"}
          onClick={() => setActiveTab("services")}
          className={`min-h-[44px] rounded-xl px-2 text-xs font-semibold transition-colors sm:text-sm ${
            activeTab === "services"
              ? "bg-white text-[var(--color-primary)] shadow-xs"
              : "text-[var(--color-text-secondary)]"
          }`}
        >
          服務項目
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "hours"}
          onClick={() => setActiveTab("hours")}
          className={`min-h-[44px] rounded-xl px-2 text-xs font-semibold transition-colors sm:text-sm ${
            activeTab === "hours"
              ? "bg-white text-[var(--color-primary)] shadow-xs"
              : "text-[var(--color-text-secondary)]"
          }`}
        >
          營業時間與公休
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "reminder"}
          onClick={() => setActiveTab("reminder")}
          className={`min-h-[44px] rounded-xl px-2 text-xs font-semibold transition-colors sm:text-sm ${
            activeTab === "reminder"
              ? "bg-white text-[var(--color-primary)] shadow-xs"
              : "text-[var(--color-text-secondary)]"
          }`}
        >
          防爽約與付款須知
        </button>
      </div>

      {/* Tab Content */}
      {activeTab === "services" ? (
        <SettingsServicesTab />
      ) : activeTab === "hours" ? (
        <SettingsHoursTab />
      ) : loadingTenant ? (
        <div className="space-y-3" aria-busy="true">
          <div className="card-boutique h-36 skeleton-warm" />
          <div className="card-boutique h-40 skeleton-warm" />
        </div>
      ) : tenantError || !tenant ? (
        <ErrorRetryCard
          message={tenantError?.message ?? "無法載入店家設定，請稍後再試。"}
          traceId={tenantError?.traceId}
          onRetry={() => void loadTenant()}
        />
      ) : (
        <SettingsReminderTab
          tenant={tenant}
          onTenantUpdated={(next) => setTenant(next)}
        />
      )}
    </div>
  );
}
