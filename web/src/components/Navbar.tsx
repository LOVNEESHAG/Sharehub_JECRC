"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  BrandMarkIcon,
  CategoryIcon,
  ChevronDownIcon,
  CompassIcon,
  LayoutGridIcon,
  LogOutIcon,
  MapPinIcon,
  MenuIcon,
  PlusIcon,
  SearchIcon,
  UserIcon,
  XIcon,
} from "@/components/Icons";
import { LocationPickerModal } from "@/components/LocationPickerModal";
import { apiFetch, type CategoryDto, type CommunityDto } from "@/lib/api";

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
  const [categories, setCategories] = useState<CategoryDto[]>([]);
  const [selectedSlug, setSelectedSlug] = useState("");
  const [selectedLabel, setSelectedLabel] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [catsOpen, setCatsOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchText, setSearchText] = useState("");
  const catsRef = useRef<HTMLDivElement>(null);

  // Refresh auth state on navigation or explicit login/logout events
  useEffect(() => {
    let active = true;
    const loadMe = () => {
      apiFetch<{ user: MeSummary }>("/me")
        .then((res) => {
          if (active) setUser(res.user);
        })
        .catch(() => {
          if (active) setUser(null);
        });
    };
    loadMe();
    const onAuthChanged = () => loadMe();
    window.addEventListener("cb:auth-changed", onAuthChanged);
    return () => {
      active = false;
      window.removeEventListener("cb:auth-changed", onAuthChanged);
    };
  }, [pathname]);

  useEffect(() => {
    let active = true;
    apiFetch<{ data: CommunityDto[] }>("/communities")
      .then((res) => {
        if (active) setCommunities(res.data ?? []);
      })
      .catch(() => {});
    apiFetch<{ data: CategoryDto[] }>("/categories")
      .then((res) => {
        if (active) setCategories(res.data ?? []);
      })
      .catch(() => {});
    fetch("/api/location")
      .then((r) => (r.ok ? r.json() : null))
      .then((json: { communitySlug?: string; label?: string } | null) => {
        if (!active || !json) return;
        setSelectedSlug(json.communitySlug ?? "");
        setSelectedLabel(json.label ?? "");
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  // Close menus on route change
  useEffect(() => {
    setCatsOpen(false);
    setMobileOpen(false);
    setSearchOpen(false);
  }, [pathname]);

  // Close category dropdown on outside click or Escape
  useEffect(() => {
    if (!catsOpen && !mobileOpen && !searchOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setCatsOpen(false);
        setMobileOpen(false);
        setSearchOpen(false);
      }
    };
    const onClick = (e: MouseEvent) => {
      if (catsOpen && catsRef.current && !catsRef.current.contains(e.target as Node)) {
        setCatsOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onClick);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onClick);
    };
  }, [catsOpen, mobileOpen, searchOpen]);

  const handleSelectLocation = async (choice: {
    communitySlug: string;
    communityId: string | null;
    label: string;
  }) => {
    const res = await fetch("/api/location", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(choice),
    });
    if (!res.ok) throw new Error("save_failed");
    setSelectedSlug(choice.communitySlug);
    setSelectedLabel(choice.label);
    if (pathname.startsWith("/c/") && choice.communitySlug) {
      router.push(`/c/${choice.communitySlug}`);
    } else if (pathname.startsWith("/c/") && !choice.communitySlug) {
      router.push("/marketplace");
    } else {
      router.refresh();
    }
  };

  const handleQuickSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const q = searchText.trim();
    setSearchOpen(false);
    setMobileOpen(false);
    router.push(q ? `/marketplace?q=${encodeURIComponent(q)}` : "/marketplace");
  };

  const handleSignOut = async () => {
    await apiFetch("/auth/logout", { method: "POST" }).catch(() => {});
    setUser(null);
    window.dispatchEvent(new Event("cb:auth-changed"));
    router.push("/");
    router.refresh();
  };

  const activeComm = communities.find((c) => c.slug === selectedSlug);
  const locationText =
    selectedLabel || (activeComm ? `${activeComm.name}, ${activeComm.city}` : "Set location");

  const isExplore =
    pathname.startsWith("/marketplace") ||
    pathname.startsWith("/c/") ||
    pathname.startsWith("/category/");

  return (
    <>
      <header className="sticky top-0 z-30 border-b border-[#EAE0D2]/90 bg-[#FCF9F4]/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-2.5 sm:px-6 lg:px-8">
          {/* Left: Brand + Location */}
          <div className="flex min-w-0 items-center gap-2.5">
            <Link
              href="/"
              className="flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg"
            >
              <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-[#FBECE6] text-[#A63D19]">
                <BrandMarkIcon className="h-5 w-5" />
              </span>
              <span translate="no" className="text-[1.05rem] font-extrabold tracking-tight text-[#241A14]">
                College<span className="text-[#A63D19]">Bazar</span>
              </span>
            </Link>

            <button
              type="button"
              onClick={() => setPickerOpen(true)}
              aria-label="Set location"
              className="hidden min-h-[36px] max-w-[175px] items-center gap-1.5 rounded-full border border-[#EAE0D2] bg-white px-2.5 text-xs font-medium text-[#241A14] transition hover:border-[#A63D19] xl:inline-flex"
            >
              <MapPinIcon className="h-3.5 w-3.5 shrink-0 text-[#A63D19]" />
              <span className="truncate">{locationText}</span>
              <ChevronDownIcon className="h-3.5 w-3.5 shrink-0 text-[#5C4E44]" />
            </button>
          </div>

          {/* Center: Clean Desktop Nav */}
          <nav aria-label="Primary" className="hidden items-center gap-1 lg:flex">
            <Link
              href="/marketplace"
              className={`rounded-full px-3.5 py-2 text-sm font-medium whitespace-nowrap transition ${
                isExplore
                  ? "bg-[#F5EFE6] text-[#241A14]"
                  : "text-[#5C4E44] hover:bg-[#F5EFE6] hover:text-[#241A14]"
              }`}
            >
              Explore
            </Link>

            <div ref={catsRef} className="relative">
              <button
                type="button"
                aria-expanded={catsOpen}
                aria-haspopup="menu"
                onClick={() => setCatsOpen((v) => !v)}
                className="inline-flex items-center gap-1 rounded-full px-3.5 py-2 text-sm font-medium whitespace-nowrap text-[#5C4E44] transition hover:bg-[#F5EFE6] hover:text-[#241A14]"
              >
                <span>Categories</span>
                <ChevronDownIcon
                  className={`h-3.5 w-3.5 transition-transform duration-150 ${catsOpen ? "rotate-180" : ""}`}
                />
              </button>

              {catsOpen && (
                <div
                  role="menu"
                  className="shadow-soft absolute left-0 top-full mt-2 w-72 rounded-2xl border border-[#EAE0D2] bg-white p-2"
                >
                  {categories.map((cat) => (
                    <Link
                      key={cat.id}
                      role="menuitem"
                      href={`/category/${cat.slug}`}
                      className="flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium text-[#241A14] transition hover:bg-[#F5EFE6]"
                    >
                      <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#F5EFE6] text-[#A63D19]">
                        <CategoryIcon slug={cat.slug} className="h-4 w-4" />
                      </span>
                      <span className="truncate">{cat.name}</span>
                    </Link>
                  ))}
                  <div className="mt-1 border-t border-[#EAE0D2] pt-1">
                    <Link
                      role="menuitem"
                      href="/lost-found"
                      className="flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium text-[#9B2C2C] transition hover:bg-[#FBF1EE]"
                    >
                      <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#FBF1EE] text-[#9B2C2C]">
                        <CompassIcon className="h-4 w-4" />
                      </span>
                      <span>Lost &amp; Found Board</span>
                    </Link>
                  </div>
                </div>
              )}
            </div>

            <Link
              href="/lost-found"
              className={`rounded-full px-3.5 py-2 text-sm font-medium whitespace-nowrap transition ${
                pathname.startsWith("/lost-found")
                  ? "bg-[#FBF1EE] text-[#9B2C2C]"
                  : "text-[#5C4E44] hover:bg-[#F5EFE6] hover:text-[#241A14]"
              }`}
            >
              Lost &amp; Found
            </Link>

            <Link
              href="/how-it-works"
              className={`rounded-full px-3.5 py-2 text-sm font-medium whitespace-nowrap transition ${
                pathname === "/how-it-works"
                  ? "bg-[#F5EFE6] text-[#241A14]"
                  : "text-[#5C4E44] hover:bg-[#F5EFE6] hover:text-[#241A14]"
              }`}
            >
              How It Works
            </Link>
          </nav>

          {/* Right: Search, Location (tablet), Auth / User Actions */}
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setPickerOpen(true)}
              aria-label="Open location selector"
              className="inline-flex min-h-[38px] max-w-[140px] items-center gap-1 rounded-full border border-[#EAE0D2] bg-white px-2.5 text-xs font-medium text-[#241A14] transition hover:border-[#A63D19] xl:hidden"
            >
              <MapPinIcon className="h-3.5 w-3.5 shrink-0 text-[#A63D19]" />
              <span className="hidden truncate sm:inline">{locationText}</span>
            </button>

            <button
              type="button"
              onClick={() => setSearchOpen((v) => !v)}
              aria-label="Toggle search bar"
              aria-expanded={searchOpen}
              className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-[#EAE0D2] bg-white text-[#241A14] transition hover:border-[#A63D19] hover:text-[#A63D19]"
            >
              {searchOpen ? <XIcon className="h-4 w-4" /> : <SearchIcon className="h-4 w-4" />}
            </button>

            <div className="hidden items-center gap-2 md:flex">
              {user ? (
                <>
                  <Link href="/dashboard" className="btn-ghost !text-[#241A14]">
                    <LayoutGridIcon className="h-4 w-4 text-[#A63D19]" />
                    <span>Dashboard</span>
                  </Link>
                  <Link href="/listings/new" className="btn-primary !min-h-[38px] !px-4 !text-xs">
                    <PlusIcon className="h-3.5 w-3.5" />
                    <span>List an Item</span>
                  </Link>
                </>
              ) : (
                <>
                  <Link href="/auth" className="btn-ghost">
                    Sign In
                  </Link>
                  <Link href="/auth?mode=register" className="btn-primary !min-h-[38px] !px-4 !text-xs">
                    Get Started
                  </Link>
                </>
              )}
            </div>

            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label="Open menu"
              className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-[#EAE0D2] bg-white text-[#241A14] transition hover:bg-[#F5EFE6] lg:hidden"
            >
              <MenuIcon className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Expandable quick search bar */}
        {searchOpen && (
          <div className="border-t border-[#EAE0D2] bg-white px-4 py-3 sm:px-6 lg:px-8">
            <form onSubmit={handleQuickSearch} className="mx-auto flex max-w-2xl items-center gap-2">
              <div className="relative flex-1">
                <SearchIcon className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#847568]" />
                <input
                  type="search"
                  autoFocus
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  placeholder="Search cameras, books, drills, cycles…"
                  className="input !rounded-full !pl-10"
                />
              </div>
              <button type="submit" className="btn-primary">
                Search
              </button>
            </form>
          </div>
        )}
      </header>

      {/* Mobile slide-over navigation drawer */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-[#241A14]/40 backdrop-blur-[2px] lg:hidden"
          onClick={() => setMobileOpen(false)}
          role="presentation"
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Navigation menu"
            onClick={(e) => e.stopPropagation()}
            className="overscroll-contain flex h-full w-full max-w-xs flex-col bg-[#FCF9F4] shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-[#EAE0D2] bg-white px-5 py-4">
              <span className="text-base font-extrabold text-[#241A14]">
                College<span className="text-[#A63D19]">Bazar</span>
              </span>
              <button
                type="button"
                onClick={() => setMobileOpen(false)}
                aria-label="Close menu"
                className="inline-flex h-9 w-9 items-center justify-center rounded-full text-[#5C4E44] hover:bg-[#F5EFE6]"
              >
                <XIcon className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
              <button
                type="button"
                onClick={() => {
                  setMobileOpen(false);
                  setPickerOpen(true);
                }}
                className="flex w-full items-center gap-2.5 rounded-xl border border-[#EAE0D2] bg-white px-3.5 py-2.5 text-left text-sm font-medium text-[#241A14]"
              >
                <MapPinIcon className="h-4 w-4 shrink-0 text-[#A63D19]" />
                <span className="min-w-0 flex-1 truncate">{locationText}</span>
                <ChevronDownIcon className="h-4 w-4 text-[#5C4E44]" />
              </button>

              <nav aria-label="Mobile" className="divide-y divide-[#EAE0D2]">
                <Link href="/marketplace" className="flex items-center justify-between py-3 text-sm font-semibold text-[#241A14]">
                  Explore Marketplace
                </Link>
                <Link href="/lost-found" className="flex items-center justify-between py-3 text-sm font-semibold text-[#241A14]">
                  Lost &amp; Found
                </Link>
                <Link href="/how-it-works" className="flex items-center justify-between py-3 text-sm font-semibold text-[#241A14]">
                  How It Works
                </Link>
                <Link href="/listings/new" className="flex items-center justify-between py-3 text-sm font-semibold text-[#A63D19]">
                  List an Item
                </Link>
                <Link href="/about" className="flex items-center justify-between py-3 text-sm font-medium text-[#5C4E44]">
                  About CollegeBazar
                </Link>
                <Link href="/contact" className="flex items-center justify-between py-3 text-sm font-medium text-[#5C4E44]">
                  Help &amp; Support
                </Link>
              </nav>

              {categories.length > 0 && (
                <div className="space-y-2">
                  <p className="text-xs font-semibold text-[#5C4E44]">Categories</p>
                  <div className="flex flex-wrap gap-1.5">
                    {categories.map((c) => (
                      <Link
                        key={c.id}
                        href={`/category/${c.slug}`}
                        className="rounded-full border border-[#EAE0D2] bg-white px-3 py-1 text-xs font-medium text-[#241A14]"
                      >
                        {c.name}
                      </Link>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="border-t border-[#EAE0D2] bg-white p-5">
              {user ? (
                <div className="space-y-2">
                  <Link href="/dashboard" className="btn-primary w-full">
                    <UserIcon className="h-4 w-4" />
                    <span>{user.displayName}</span>
                  </Link>
                  <button type="button" onClick={handleSignOut} className="btn-secondary w-full">
                    <LogOutIcon className="h-4 w-4" />
                    <span>Sign Out</span>
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  <Link href="/auth" className="btn-secondary w-full">
                    Sign In
                  </Link>
                  <Link href="/auth?mode=register" className="btn-primary w-full">
                    Get Started
                  </Link>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <LocationPickerModal
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        communities={communities}
        selectedSlug={selectedSlug}
        onSelect={handleSelectLocation}
      />
    </>
  );
}
