import type { Metadata } from "next";
import Link from "next/link";
import { Navbar } from "@/components/Navbar";
import { CASH_DISCLAIMER, getSiteUrl } from "@/lib/api";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL(getSiteUrl()),
  title: {
    default: "ShareHub — Borrow, Lend & Discover in Your Community",
    template: "%s | ShareHub",
  },
  description:
    "Borrow and lend everyday items safely in your campus or neighborhood community. Buy & sell pre-owned goods, recover lost & found items, and post wanted requests.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="flex min-h-screen flex-col">
        <Navbar />
        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6">{children}</main>
        <footer className="border-t border-slate-200 bg-white">
          <div className="mx-auto flex max-w-6xl flex-col gap-2 px-4 py-6 text-xs text-slate-500 sm:flex-row sm:items-center sm:justify-between">
            <p className="max-w-2xl">{CASH_DISCLAIMER}</p>
            <div className="flex items-center gap-4">
              <Link href="/dashboard" className="hover:text-teal-700">
                Dashboard
              </Link>
              <Link href="/admin/login" className="hover:text-teal-700">
                Staff
              </Link>
            </div>
          </div>
        </footer>
      </body>
    </html>
  );
}
