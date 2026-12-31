import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeftIcon } from "@/components/Icons";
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
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#EAE0D2] pb-5">
        <div className="space-y-1">
          <h1 className="text-3xl font-extrabold capitalize tracking-tight text-[#241A14]">
            {category.replace(/-/g, " ")} in {community.replace(/-/g, " ")}
          </h1>
          <p className="tabular-nums text-sm text-[#5C4E44]">
            {items.length} active listing{items.length === 1 ? "" : "s"}
          </p>
        </div>
        <Link href={`/c/${community}`} className="btn-secondary">
          <ArrowLeftIcon className="h-4 w-4" />
          <span>Back to community</span>
        </Link>
      </div>

      {items.length === 0 ? (
        <div className="rounded-2xl border border-[#EAE0D2] bg-white p-12 text-center space-y-3">
          <p className="text-sm font-medium text-[#241A14]">No active listings found here yet.</p>
          <Link href="/listings/new" className="btn-primary">List an item</Link>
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
