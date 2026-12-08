import type { Metadata, Viewport } from "next";
import { Noto_Sans_TC } from "next/font/google";
import "./globals.css";

const notoSansTC = Noto_Sans_TC({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-noto-sans-tc",
  display: "swap",
});

export const metadata: Metadata = {
  title: {
    default: "美約助手 AI | BookMate AI",
    template: "%s | 美約助手 AI",
  },
  description:
    "台灣美業與個人工作室專屬 LINE AI 24 小時自動預約與防爽約助手",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#FAF7F4",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-Hant" className={notoSansTC.variable}>
      <body className="min-h-dvh bg-[var(--color-bg-canvas)] text-[var(--color-text-primary)] antialiased">
        {children}
      </body>
    </html>
  );
}
