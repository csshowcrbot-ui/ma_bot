import React from "react";

export interface SkeletonProps {
  readonly className?: string;
}

export function Skeleton({ className = "" }: SkeletonProps) {
  return (
    <div
      aria-hidden="true"
      className={["skeleton-warm rounded-[12px]", className]
        .filter(Boolean)
        .join(" ")}
    />
  );
}

export function ServiceCardSkeleton({ count = 3 }: { readonly count?: number }) {
  return (
    <div
      className="space-y-3"
      role="status"
      aria-label="載入服務項目中"
    >
      {Array.from({ length: count }).map((_, index) => (
        <div
          key={index}
          className="card-boutique p-4"
          aria-hidden="true"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex-1 space-y-2">
              <Skeleton className="h-5 w-2/3 rounded-[8px]" />
              <Skeleton className="h-4 w-5/6 rounded-[8px]" />
            </div>
            <div className="space-y-2 text-right">
              <Skeleton className="h-5 w-20 rounded-[8px]" />
              <Skeleton className="ml-auto h-4 w-14 rounded-[8px]" />
            </div>
          </div>
        </div>
      ))}
      <span className="sr-only">載入服務項目中...</span>
    </div>
  );
}

export function SlotGridSkeleton({ count = 6 }: { readonly count?: number }) {
  return (
    <div
      className="grid grid-cols-3 gap-2.5 sm:grid-cols-4"
      role="status"
      aria-label="載入可用時段中"
    >
      {Array.from({ length: count }).map((_, index) => (
        <Skeleton key={index} className="h-11 w-full rounded-[12px]" />
      ))}
      <span className="sr-only">載入可用時段中...</span>
    </div>
  );
}

export function CardListSkeleton({ count = 3 }: { readonly count?: number }) {
  return (
    <div className="space-y-3" role="status" aria-label="載入資料中">
      {Array.from({ length: count }).map((_, index) => (
        <div key={index} className="card-boutique p-4" aria-hidden="true">
          <div className="flex items-center justify-between gap-3">
            <Skeleton className="h-4 w-28 rounded-[6px]" />
            <Skeleton className="h-5 w-20 rounded-full" />
          </div>
          <Skeleton className="mt-3 h-5 w-1/2 rounded-[8px]" />
          <Skeleton className="mt-2 h-4 w-3/4 rounded-[8px]" />
        </div>
      ))}
      <span className="sr-only">載入資料中...</span>
    </div>
  );
}
