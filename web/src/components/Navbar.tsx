"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { apiFetch, type CommunityDto } from "@/lib/api";

interface MeSummary {
  id: string;
  displayName: string;
  role: string;
}

export function Navbar() {
  const router = useRouter();
  const pathname = usePathname();
  const [user, setUser] = useState<MeSummary | null>(null);
  const [communities, setCommunities] = useState<CommunityDto[]>([]);
  const [selectedSlug, setSelectedSlug] = useState<string>("");

  useEffect(() => {
    let active = true;
    apiFetch<{ user: MeSummary }>("/me")
      .then((res) => {
        if (active) setUser(res.user);
      })
      .catch(() => {
        if (active) setUser(null);
      });
    apiFetch<{ data: CommunityDto[] }>("/communities")
      .then((res) => {
        if (active) setCommunities(res.data ?? []);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const match = pathname.match(/^\/c\/([^/]+)/);
    if (match?.[1]) {
      setSelectedSlug(match[1]);
      try {
        window.localStorage.setItem("sh_community", match[1]);
      } catch {}
    } else if (pathname === "/") {
      try {
        setSelectedSlug(window.localStorage.getItem("sh_community") ?? "");
      } catch {}
    }
  }, [pathname]);

  const handleLocationChange = (slug: string) => {
    setSelectedSlug(slug);
    try {
      if (slug) window.localStorage.setItem("sh_community", slug);
      else window.localStorage.removeItem("sh_community");
    } catch {}
    router.push(slug ? `/c/${slug}` : "/");
  };

  return (
    <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3">
        <div className="flex items-center gap-3">
          <Link href="/" className="flex items-center gap-2 font-bold text-lg text-teal-800">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-teal-700 text-sm font-extrabold text-white">
              SH
            </span>
            <span>ShareHub</span>
          </Link>

          <label className="hidden items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-600 sm:flex">
            <span aria-hidden="true">📍</span>
            <select
              aria-label="Select community location"
              value={selectedSlug}
              onChange={(e) => handleLocationChange(e.target.value)}
              className="bg-transparent text-xs font-medium text-slate-800 focus:outline-none"
            >
              <option value="">All locations</option>
              {communities.map((c) => (
                <option key={c.id} value={c.slug}>
                  {c.name}, {c.city}
                </option>
              ))}
            </select>
          </label>
        </div>

        <nav className="flex items-center gap-2 text-sm">
          <Link href="/?kind=lend" className="hidden rounded-md px-3 py-1.5 text-slate-600 hover:bg-slate-100 lg:inline-block">
            Borrow
          </Link>
          <Link href="/?kind=sell" className="hidden rounded-md px-3 py-1.5 text-slate-600 hover:bg-slate-100 lg:inline-block">
            Buy &amp; Sell
          </Link>
          <Link href="/?kind=lost" className="hidden rounded-md px-3 py-1.5 text-slate-600 hover:bg-slate-100 xl:inline-block">
            Lost &amp; Found
          </Link>
          <Link href="/?kind=wanted" className="hidden rounded-md px-3 py-1.5 text-slate-600 hover:bg-slate-100 xl:inline-block">
            Wanted
          </Link>
          {user ? (
            <>
              <Link href="/listings/new" className="btn-primary !py-1.5 !px-3">
                + Post Item
              </Link>
              <Link href="/dashboard" className="btn-secondary !py-1.5 !px-3">
                Dashboard
              </Link>
            </>
          ) : (
            <Link href="/auth" className="btn-primary !py-1.5 !px-3">
              Sign in
            </Link>
          )}
        </nav>
      </div>

      {/* Mobile location selector bar */}
      <div className="border-t border-slate-100 bg-slate-50 px-4 py-1.5 sm:hidden">
        <label className="flex items-center gap-2 text-xs text-slate-600">
          <span aria-hidden="true">📍</span>
          <select
            aria-label="Select community location"
            value={selectedSlug}
            onChange={(e) => handleLocationChange(e.target.value)}
            className="w-full bg-transparent text-xs font-medium text-slate-800 focus:outline-none"
          >
            <option value="">All locations</option>
            {communities.map((c) => (
              <option key={c.id} value={c.slug}>
                {c.name}, {c.city}
              </option>
            ))}
          </select>
        </label>
      </div>
    </header>
  );
}
