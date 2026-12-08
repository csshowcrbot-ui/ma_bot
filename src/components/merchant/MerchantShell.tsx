"use client";

import React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  CalendarDays,
  LayoutDashboard,
  MessageSquareHeart,
  Settings,
  Sparkles,
} from "lucide-react";
import { ToastProvider } from "./MerchantUi";

interface NavItem {
  readonly href: string;
  readonly label: string;
  readonly icon: React.ComponentType<{ readonly className?: string }>;
  readonly matchPrefixes: ReadonlyArray<string>;
}

const NAV_ITEMS: ReadonlyArray<NavItem> = [
  {
    href: "/dashboard",
    label: "總覽",
    icon: LayoutDashboard,
    matchPrefixes: ["/dashboard"],
  },
  {
    href: "/calendar",
    label: "行事曆",
    icon: CalendarDays,
    matchPrefixes: ["/calendar"],
  },
  {
    href: "/conversations",
    label: "對話接管",
    icon: MessageSquareHeart,
    matchPrefixes: ["/conversations"],
  },
  {
    href: "/settings",
    label: "設定",
    icon: Settings,
    matchPrefixes: ["/settings", "/onboarding"],
  },
];

function isNavActive(pathname: string, item: NavItem): boolean {
  return item.matchPrefixes.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}

export function MerchantShell({ children }: { readonly children: React.ReactNode }) {
  const pathname = usePathname() ?? "/dashboard";

  return (
    <ToastProvider>
      <div className="min-h-dvh bg-[var(--color-bg-canvas)] text-[var(--color-text-primary)]">
        {/* Desktop Sidebar (>= 1024px, fixed 240px) */}
        <aside className="fixed inset-y-0 left-0 z-30 hidden w-[240px] flex-col border-r border-[var(--color-border-default)] bg-[var(--color-bg-surface)] lg:flex">
          <div className="flex items-center gap-2.5 border-b border-[var(--color-border-default)] px-5 py-5">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--color-primary)] text-white">
              <Sparkles className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <p className="truncate text-sm font-bold text-[var(--color-text-primary)]">
                美約助手 AI
              </p>
              <p className="truncate text-xs text-[var(--color-text-secondary)]">
                BookMate 店家後台
              </p>
            </div>
          </div>

          <nav aria-label="主要導覽" className="flex-1 space-y-1.5 px-3 py-4">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = isNavActive(pathname, item);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  className={`flex min-h-[44px] items-center gap-3 rounded-xl px-3.5 text-sm font-medium transition-colors ${
                    active
                      ? "bg-[var(--color-primary-soft)] text-[var(--color-primary)] font-semibold"
                      : "text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-subtle)] hover:text-[var(--color-text-primary)]"
                  }`}
                >
                  <Icon className="h-5 w-5 shrink-0" />
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </nav>

          <div className="border-t border-[var(--color-border-default)] p-4">
            <Link
              href="/onboarding/line"
              className="flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-[var(--color-border-default)] bg-[var(--color-bg-canvas)] px-3 text-xs font-medium text-[var(--color-text-primary)] transition-colors hover:border-[var(--color-primary)] hover:text-[var(--color-primary)]"
            >
              LINE OA 連線精靈
            </Link>
          </div>
        </aside>

        {/* Main Content Area */}
        <div className="lg:pl-[240px]">
          <main className="mx-auto w-full max-w-[1200px] px-4 pb-[96px] pt-5 md:px-6 lg:px-8 lg:pb-10 lg:pt-7">
            {children}
          </main>
        </div>

        {/* Mobile & Tablet Fixed Bottom Tab Bar (< 1024px) */}
        <nav
          aria-label="行動裝置主導覽"
          className="fixed inset-x-0 bottom-0 z-30 border-t border-[var(--color-border-default)] bg-[var(--color-bg-surface)]/95 backdrop-blur-md lg:hidden"
        >
          <div className="mx-auto grid max-w-lg grid-cols-4 px-2 pb-[env(safe-area-inset-bottom)]">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = isNavActive(pathname, item);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  className={`flex min-h-[56px] min-w-[44px] flex-col items-center justify-center gap-1 py-1.5 text-[11px] font-medium transition-colors ${
                    active
                      ? "text-[var(--color-primary)] font-semibold"
                      : "text-[var(--color-text-secondary)]"
                  }`}
                >
                  <span
                    className={`flex h-7 w-12 items-center justify-center rounded-full transition-colors ${
                      active ? "bg-[var(--color-primary-soft)]" : ""
                    }`}
                  >
                    <Icon className="h-5 w-5" />
                  </span>
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </div>
        </nav>
      </div>
    </ToastProvider>
  );
}
