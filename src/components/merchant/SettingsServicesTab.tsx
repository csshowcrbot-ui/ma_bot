"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Pencil, Plus, Sparkles, Trash2 } from "lucide-react";
import {
  API_ROUTES,
  VALIDATION_CONSTANTS,
  type CreateServiceRequest,
  type DeleteServiceResponse,
  type ListServicesResponse,
  type ServiceDto,
  type ServiceType,
  type UpdateServiceRequest,
} from "@contracts/api";
import {
  formatTwd,
  getFriendlyErrorMessage,
  merchantFetch,
} from "./apiClient";
import {
  ErrorRetryCard,
  MerchantModal,
  MerchantSwitch,
  Spinner,
  useToast,
} from "./MerchantUi";

const DURATION_OPTIONS: ReadonlyArray<number> = Array.from(
  { length: 32 },
  (_, i) => (i + 1) * 15
);

const BUFFER_OPTIONS: ReadonlyArray<number> = [0, 10, 15, 30, 45, 60];

export function SettingsServicesTab() {
  const { showToast } = useToast();
  const [services, setServices] = useState<ReadonlyArray<ServiceDto>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{
    readonly message: string;
    readonly traceId: string | null;
  } | null>(null);

  const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(new Set());

  // Add / Edit modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editingService, setEditingService] = useState<ServiceDto | null>(null);
  const [serviceType, setServiceType] = useState<ServiceType>("MAIN");
  const [name, setName] = useState("");
  const [priceStr, setPriceStr] = useState("");
  const [durationMinutes, setDurationMinutes] = useState(60);
  const [bufferMinutes, setBufferMinutes] = useState(15);
  const [description, setDescription] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  // Delete confirmation state
  const [deletingTarget, setDeletingTarget] = useState<ServiceDto | null>(null);
  const [deleteBlockedMsg, setDeleteBlockedMsg] = useState<string | null>(null);
  const [deleteLoading, setDeleteLoading] = useState(false);

  const loadServices = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await merchantFetch<ListServicesResponse>(
        `${API_ROUTES.MERCHANT_SERVICES}?includeInactive=true`
      );
      setServices(res.services);
    } catch (err) {
      const friendly = getFriendlyErrorMessage(err);
      setError({ message: friendly.message, traceId: friendly.traceId });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadServices();
  }, [loadServices]);

  const mainServices = useMemo(
    () =>
      services
        .filter((s) => s.serviceType === "MAIN")
        .sort((a, b) => a.sortOrder - b.sortOrder),
    [services]
  );

  const addonServices = useMemo(
    () =>
      services
        .filter((s) => s.serviceType === "ADDON")
        .sort((a, b) => a.sortOrder - b.sortOrder),
    [services]
  );

  const openCreateModal = () => {
    setEditingService(null);
    setServiceType("MAIN");
    setName("");
    setPriceStr("");
    setDurationMinutes(60);
    setBufferMinutes(15);
    setDescription("");
    setFieldErrors({});
    setModalOpen(true);
  };

  const openEditModal = (svc: ServiceDto) => {
    setEditingService(svc);
    setServiceType(svc.serviceType);
    setName(svc.name);
    setPriceStr(String(svc.priceTwd));
    setDurationMinutes(svc.durationMinutes);
    setBufferMinutes(svc.bufferMinutes);
    setDescription(svc.description ?? "");
    setFieldErrors({});
    setModalOpen(true);
  };

  const validateField = (field: string): string | null => {
    if (field === "name") {
      const t = name.trim();
      if (
        t.length < VALIDATION_CONSTANTS.SERVICE_NAME_MIN_LENGTH ||
        t.length > VALIDATION_CONSTANTS.SERVICE_NAME_MAX_LENGTH
      ) {
        return "此欄位為必填，長度限 40 字以內";
      }
    }
    if (field === "price") {
      if (!/^\d+$/.test(priceStr.trim())) {
        return "請輸入 0 至 99,999 之間的整數金額";
      }
      const num = Number(priceStr.trim());
      if (
        num < VALIDATION_CONSTANTS.SERVICE_PRICE_MIN ||
        num > VALIDATION_CONSTANTS.SERVICE_PRICE_MAX
      ) {
        return "請輸入 0 至 99,999 之間的整數金額";
      }
    }
    if (field === "description") {
      if (
        description.trim().length >
        VALIDATION_CONSTANTS.SERVICE_DESCRIPTION_MAX_LENGTH
      ) {
        return "簡短說明請勿超過 100 字";
      }
    }
    return null;
  };

  const handleBlur = (field: string) => {
    const msg = validateField(field);
    setFieldErrors((prev) => {
      const next = { ...prev };
      if (msg) next[field] = msg;
      else delete next[field];
      return next;
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;

    const errors: Record<string, string> = {};
    for (const f of ["name", "price", "description"]) {
      const msg = validateField(f);
      if (msg) errors[f] = msg;
    }
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;

    setSubmitting(true);
    try {
      const priceTwd = Number(priceStr.trim());
      if (editingService) {
        const payload: UpdateServiceRequest = {
          serviceType,
          name: name.trim(),
          priceTwd,
          durationMinutes,
          bufferMinutes,
          description: description.trim() || null,
        };
        const url = API_ROUTES.MERCHANT_SERVICE_DETAIL.replace(
          "[serviceId]",
          encodeURIComponent(editingService.id)
        );
        const updated = await merchantFetch<ServiceDto>(url, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
        setServices((prev) =>
          prev.map((s) => (s.id === updated.id ? updated : s))
        );
        showToast("已更新服務項目", "success");
      } else {
        const payload: CreateServiceRequest = {
          serviceType,
          name: name.trim(),
          priceTwd,
          durationMinutes,
          bufferMinutes,
          description: description.trim() || null,
        };
        const created = await merchantFetch<ServiceDto>(
          API_ROUTES.MERCHANT_SERVICES,
          {
            method: "POST",
            body: JSON.stringify(payload),
          }
        );
        setServices((prev) => [...prev, created]);
        showToast("已新增服務項目", "success");
      }
      setModalOpen(false);
    } catch (err) {
      const friendly = getFriendlyErrorMessage(err);
      showToast(friendly.message, "error", friendly.traceId);
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleActive = async (svc: ServiceDto, nextActive: boolean) => {
    if (pendingIds.has(svc.id)) return;
    const prevList = services;
    setPendingIds((prev) => new Set(prev).add(svc.id));
    setServices((prev) =>
      prev.map((s) => (s.id === svc.id ? { ...s, isActive: nextActive } : s))
    );

    try {
      const url = API_ROUTES.MERCHANT_SERVICE_DETAIL.replace(
        "[serviceId]",
        encodeURIComponent(svc.id)
      );
      const updated = await merchantFetch<ServiceDto>(url, {
        method: "PATCH",
        body: JSON.stringify({ isActive: nextActive } satisfies UpdateServiceRequest),
      });
      setServices((prev) =>
        prev.map((s) => (s.id === updated.id ? updated : s))
      );
      showToast(nextActive ? "已上架此服務" : "已下架此服務", "success");
    } catch (err) {
      setServices(prevList);
      const friendly = getFriendlyErrorMessage(err);
      showToast(friendly.message, "error", friendly.traceId);
    } finally {
      setPendingIds((prev) => {
        const next = new Set(prev);
        next.delete(svc.id);
        return next;
      });
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingTarget || deleteLoading) return;
    setDeleteLoading(true);
    setDeleteBlockedMsg(null);
    try {
      const url = API_ROUTES.MERCHANT_SERVICE_DETAIL.replace(
        "[serviceId]",
        encodeURIComponent(deletingTarget.id)
      );
      const res = await merchantFetch<DeleteServiceResponse>(url, {
        method: "DELETE",
      });
      if (res.softDeleted) {
        setServices((prev) =>
          prev.map((s) =>
            s.id === deletingTarget.id ? { ...s, isActive: false } : s
          )
        );
        showToast(
          "此服務已有歷史或進行中預約，已為您自動改為「下架」以保留紀錄",
          "info"
        );
      } else {
        setServices((prev) => prev.filter((s) => s.id !== deletingTarget.id));
        showToast("已刪除服務項目", "success");
      }
      setDeletingTarget(null);
    } catch (err) {
      const friendly = getFriendlyErrorMessage(err);
      setDeleteBlockedMsg(
        "此服務仍有進行中的預約，建議改為「下架」即可不再接受新客預約。"
      );
      showToast(friendly.message, "error", friendly.traceId);
    } finally {
      setDeleteLoading(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-3" aria-busy="true">
        {Array.from({ length: 3 }).map((_, idx) => (
          <div key={idx} className="card-boutique h-24 skeleton-warm" />
        ))}
      </div>
    );
  }

  if (error) {
    return (
      <ErrorRetryCard
        message={error.message}
        traceId={error.traceId}
        onRetry={() => void loadServices()}
      />
    );
  }

  const renderGroup = (title: string, items: ReadonlyArray<ServiceDto>) => (
    <section className="space-y-2.5">
      <div className="flex items-center justify-between">
        <h2 className="text-[16px] font-semibold text-[var(--color-text-primary)]">
          {title}
        </h2>
        <span className="text-xs text-[var(--color-text-secondary)] tabular-nums">
          {items.length} 項
        </span>
      </div>
      {items.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[var(--color-border-default)] p-4 text-center text-xs text-[var(--color-text-secondary)]">
          尚未建立{title}
        </div>
      ) : (
        <div className="space-y-2.5">
          {items.map((svc) => {
            const isPending = pendingIds.has(svc.id);
            return (
              <div
                key={svc.id}
                className={`card-boutique flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between ${
                  svc.isActive ? "" : "opacity-65"
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-[16px] font-semibold text-[var(--color-text-primary)]">
                      {svc.name}
                    </h3>
                    {!svc.isActive ? (
                      <span className="rounded-full bg-[var(--color-bg-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-text-secondary)]">
                        已下架
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-1 text-sm font-medium text-[var(--color-primary)] tabular-nums">
                    {formatTwd(svc.priceTwd)}
                    <span className="mx-1.5 text-[var(--color-text-muted)]">
                      ·
                    </span>
                    <span className="text-[var(--color-text-secondary)]">
                      {svc.durationMinutes} 分鐘
                    </span>
                    {svc.bufferMinutes > 0 ? (
                      <span className="ml-1.5 text-xs text-[var(--color-text-muted)]">
                        (含整理緩衝 {svc.bufferMinutes} 分)
                      </span>
                    ) : null}
                  </p>
                  {svc.description ? (
                    <p className="mt-1 text-xs text-[var(--color-text-secondary)]">
                      {svc.description}
                    </p>
                  ) : null}
                </div>

                <div className="flex items-center justify-end gap-1.5 border-t border-[var(--color-border-default)] pt-2.5 sm:border-t-0 sm:pt-0">
                  <MerchantSwitch
                    checked={svc.isActive}
                    loading={isPending}
                    disabled={isPending}
                    label={`切換 ${svc.name} 上下架狀態`}
                    onChange={(next) => void handleToggleActive(svc, next)}
                  />
                  <button
                    type="button"
                    onClick={() => openEditModal(svc)}
                    aria-label={`編輯 ${svc.name}`}
                    className="flex h-11 w-11 items-center justify-center rounded-xl text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-subtle)] hover:text-[var(--color-primary)]"
                  >
                    <Pencil className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDeletingTarget(svc);
                      setDeleteBlockedMsg(null);
                    }}
                    aria-label={`刪除 ${svc.name}`}
                    className="flex h-11 w-11 items-center justify-center rounded-xl text-[var(--color-text-secondary)] hover:bg-[#FEF2F2] hover:text-[#DC2626]"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-[var(--color-text-secondary)]">
          AI 會依據以下上架服務自動回答客人報價與計算可約空檔
        </p>
        <button
          type="button"
          onClick={openCreateModal}
          className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-xl bg-[#B86B5A] px-4 text-sm font-semibold text-white hover:bg-[#9E5747]"
        >
          <Plus className="h-4 w-4" />
          新增服務
        </button>
      </div>

      {services.length === 0 ? (
        <div className="card-boutique flex flex-col items-center gap-3 px-6 py-10 text-center">
          <Sparkles className="h-9 w-9 text-[var(--color-primary)]/70" />
          <p className="text-sm font-semibold text-[var(--color-text-primary)]">
            還沒有建立服務項目喔！
          </p>
          <p className="max-w-sm text-xs text-[var(--color-text-secondary)]">
            新增第一個服務，讓 AI 開始幫您 24 小時報價與接單。
          </p>
          <button
            type="button"
            onClick={openCreateModal}
            className="mt-1 inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-[#B86B5A] px-5 text-sm font-semibold text-white hover:bg-[#9E5747]"
          >
            <Plus className="h-4 w-4" />
            新增第一個服務
          </button>
        </div>
      ) : (
        <div className="space-y-6">
          {renderGroup("主服務", mainServices)}
          {renderGroup("加購選項（如卸甲）", addonServices)}
        </div>
      )}

      {/* Create / Edit Modal */}
      <MerchantModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editingService ? "編輯服務項目" : "新增服務項目"}
      >
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <div>
            <p className="mb-1.5 text-xs font-medium text-[var(--color-text-secondary)]">
              服務類型 *
            </p>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setServiceType("MAIN")}
                className={`min-h-[44px] rounded-xl border text-sm font-semibold transition-colors ${
                  serviceType === "MAIN"
                    ? "border-[var(--color-primary)] bg-[var(--color-primary-soft)] text-[var(--color-primary)]"
                    : "border-[var(--color-border-default)] bg-white text-[var(--color-text-secondary)]"
                }`}
              >
                主服務
              </button>
              <button
                type="button"
                onClick={() => setServiceType("ADDON")}
                className={`min-h-[44px] rounded-xl border text-sm font-semibold transition-colors ${
                  serviceType === "ADDON"
                    ? "border-[var(--color-primary)] bg-[var(--color-primary-soft)] text-[var(--color-primary)]"
                    : "border-[var(--color-border-default)] bg-white text-[var(--color-text-secondary)]"
                }`}
              >
                加購選項（如卸甲）
              </button>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--color-text-secondary)]">
              服務名稱 *
            </label>
            <input
              type="text"
              maxLength={40}
              value={name}
              onChange={(e) => setName(e.target.value)}
              onBlur={() => handleBlur("name")}
              placeholder="例：單色凝膠美甲"
              className="min-h-[44px] w-full rounded-xl border border-[var(--color-border-default)] bg-white px-3 text-sm"
            />
            {fieldErrors.name ? (
              <p className="mt-1 text-xs text-[#DC2626]">{fieldErrors.name}</p>
            ) : null}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--color-text-secondary)]">
                價格 (NT$) *
              </label>
              <input
                type="number"
                inputMode="numeric"
                min={0}
                max={99999}
                value={priceStr}
                onChange={(e) => setPriceStr(e.target.value)}
                onBlur={() => handleBlur("price")}
                placeholder="1000"
                className="min-h-[44px] w-full rounded-xl border border-[var(--color-border-default)] bg-white px-3 text-sm tabular-nums"
              />
              {fieldErrors.price ? (
                <p className="mt-1 text-xs text-[#DC2626]">{fieldErrors.price}</p>
              ) : null}
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--color-text-secondary)]">
                所需時間 *
              </label>
              <select
                value={durationMinutes}
                onChange={(e) => setDurationMinutes(Number(e.target.value))}
                className="min-h-[44px] w-full rounded-xl border border-[var(--color-border-default)] bg-white px-3 text-sm tabular-nums"
              >
                {DURATION_OPTIONS.map((mins) => (
                  <option key={mins} value={mins}>
                    {mins} 分鐘
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--color-text-secondary)]">
              整理緩衝時間（選填）
            </label>
            <select
              value={bufferMinutes}
              onChange={(e) => setBufferMinutes(Number(e.target.value))}
              className="min-h-[44px] w-full rounded-xl border border-[var(--color-border-default)] bg-white px-3 text-sm tabular-nums"
            >
              {BUFFER_OPTIONS.map((mins) => (
                <option key={mins} value={mins}>
                  {mins === 0 ? "無緩衝" : `${mins} 分鐘`}
                </option>
              ))}
            </select>
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between">
              <label className="text-xs font-medium text-[var(--color-text-secondary)]">
                簡短說明（提供給 AI 回答客人）
              </label>
              <span className="text-xs text-[var(--color-text-muted)] tabular-nums">
                {description.length}/100
              </span>
            </div>
            <textarea
              rows={2}
              maxLength={100}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              onBlur={() => handleBlur("description")}
              placeholder="例：含基礎甘皮修整與建構加厚"
              className="w-full rounded-xl border border-[var(--color-border-default)] bg-white p-3 text-sm"
            />
            {fieldErrors.description ? (
              <p className="mt-1 text-xs text-[#DC2626]">
                {fieldErrors.description}
              </p>
            ) : null}
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-[#B86B5A] text-sm font-semibold text-white hover:bg-[#9E5747] disabled:opacity-60"
          >
            {submitting ? <Spinner /> : null}
            {submitting ? "儲存中..." : editingService ? "儲存變更" : "建立服務"}
          </button>
        </form>
      </MerchantModal>

      {/* Delete Confirmation Modal */}
      <MerchantModal
        open={Boolean(deletingTarget)}
        onClose={() => setDeletingTarget(null)}
        title="刪除服務項目"
      >
        <div className="space-y-4">
          <p className="text-sm text-[var(--color-text-primary)]">
            確定要刪除「<strong>{deletingTarget?.name}</strong>」嗎？
          </p>
          {deleteBlockedMsg ? (
            <div
              role="alert"
              className="rounded-xl border border-[#FCA5A5] bg-[#FEF2F2] p-3 text-xs font-medium text-[#DC2626]"
            >
              {deleteBlockedMsg}
            </div>
          ) : (
            <p className="text-xs text-[var(--color-text-secondary)]">
              若此服務仍有進行中的預約，建議直接使用開關改為「下架」即可不再接受新客預約。
            </p>
          )}
          <div className="flex gap-2">
            <button
              type="button"
              disabled={deleteLoading}
              onClick={() => setDeletingTarget(null)}
              className="min-h-[44px] flex-1 rounded-xl border border-[var(--color-border-default)] bg-white text-sm font-medium text-[var(--color-text-secondary)]"
            >
              取消
            </button>
            {deletingTarget && deletingTarget.isActive && deleteBlockedMsg ? (
              <button
                type="button"
                onClick={() => {
                  const target = deletingTarget;
                  setDeletingTarget(null);
                  void handleToggleActive(target, false);
                }}
                className="min-h-[44px] flex-1 rounded-xl bg-[#B86B5A] text-sm font-semibold text-white"
              >
                改為下架
              </button>
            ) : (
              <button
                type="button"
                disabled={deleteLoading}
                onClick={() => void handleConfirmDelete()}
                className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl bg-[#DC2626] text-sm font-semibold text-white hover:bg-[#B91C1C] disabled:opacity-60"
              >
                {deleteLoading ? <Spinner /> : null}
                確認刪除
              </button>
            )}
          </div>
        </div>
      </MerchantModal>
    </div>
  );
}
