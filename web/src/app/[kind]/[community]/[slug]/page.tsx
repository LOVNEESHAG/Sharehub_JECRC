import type { Metadata } from "next";
import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import { ListingDetailClient } from "@/components/ListingDetailClient";
import {
  extractShortIdFromParam,
  formatInrFromPaise,
  getApiBase,
  kindBadgeClass,
  kindLabel,
  type ListingDetailResponse,
} from "@/lib/api";

export const dynamic = "force-dynamic";

const ALLOWED_PREFIXES = new Set(["borrow", "buy-sell", "lost-found", "wanted"]);

async function fetchListing(shortId: string): Promise<ListingDetailResponse | null> {
  try {
    const res = await fetch(`${getApiBase()}/api/v1/listings/${encodeURIComponent(shortId)}`, {
      cache: "no-store",
    });
    if (!res.ok) return null;
    return (await res.json()) as ListingDetailResponse;
  } catch {
    return null;
  }
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ kind: string; community: string; slug: string }>;
}): Promise<Metadata> {
  const { kind, slug } = await params;
  if (!ALLOWED_PREFIXES.has(kind)) return {};
  const data = await fetchListing(extractShortIdFromParam(slug));
  if (!data) return { title: "Listing not found", robots: { index: false, follow: false } };

  return {
    title: data.seo.title,
    description: data.seo.description,
    alternates: { canonical: data.seo.canonicalPath },
    robots: data.seo.indexable ? { index: true, follow: true } : { index: false, follow: false },
    openGraph: {
      title: data.seo.title,
      description: data.seo.description,
      ...(data.seo.ogImageUrl ? { images: [{ url: data.seo.ogImageUrl }] } : {}),
    },
  };
}

export default async function ListingDetailPage({
  params,
}: {
  params: Promise<{ kind: string; community: string; slug: string }>;
}) {
  const { kind, community, slug } = await params;
  if (!ALLOWED_PREFIXES.has(kind)) notFound();

  const shortId = extractShortIdFromParam(slug);
  const data = await fetchListing(shortId);
  if (!data) notFound();

  const currentPath = `/${kind}/${community}/${slug}`;
  if (data.seo.canonicalPath && data.seo.canonicalPath !== currentPath) {
    permanentRedirect(data.seo.canonicalPath);
  }

  const { listing, seo } = data;
  const d = listing.details;

  return (
    <div className="space-y-6">
      {seo.schemaOrg && (
        <script
          type="application/ld+json"
          // Serialized strictly from backend-generated Product/Offer JSON-LD (zero raw user HTML)
          dangerouslySetInnerHTML={{ __html: JSON.stringify(seo.schemaOrg) }}
        />
      )}

      <nav className="flex items-center gap-2 text-xs text-slate-500">
        <Link href="/" className="hover:text-teal-700">
          Home
        </Link>
        <span>/</span>
        <Link href={`/c/${listing.community.slug}`} className="hover:text-teal-700">
          {listing.community.name}
        </Link>
        <span>/</span>
        <Link href={`/category/${listing.category.slug}`} className="hover:text-teal-700">
          {listing.category.name}
        </Link>
      </nav>

      <div className="grid gap-8 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <div className="card overflow-hidden bg-slate-100">
            {listing.images.length > 0 ? (
              <div className="grid gap-2 p-2 sm:grid-cols-2">
                {listing.images.map((img) => (
                  <img
                    key={img.id}
                    src={img.url}
                    alt={listing.title}
                    className="aspect-[4/3] w-full rounded-lg object-cover"
                  />
                ))}
              </div>
            ) : (
              <div className="flex aspect-[16/9] items-center justify-center text-sm text-slate-400">
                No photos provided
              </div>
            )}
          </div>

          <div className="card space-y-4 p-6">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`rounded-full px-3 py-0.5 text-xs font-semibold ${kindBadgeClass(listing.kind)}`}
              >
                {kindLabel(listing.kind)}
              </span>
              <span className="text-xs text-slate-500">
                {listing.community.name}, {listing.community.city}
                {listing.approxArea ? ` • Near ${listing.approxArea}` : ""}
              </span>
            </div>

            <h1 className="text-2xl font-bold text-slate-900">{listing.title}</h1>
            <p className="whitespace-pre-line text-sm leading-relaxed text-slate-700">
              {listing.description}
            </p>

            <div className="grid grid-cols-2 gap-3 border-t border-slate-100 pt-4 text-sm sm:grid-cols-3">
              {listing.kind === "lend" && (
                <>
                  <div>
                    <p className="text-xs text-slate-500">Rent / day</p>
                    <p className="font-semibold text-teal-800">
                      {formatInrFromPaise(d.rentPerDayPaise as number)}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-slate-500">Refundable deposit</p>
                    <p className="font-semibold">
                      {formatInrFromPaise(d.depositPaise as number)}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-slate-500">Condition</p>
                    <p className="font-semibold capitalize">{String(d.condition ?? "—").replace("_", " ")}</p>
                  </div>
                </>
              )}
              {listing.kind === "sell" && (
                <>
                  <div>
                    <p className="text-xs text-slate-500">Price</p>
                    <p className="font-semibold text-teal-800">
                      {formatInrFromPaise(d.pricePaise as number)}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-slate-500">Negotiable</p>
                    <p className="font-semibold">{d.isNegotiable ? "Yes" : "Fixed"}</p>
                  </div>
                  <div>
                    <p className="text-xs text-slate-500">Condition</p>
                    <p className="font-semibold capitalize">{String(d.condition ?? "—").replace("_", " ")}</p>
                  </div>
                </>
              )}
              {(listing.kind === "lost" || listing.kind === "found") && (
                <div>
                  <p className="text-xs text-slate-500">Event date</p>
                  <p className="font-semibold">{String(d.eventDate ?? "—")}</p>
                </div>
              )}
              {listing.kind === "wanted" && (
                <>
                  <div>
                    <p className="text-xs text-slate-500">Max budget</p>
                    <p className="font-semibold">
                      {formatInrFromPaise(d.maxBudgetPaise as number | null)}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-slate-500">Needed by</p>
                    <p className="font-semibold">{String(d.neededByDate ?? "Flexible")}</p>
                  </div>
                </>
              )}
            </div>

            <div className="border-t border-slate-100 pt-4 text-xs text-slate-500">
              Posted by <span className="font-semibold text-slate-700">{listing.owner.displayName}</span>{" "}
              • {listing.owner.completedBorrowsCount} completed borrows
            </div>
          </div>
        </div>

        <aside className="space-y-4">
          <ListingDetailClient listing={listing} />
        </aside>
      </div>
    </div>
  );
}
