import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeftIcon } from "@/components/Icons";
import { ListingCard } from "@/components/ListingCard";
import { getApiBase, type ListingSummaryDto } from "@/lib/api";

export const dynamic = "force-dynamic";

const CATEGORY_PHOTOS: Record<string, string> = {
  "electronics-gadgets": "/images/cat-electronics.jpg",
  "books-study": "/images/cat-books.jpg",
  "tools-equipment": "/images/cat-tools.jpg",
  "sports-fitness": "/images/cat-sports.jpg",
  "hostel-home": "/images/cat-furniture.jpg",
  "cycles-mobility": "/images/cat-cycles.jpg",
};

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const label = slug.replace(/-/g, " ");
  return {
    title: `${label} — CollegeBazar`,
    description: `Browse ${label} items available to borrow, buy, or find on CollegeBazar.`,
    alternates: { canonical: `/category/${slug}` },
  };
}

export default async function CategoryHubPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  let items: ListingSummaryDto[] = [];
  try {
    const res = await fetch(
      `${getApiBase()}/api/v1/listings?category=${encodeURIComponent(slug)}&limit=24`,
      { cache: "no-store" },
    );
    if (res.ok) {
      const json = (await res.json()) as { data: ListingSummaryDto[] };
      items = json.data ?? [];
    }
  } catch {
    items = [];
  }

  const bannerImg = CATEGORY_PHOTOS[slug];
  const label = slug.replace(/-/g, " ");

  return (
    <div className="space-y-8">
      <section className="grid items-center gap-6 rounded-2xl border border-[#EAE0D2] bg-[#F5EFE6] p-6 sm:p-8 md:grid-cols-[1.25fr_0.75fr]">
        <div className="space-y-3">
          <h1 className="text-3xl font-extrabold capitalize tracking-tight text-[#241A14]">
            {label}
          </h1>
          <p className="tabular-nums text-sm text-[#5C4E44]">
            {items.length} active listing{items.length === 1 ? "" : "s"} across CollegeBazar communities.
          </p>
          <div className="pt-1">
            <Link href="/marketplace" className="btn-secondary">
              <ArrowLeftIcon className="h-4 w-4" />
              <span>All categories</span>
            </Link>
          </div>
        </div>
        {bannerImg && (
          <div className="aspect-[4/3] w-full overflow-hidden rounded-xl bg-white">
            <img src={bannerImg} alt={label} width={800} height={600} className="h-full w-full object-cover" />
          </div>
        )}
      </section>

      {items.length === 0 ? (
        <div className="rounded-2xl border border-[#EAE0D2] bg-white p-12 text-center space-y-3">
          <p className="text-sm font-medium text-[#241A14]">No active listings in this category yet.</p>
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
