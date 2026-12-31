import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { ArrowRightIcon, MapPinIcon, PlusIcon, SearchIcon } from "@/components/Icons";
import { ListingCard } from "@/components/ListingCard";
import {
  getApiBase,
  type CategoryDto,
  type CommunityDto,
  type ListingSummaryDto,
} from "@/lib/api";

export const dynamic = "force-dynamic";

interface SearchParams {
  q?: string;
  kind?: string;
  community?: string;
  category?: string;
  sort?: string;
  freeOnly?: string;
  cursor?: string;
}

export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}): Promise<Metadata> {
  const sp = await searchParams;
  const hasFilters = Boolean(sp.q || sp.sort || sp.cursor || sp.freeOnly);
  return {
    title: "Explore Marketplace — Buy, Sell & Borrow",
    description: "Borrow, lend, buy, and sell everyday items in your community on CollegeBazar.",
    alternates: { canonical: "/marketplace" },
    robots: hasFilters ? { index: false, follow: true } : { index: true, follow: true },
  };
}

async function fetchJson<T>(path: string, fallback: T): Promise<T> {
  try {
    const res = await fetch(`${getApiBase()}/api/v1${path}`, { cache: "no-store" });
    if (!res.ok) return fallback;
    return (await res.json()) as T;
  } catch {
    return fallback;
  }
}

export default async function MarketplacePage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const sp = await searchParams;
  const cookieStore = await cookies();
  const activeCommunity = sp.community ?? cookieStore.get("cb_community")?.value ?? "";
  const savedLabel = cookieStore.get("cb_location_label")?.value ?? "";

  const query = new URLSearchParams();
  if (sp.q) query.set("q", sp.q);
  if (sp.kind) query.set("kind", sp.kind);
  if (activeCommunity) query.set("community", activeCommunity);
  if (sp.category) query.set("category", sp.category);
  if (sp.sort) query.set("sort", sp.sort);
  if (sp.freeOnly === "true") query.set("freeOnly", "true");
  if (sp.cursor) query.set("cursor", sp.cursor);
  query.set("limit", "24");

  const [listingsRes, commRes, catRes] = await Promise.all([
    fetchJson<{ data: ListingSummaryDto[]; nextCursor: string | null }>(
      `/listings?${query.toString()}`,
      { data: [], nextCursor: null },
    ),
    fetchJson<{ data: CommunityDto[] }>("/communities", { data: [] }),
    fetchJson<{ data: CategoryDto[] }>("/categories", { data: [] }),
  ]);

  const items = sp.kind
    ? listingsRes.data
    : listingsRes.data.filter((i) => i.kind !== "lost" && i.kind !== "found");

  const activeCommObj = commRes.data.find((c) => c.slug === activeCommunity);
  const locationText =
    savedLabel || (activeCommObj ? `${activeCommObj.name}, ${activeCommObj.city}` : "All communities");

  const modes = [
    { id: "", label: "All listings" },
    { id: "lend", label: "Borrow & Lend" },
    { id: "sell", label: "Buy & Sell" },
    { id: "wanted", label: "Wanted" },
  ];

  const makeUrl = (overrides: Partial<SearchParams>) => {
    const next = new URLSearchParams();
    const merged: SearchParams = { ...sp, ...overrides };
    if (merged.q) next.set("q", merged.q);
    if (merged.kind) next.set("kind", merged.kind);
    if (activeCommunity && overrides.community === undefined) next.set("community", activeCommunity);
    if (merged.category) next.set("category", merged.category);
    if (merged.sort && merged.sort !== "newest") next.set("sort", merged.sort);
    if (merged.freeOnly === "true") next.set("freeOnly", "true");
    if (merged.cursor) next.set("cursor", merged.cursor);
    return next.toString() ? `/marketplace?${next.toString()}` : "/marketplace";
  };

  return (
    <div className="space-y-8">
      {/* Warm 2-column hero */}
      <section className="grid items-center gap-6 rounded-2xl border border-[#EFE2C6] bg-[#FBF5E8] p-6 sm:p-8 lg:grid-cols-[1.2fr_0.8fr]">
        <div className="space-y-5">
          <div className="max-w-xl space-y-2">
            <h1 className="text-3xl font-extrabold tracking-tight text-[#241A14] sm:text-4xl">
              Explore <span className="text-[#A63D19]">Marketplace</span>
            </h1>
            <p className="inline-flex items-center gap-1.5 text-sm text-[#5C4E44]">
              <MapPinIcon className="h-4 w-4 shrink-0 text-[#A63D19]" />
              <span>{locationText} · Direct cash settlement, zero fees</span>
            </p>
          </div>

          <form action="/marketplace" method="GET" className="flex max-w-2xl flex-col gap-2 sm:flex-row">
            {sp.kind && <input type="hidden" name="kind" value={sp.kind} />}
            {activeCommunity && <input type="hidden" name="community" value={activeCommunity} />}
            {sp.category && <input type="hidden" name="category" value={sp.category} />}
            <div className="relative flex-1">
              <SearchIcon className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#847568]" />
              <input
                type="search"
                name="q"
                aria-label="Search listings"
                defaultValue={sp.q ?? ""}
                placeholder="Try camera, calculator, drill, cycle…"
                className="input !rounded-full !pl-10"
              />
            </div>
            <select
              name="sort"
              aria-label="Sort listings"
              defaultValue={sp.sort ?? "newest"}
              className="input !w-auto !rounded-full bg-white text-sm"
            >
              <option value="newest">Newest first</option>
              <option value="price_asc">Price: low to high</option>
              <option value="price_desc">Price: high to low</option>
            </select>
            <button type="submit" className="btn-primary">
              Apply
            </button>
          </form>

          <div className="flex flex-wrap items-center gap-2">
            {modes.map((m) => {
              const active = (sp.kind ?? "") === m.id;
              return (
                <Link
                  key={m.id || "all"}
                  href={makeUrl({ kind: m.id, cursor: undefined })}
                  className={`inline-flex min-h-[38px] items-center rounded-full px-4 text-sm font-medium transition ${
                    active
                      ? "bg-[#A63D19] text-white"
                      : "border border-[#E5D6BF] bg-white text-[#241A14] hover:bg-[#F5EFE6]"
                  }`}
                >
                  {m.label}
                </Link>
              );
            })}
            <Link
              href={makeUrl({ freeOnly: sp.freeOnly === "true" ? undefined : "true", cursor: undefined })}
              className={`inline-flex min-h-[38px] items-center rounded-full px-4 text-sm font-medium transition ${
                sp.freeOnly === "true"
                  ? "bg-[#1D5E4C] text-white"
                  : "border border-[#CFE6DE] bg-[#EEF7F4] text-[#1D5E4C] hover:bg-[#E1F1EB]"
              }`}
            >
              Free only
            </Link>
            <Link href="/listings/new" className="btn-secondary !min-h-[38px]">
              <PlusIcon className="h-4 w-4" />
              <span>List an Item</span>
            </Link>
          </div>
        </div>

        <div className="aspect-[4/3] w-full overflow-hidden rounded-xl bg-[#F5EFE6]">
          <img
            src="/images/marketplace-hero.jpg"
            alt="Camera, lens, film, and tripod packed inside a backpack"
            width={1000}
            height={750}
            className="h-full w-full object-cover"
          />
        </div>
      </section>

      {/* Open category strip */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold text-[#241A14]">Categories</h2>
          {sp.category && (
            <Link href={makeUrl({ category: undefined, cursor: undefined })} className="text-xs font-medium text-[#A63D19] hover:underline">
              Clear category
            </Link>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {catRes.data.map((cat) => {
            const active = sp.category === cat.slug;
            return (
              <Link
                key={cat.id}
                href={makeUrl({ category: active ? undefined : cat.slug, cursor: undefined })}
                className={`rounded-full px-3.5 py-1.5 text-sm transition ${
                  active
                    ? "bg-[#241A14] font-medium text-white"
                    : "border border-[#EAE0D2] bg-white text-[#241A14] hover:border-[#A63D19] hover:text-[#A63D19]"
                }`}
              >
                {cat.name}
              </Link>
            );
          })}
        </div>
      </section>

      {/* Listing grid */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-bold text-[#241A14]">
            {sp.q ? `Results for “${sp.q}”` : "Available items"}
          </h2>
          <p className="tabular-nums text-xs text-[#5C4E44]">{items.length} shown</p>
        </div>

        {items.length === 0 ? (
          <div className="rounded-2xl border border-[#EAE0D2] bg-white px-6 py-12 text-center space-y-3">
            <p className="text-sm font-medium text-[#241A14]">No matching listings found.</p>
            <p className="text-xs text-[#5C4E44]">Try broadening your search or clearing active filters.</p>
            <div className="flex justify-center gap-2 pt-1">
              <Link href="/marketplace" className="btn-secondary">Reset filters</Link>
              <Link href="/listings/new" className="btn-primary">List an Item</Link>
            </div>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {items.map((item) => (
                <ListingCard key={item.id} item={item} />
              ))}
            </div>

            {listingsRes.nextCursor && (
              <div className="flex justify-center pt-4">
                <Link
                  href={makeUrl({ cursor: listingsRes.nextCursor })}
                  className="btn-secondary"
                >
                  <span>Next page</span>
                  <ArrowRightIcon className="h-4 w-4" />
                </Link>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
