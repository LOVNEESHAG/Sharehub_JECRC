import type { Metadata } from "next";
import Link from "next/link";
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
  sort?: string;
  cursor?: string;
  freeOnly?: string;
}

export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}): Promise<Metadata> {
  const sp = await searchParams;
  const hasFilters = Boolean(sp.q || sp.sort || sp.cursor || sp.freeOnly);
  return {
    alternates: { canonical: "/" },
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

export default async function HomePage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const sp = await searchParams;
  const query = new URLSearchParams();
  if (sp.q) query.set("q", sp.q);
  if (sp.kind) query.set("kind", sp.kind);
  if (sp.sort) query.set("sort", sp.sort);
  if (sp.cursor) query.set("cursor", sp.cursor);
  if (sp.freeOnly === "true") query.set("freeOnly", "true");
  query.set("limit", "20");

  const [listingsRes, commRes, catRes] = await Promise.all([
    fetchJson<{ data: ListingSummaryDto[]; nextCursor: string | null }>(
      `/listings?${query.toString()}`,
      { data: [], nextCursor: null },
    ),
    fetchJson<{ data: CommunityDto[] }>("/communities", { data: [] }),
    fetchJson<{ data: CategoryDto[] }>("/categories", { data: [] }),
  ]);

  const kinds = [
    { id: "", label: "All" },
    { id: "lend", label: "Borrow & Lend" },
    { id: "sell", label: "Buy & Sell" },
    { id: "lost", label: "Lost" },
    { id: "found", label: "Found" },
    { id: "wanted", label: "Wanted" },
  ];

  return (
    <div className="space-y-8">
      <section className="rounded-2xl bg-gradient-to-br from-teal-800 to-teal-600 px-6 py-10 text-white shadow-sm">
        <h1 className="max-w-2xl text-3xl font-extrabold tracking-tight sm:text-4xl">
          Borrow what you need. Share what you have.
        </h1>
        <p className="mt-2 max-w-xl text-sm text-teal-100 sm:text-base">
          Community-first borrowing &amp; lending with conflict-free date booking, privacy-protected
          Lost &amp; Found claims, and zero online payment fees.
        </p>

        <form action="/" method="GET" className="mt-6 flex max-w-xl flex-col gap-2 sm:flex-row">
          {sp.kind && <input type="hidden" name="kind" value={sp.kind} />}
          <input
            type="search"
            name="q"
            defaultValue={sp.q ?? ""}
            placeholder="Search calculators, books, drills, cycles..."
            className="input !bg-white !text-slate-900"
          />
          <button type="submit" className="btn-secondary !border-0 !bg-slate-900 !text-white">
            Search
          </button>
        </form>
      </section>

      <section className="flex flex-wrap items-center gap-2">
        {kinds.map((k) => {
          const active = (sp.kind ?? "") === k.id;
          return (
            <Link
              key={k.id || "all"}
              href={k.id ? `/?kind=${k.id}` : "/"}
              className={`rounded-full px-4 py-1.5 text-sm font-medium transition ${
                active
                  ? "bg-teal-700 text-white"
                  : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              {k.label}
            </Link>
          );
        })}
      </section>

      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold text-slate-900">
            {sp.q ? `Results for "${sp.q}"` : "Latest Community Listings"}
          </h2>
          <Link href="/listings/new" className="text-sm font-semibold text-teal-700 hover:underline">
            + Post an item
          </Link>
        </div>

        {listingsRes.data.length === 0 ? (
          <div className="card p-10 text-center text-sm text-slate-500">
            No matching active listings found yet. If the server is waking up from idle (~50 s on
            free tier), refresh in a moment.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {listingsRes.data.map((item) => (
              <ListingCard key={item.id} item={item} />
            ))}
          </div>
        )}

        {listingsRes.nextCursor && (
          <div className="pt-2 text-center">
            <Link
              href={`/?${new URLSearchParams({
                ...(sp.q ? { q: sp.q } : {}),
                ...(sp.kind ? { kind: sp.kind } : {}),
                cursor: listingsRes.nextCursor,
              }).toString()}`}
              className="btn-secondary"
            >
              Load more
            </Link>
          </div>
        )}
      </section>

      <section className="grid gap-6 md:grid-cols-2">
        <div className="card p-5">
          <h2 className="text-sm font-bold uppercase tracking-wide text-slate-500">Communities</h2>
          <div className="mt-3 flex flex-wrap gap-2">
            {commRes.data.map((c) => (
              <Link
                key={c.id}
                href={`/c/${c.slug}`}
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm text-slate-700 hover:border-teal-400 hover:text-teal-800"
              >
                {c.name}
              </Link>
            ))}
          </div>
        </div>

        <div className="card p-5">
          <h2 className="text-sm font-bold uppercase tracking-wide text-slate-500">Categories</h2>
          <div className="mt-3 flex flex-wrap gap-2">
            {catRes.data.map((cat) => (
              <Link
                key={cat.id}
                href={`/category/${cat.slug}`}
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm text-slate-700 hover:border-teal-400 hover:text-teal-800"
              >
                {cat.name}
              </Link>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
