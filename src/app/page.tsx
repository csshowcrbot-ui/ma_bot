import Link from "next/link";
import { CalendarCheck2, LayoutDashboard, LogIn, Sparkles } from "lucide-react";

export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-2xl flex-col justify-center px-4 py-12 sm:px-6">
      <div className="card-boutique p-6 sm:p-8">
        <div className="mb-6 inline-flex items-center gap-2 rounded-full bg-[var(--color-primary-soft)] px-3 py-1.5 text-xs font-medium text-[var(--color-primary)]">
          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
          <span>LINE AI 24 小時自動預約與防爽約助手</span>
        </div>

        <h1 className="text-[22px] font-bold leading-[30px] text-[var(--color-text-primary)] sm:text-2xl">
          美約助手 AI（BookMate AI）
        </h1>
        <p className="mt-2 text-sm leading-[22px] text-[var(--color-text-secondary)]">
          專為台灣個人美業與預約制工作室打造：自動化 LINE 問答查空檔、LIFF
          兩步快速預約與預約前 24 小時防爽約確認。
        </p>

        <div className="mt-8 grid gap-3">
          <Link
            href="/dashboard"
            className="flex min-h-[48px] items-center justify-center gap-2 rounded-[12px] bg-[var(--color-primary)] px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-[var(--color-primary-hover)]"
          >
            <LayoutDashboard className="h-4 w-4" aria-hidden="true" />
            <span>進入店家營運總覽</span>
          </Link>

          <Link
            href="/login"
            className="flex min-h-[44px] items-center justify-center gap-2 rounded-[12px] border border-[var(--color-border-default)] bg-[var(--color-bg-surface)] px-5 py-2.5 text-sm font-medium text-[var(--color-text-primary)] transition-colors hover:bg-[var(--color-bg-subtle)]"
          >
            <LogIn className="h-4 w-4" aria-hidden="true" />
            <span>店家登入 / 註冊</span>
          </Link>

          <Link
            href="/liff/demo-salon/book"
            className="flex min-h-[44px] items-center justify-center gap-2 rounded-[12px] bg-[var(--color-bg-subtle)] px-5 py-2.5 text-sm font-medium text-[var(--color-text-secondary)] transition-colors hover:text-[var(--color-text-primary)]"
          >
            <CalendarCheck2 className="h-4 w-4" aria-hidden="true" />
            <span>預覽消費者 LIFF 快速預約頁（示範店）</span>
          </Link>
        </div>
      </div>
    </main>
  );
}
