import type { Metadata } from "next";
import Link from "next/link";
import { ListingCard } from "@/components/ListingCard";
import { getApiBase, type ListingSummaryDto } from "@/lib/api";

export const dynamic = "force-dynamic";

async function loadCombo(community: string, category: string): Promise<ListingSummaryDto[]> {
  try {
    const res = await fetch(
      `${getApiBase()}/api/v1/listings?community=${encodeURIComponent(community)}&category=${encodeURIComponent(category)}&limit=24`,
      { cache: "no-store" },
    );
    if (!res.ok) return [];
    const json = (await res.json()) as { data: ListingSummaryDto[] };
    return json.data ?? [];
  } catch {
    return [];
  }
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ community: string; category: string }>;
}): Promise<Metadata> {
  const { community, category } = await params;
  const items = await loadCombo(community, category);
  // Thin-content protection: only index combo hubs with >= 3 active listings
  const indexable = items.length >= 3;
  return {
    title: `${category.replace(/-/g, " ")} in ${community.replace(/-/g, " ")}`,
    alternates: { canonical: `/c/${community}/${category}` },
    robots: indexable ? { index: true, follow: true } : { index: false, follow: true },
  };
}

export default async function ComboHubPage({
  params,
}: {
  params: Promise<{ community: string; category: string }>;
}) {
  const { community, category } = await params;
  const items = await loadCombo(community, category);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-teal-700">
            {community.replace(/-/g, " ")}
          </p>
          <h1 className="text-2xl font-bold capitalize text-slate-900">
            {category.replace(/-/g, " ")}
          </h1>
        </div>
        <Link href={`/c/${community}`} className="text-sm text-slate-600 hover:text-teal-700">
          ← Back to community
        </Link>
      </div>

      {items.length === 0 ? (
        <div className="card p-10 text-center text-sm text-slate-500">
          No active listings found here yet.
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {items.map((item) => (
            <ListingCard key={item.id} item={item} />
          ))}
        </div>
      )}
    </div>
  );
}
