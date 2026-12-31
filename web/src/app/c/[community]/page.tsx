import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeftIcon } from "@/components/Icons";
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
    description: `Borrow, lend, buy, sell, and discover community listings in ${label} on CollegeBazar.`,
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
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#EAE0D2] pb-5">
        <div className="space-y-1">
          <h1 className="text-3xl font-extrabold capitalize tracking-tight text-[#241A14]">
            {community.replace(/-/g, " ")}
          </h1>
          <p className="tabular-nums text-sm text-[#5C4E44]">
            {items.length} active community listing{items.length === 1 ? "" : "s"}
          </p>
        </div>
        <Link href="/marketplace" className="btn-secondary">
          <ArrowLeftIcon className="h-4 w-4" />
          <span>Explore Marketplace</span>
        </Link>
      </div>

      {items.length === 0 ? (
        <div className="rounded-2xl border border-[#EAE0D2] bg-white p-12 text-center space-y-3">
          <p className="text-sm font-medium text-[#241A14]">No active listings in this community yet.</p>
          <Link href="/listings/new" className="btn-primary">List the first item</Link>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {items.map((item) => (
            <ListingCard key={item.id} item={item} />
          ))}
        </div>
      )}
    </div>
  );
}
