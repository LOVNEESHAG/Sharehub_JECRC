import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { MapPinIcon, PlusIcon, SearchIcon, ShieldCheckIcon } from "@/components/Icons";
import {
  buildListingPath,
  getApiBase,
  kindBadgeClass,
  kindLabel,
  type CommunityDto,
  type ListingSummaryDto,
} from "@/lib/api";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Lost & Found Noticeboard",
  description:
    "Report lost or found items across your campus and neighborhood with privacy-preserving claims.",
  alternates: { canonical: "/lost-found" },
};

async function fetchJson<T>(path: string, fallback: T): Promise<T> {
  try {
    const res = await fetch(`${getApiBase()}/api/v1${path}`, { cache: "no-store" });
    if (!res.ok) return fallback;
    return (await res.json()) as T;
  } catch {
    return fallback;
  }
}

export default async function LostFoundPage({
  searchParams,
}: {
  searchParams: Promise<{ kind?: string; community?: string; q?: string }>;
}) {
  const sp = await searchParams;
  const cookieStore = await cookies();
  const activeCommunity = sp.community ?? cookieStore.get("cb_community")?.value ?? "";
  const savedLabel = cookieStore.get("cb_location_label")?.value ?? "";

  const baseQs = new URLSearchParams({ limit: "30" });
  if (activeCommunity) baseQs.set("community", activeCommunity);
  if (sp.q) baseQs.set("q", sp.q);

  const [commRes, lostRes, foundRes] = await Promise.all([
    fetchJson<{ data: CommunityDto[] }>("/communities", { data: [] }),
    sp.kind === "found"
      ? Promise.resolve({ data: [] as ListingSummaryDto[] })
      : fetchJson<{ data: ListingSummaryDto[] }>(`/listings?kind=lost&${baseQs.toString()}`, { data: [] }),
    sp.kind === "lost"
      ? Promise.resolve({ data: [] as ListingSummaryDto[] })
      : fetchJson<{ data: ListingSummaryDto[] }>(`/listings?kind=found&${baseQs.toString()}`, { data: [] }),
  ]);

  const notices = [...lostRes.data, ...foundRes.data].sort(
    (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt),
  );
  const activeCommObj = commRes.data.find((c) => c.slug === activeCommunity);
  const locationText =
    savedLabel || (activeCommObj ? `${activeCommObj.name}, ${activeCommObj.city}` : "All communities");

  return (
    <div className="space-y-8">
      <section className="grid items-center gap-6 rounded-2xl border border-[#F0DCD7] bg-[#FBF1EE] p-6 sm:p-8 lg:grid-cols-[1.2fr_0.8fr]">
        <div className="space-y-5">
          <div className="max-w-xl space-y-2">
            <h1 className="text-3xl font-extrabold tracking-tight text-[#241A14] sm:text-4xl">
              Lost &amp; <span className="text-[#9B2C2C]">Found</span>
            </h1>
            <p className="inline-flex items-center gap-1.5 text-sm text-[#5C4E44]">
              <MapPinIcon className="h-4 w-4 shrink-0 text-[#9B2C2C]" />
              <span>{locationText} · Post only general landmarks, never personal phone numbers.</span>
            </p>
          </div>

          <form action="/lost-found" method="GET" className="flex max-w-lg flex-col gap-2 sm:flex-row">
            {sp.kind && <input type="hidden" name="kind" value={sp.kind} />}
            <div className="relative flex-1">
              <SearchIcon className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#847568]" />
              <input
                type="search"
                name="q"
                aria-label="Search lost and found notices"
                defaultValue={sp.q ?? ""}
                placeholder="Search keys, wallet, ID card…"
                className="input !rounded-full !pl-10"
              />
            </div>
            <button type="submit" className="btn-primary !bg-[#9B2C2C] hover:!bg-[#7F2323]">
              Search
            </button>
          </form>

          <div className="flex flex-wrap items-center gap-2">
            {[
              { id: "", label: "All notices" },
              { id: "lost", label: "Lost" },
              { id: "found", label: "Found" },
            ].map((f) => {
              const active = (sp.kind ?? "") === f.id;
              return (
                <Link
                  key={f.id || "all"}
                  href={f.id ? `/lost-found?kind=${f.id}` : "/lost-found"}
                  className={`inline-flex min-h-[38px] items-center rounded-full px-4 text-sm font-medium transition ${
                    active
                      ? "bg-[#9B2C2C] text-white"
                      : "border border-[#E9D1CB] bg-white text-[#241A14] hover:bg-[#F5EFE6]"
                  }`}
                >
                  {f.label}
                </Link>
              );
            })}
            <Link href="/listings/new" className="btn-secondary !min-h-[38px]">
              <PlusIcon className="h-4 w-4" />
              <span>Post notice</span>
            </Link>
          </div>
        </div>

        <div className="aspect-[4/3] w-full overflow-hidden rounded-xl bg-[#F5EFE6]">
          <img
            src="/images/lost-found-hero.jpg"
            alt="Backpack resting outdoors on a stone ledge"
            width={1000}
            height={750}
            className="h-full w-full object-cover"
          />
        </div>
      </section>

      <p className="inline-flex items-center gap-2 text-xs text-[#5C4E44]">
        <ShieldCheckIcon className="h-4 w-4 shrink-0 text-[#A63D19]" />
        <span>
          Claim proofs are private — only the claimant, notice owner, and moderators can view them.
        </span>
      </p>

      {notices.length === 0 ? (
        <div className="rounded-2xl border border-[#EAE0D2] bg-white px-6 py-12 text-center space-y-2">
          <p className="text-sm font-medium text-[#241A14]">No active Lost &amp; Found notices here.</p>
          <p className="text-xs text-[#5C4E44]">If you lost or found something nearby, post a notice.</p>
        </div>
      ) : (
        <div className="divide-y divide-[#EAE0D2] border-y border-[#EAE0D2]">
          {notices.map((n) => (
            <Link
              key={n.id}
              href={n.canonicalPath ?? buildListingPath(n)}
              className="group flex flex-col justify-between gap-3 py-5 transition hover:bg-[#F5EFE6]/60 sm:flex-row sm:items-center sm:px-3"
            >
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${kindBadgeClass(n.kind)}`}
                  >
                    {kindLabel(n.kind)}
                  </span>
                  <span className="text-xs text-[#5C4E44]">{n.category.name}</span>
                </div>
                <h2 className="text-base font-semibold text-[#241A14] group-hover:underline">
                  {n.title}
                </h2>
                <p className="inline-flex items-center gap-1 text-xs text-[#5C4E44]">
                  <MapPinIcon className="h-3.5 w-3.5" />
                  <span>
                    {n.community.name}
                    {n.approxArea ? ` · ${n.approxArea}` : ""}
                  </span>
                </p>
              </div>
              <span className="whitespace-nowrap text-xs font-semibold text-[#A63D19]">
                View &amp; claim →
              </span>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
