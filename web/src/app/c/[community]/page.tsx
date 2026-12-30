import type { Metadata } from "next";
import Link from "next/link";
import { ListingCard } from "@/components/ListingCard";
import { getApiBase, type ListingSummaryDto } from "@/lib/api";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ community: string }>;
}): Promise<Metadata> {
  const { community } = await params;
  const label = community.replace(/-/g, " ");
  return {
    title: `${label} Listings`,
    description: `Borrow, lend, buy, sell, and discover community listings in ${label} on ShareHub.`,
    alternates: { canonical: `/c/${community}` },
  };
}

export default async function CommunityHubPage({
  params,
}: {
  params: Promise<{ community: string }>;
}) {
  const { community } = await params;
  let items: ListingSummaryDto[] = [];
  try {
    const res = await fetch(
      `${getApiBase()}/api/v1/listings?community=${encodeURIComponent(community)}&limit=24`,
      { cache: "no-store" },
    );
    if (res.ok) {
      const json = (await res.json()) as { data: ListingSummaryDto[] };
      items = json.data ?? [];
    }
  } catch {
    items = [];
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-teal-700">Community</p>
          <h1 className="text-2xl font-bold capitalize text-slate-900">
            {community.replace(/-/g, " ")}
          </h1>
        </div>
        <Link href="/" className="text-sm text-slate-600 hover:text-teal-700">
          ← All listings
        </Link>
      </div>

      {items.length === 0 ? (
        <div className="card p-10 text-center text-sm text-slate-500">
          No active listings in this community yet.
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
