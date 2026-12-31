"use client";

import Link from "next/link";
import { AlertCircleIcon, RefreshIcon } from "@/components/Icons";

export default function ErrorPage({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="mx-auto flex max-w-md flex-col items-center space-y-5 py-20 text-center">
      <span className="inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-[#FDF0F0] text-[#9B2C2C]">
        <AlertCircleIcon className="h-7 w-7" />
      </span>
      <div className="space-y-2">
        <h1 className="text-2xl font-extrabold text-[#241A14]">Something went wrong</h1>
        <p className="text-sm text-[#5C4E44]">
          We couldn’t load this page right now. Try refreshing or return home.
        </p>
      </div>
      <div className="flex flex-wrap justify-center gap-3">
        <button type="button" onClick={reset} className="btn-primary">
          <RefreshIcon className="h-4 w-4" />
          <span>Try Again</span>
        </button>
        <Link href="/" className="btn-secondary">Go Home</Link>
      </div>
    </div>
  );
}
