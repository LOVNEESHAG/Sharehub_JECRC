import type { Metadata } from "next";
import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import { CategoryIcon, MapPinIcon, ShieldCheckIcon } from "@/components/Icons";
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

  const cleanTitle = data.seo.title
    .replace(/\s*\|\s*ShareHub\s*$/i, "")
    .replace(/\bShareHub\b/gi, "CollegeBazar")
    .trim();
  const cleanDescription = data.seo.description.replace(/\bShareHub\b/gi, "CollegeBazar");

  return {
    title: cleanTitle,
    description: cleanDescription,
    alternates: { canonical: data.seo.canonicalPath },
    robots: data.seo.indexable ? { index: true, follow: true } : { index: false, follow: false },
    openGraph: {
      title: cleanTitle,
      description: cleanDescription,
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
  const ownerInitials = listing.owner.displayName
    .split(/\s+/)
    .map((p) => p.match(/[A-Za-z0-9]/)?.[0]?.toUpperCase() ?? "")
    .filter(Boolean)
    .slice(0, 2)
    .join("");
  const memberSinceYear = new Intl.DateTimeFormat("en-IN", { year: "numeric" }).format(
    new Date(listing.owner.memberSince),
  );

  return (
    <div className="space-y-6">
      {seo.schemaOrg && (
        <script
          type="application/ld+json"
          // Serialized strictly from backend-generated Product/Offer JSON-LD, escaping '<' against script breakout
          dangerouslySetInnerHTML={{ __html: JSON.stringify(seo.schemaOrg).replace(/</g, "\\u003c") }}
        />
      )}

      <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-2 text-xs text-[#5C4E44]">
        <Link href="/" className="hover:text-[#A63D19]">Home</Link>
        <span>/</span>
        <Link
          href={listing.kind === "lost" || listing.kind === "found" ? "/lost-found" : "/marketplace"}
          className="hover:text-[#A63D19]"
        >
          {listing.kind === "lost" || listing.kind === "found" ? "Lost & Found" : "Marketplace"}
        </Link>
        <span>/</span>
        <Link href={`/category/${listing.category.slug}`} className="hover:text-[#A63D19]">
          {listing.category.name}
        </Link>
        <span>/</span>
        <Link href={`/c/${listing.community.slug}`} className="hover:text-[#A63D19]">
          {listing.community.name}
        </Link>
      </nav>

      <div className="grid gap-8 lg:grid-cols-[1.35fr_0.9fr]">
        <div className="space-y-6">
          {/* Consistent aspect-[4/3] + rounded-xl gallery */}
          {listing.images.length > 0 ? (
            <div className={`grid gap-3 ${listing.images.length > 1 ? "sm:grid-cols-2" : ""}`}>
              {listing.images.map((img, i) => (
                <div
                  key={img.id}
                  className="aspect-[4/3] w-full overflow-hidden rounded-xl border border-[#EAE0D2] bg-[#F5EFE6]"
                >
                  <img
                    src={img.url}
                    alt={`${listing.title} — photo ${i + 1}`}
                    width={img.width ?? 800}
                    height={img.height ?? 600}
                    className="h-full w-full object-cover"
                  />
                </div>
              ))}
            </div>
          ) : (
            <div className="flex aspect-[4/3] w-full flex-col items-center justify-center gap-2 rounded-xl border border-[#EAE0D2] bg-[#F5EFE6] text-[#7C6D60]">
              <span className="inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-white text-[#A63D19]">
                <CategoryIcon slug={listing.category.slug} className="h-7 w-7" />
              </span>
              <span className="text-sm font-medium">{listing.category.name} · No photo uploaded yet</span>
            </div>
          )}

          {/* Open editorial content */}
          <div className="space-y-5">
            <div className="flex flex-wrap items-center gap-2.5">
              <span
                className={`rounded-full px-3 py-0.5 text-xs font-semibold ${kindBadgeClass(listing.kind)}`}
              >
                {kindLabel(listing.kind)}
              </span>
              <Link
                href={`/category/${listing.category.slug}`}
                className="text-xs font-medium text-[#A63D19] hover:underline"
              >
                {listing.category.name}
              </Link>
              <span className="inline-flex items-center gap-1 text-xs text-[#5C4E44]">
                <MapPinIcon className="h-3.5 w-3.5" />
                {listing.community.name}, {listing.community.city}
                {listing.approxArea ? ` · Near ${listing.approxArea}` : ""}
              </span>
            </div>

            <h1 className="text-2xl font-extrabold tracking-tight text-[#241A14] sm:text-3xl">
              {listing.title}
            </h1>

            <p className="max-w-prose whitespace-pre-line text-sm leading-relaxed text-[#463A32]">
              {listing.description}
            </p>

            {/* Key details strip */}
            <div className="grid grid-cols-2 gap-4 border-y border-[#EAE0D2] py-5 text-sm sm:grid-cols-3">
              {listing.kind === "lend" && (
                <>
                  <div>
                    <p className="text-xs text-[#5C4E44]">Rent per day</p>
                    <p className="tabular-nums text-lg font-bold text-[#A63D19]">
                      {formatInrFromPaise(d.rentPerDayPaise as number)}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-[#5C4E44]">Refundable deposit</p>
                    <p className="tabular-nums text-lg font-semibold text-[#241A14]">
                      {formatInrFromPaise(d.depositPaise as number)}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-[#5C4E44]">Condition</p>
                    <p className="text-lg font-semibold capitalize text-[#241A14]">
                      {String(d.condition ?? "—").replace("_", " ")}
                    </p>
                  </div>
                </>
              )}
              {listing.kind === "sell" && (
                <>
                  <div>
                    <p className="text-xs text-[#5C4E44]">Price</p>
                    <p className="tabular-nums text-lg font-bold text-[#A63D19]">
                      {formatInrFromPaise(d.pricePaise as number)}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-[#5C4E44]">Negotiable</p>
                    <p className="text-lg font-semibold text-[#241A14]">
                      {d.isNegotiable ? "Yes" : "Fixed"}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-[#5C4E44]">Condition</p>
                    <p className="text-lg font-semibold capitalize text-[#241A14]">
                      {String(d.condition ?? "—").replace("_", " ")}
                    </p>
                  </div>
                </>
              )}
              {(listing.kind === "lost" || listing.kind === "found") && (
                <div>
                  <p className="text-xs text-[#5C4E44]">Event date</p>
                  <p className="tabular-nums text-lg font-semibold text-[#241A14]">
                    {String(d.eventDate ?? "—")}
                  </p>
                </div>
              )}
              {listing.kind === "wanted" && (
                <>
                  <div>
                    <p className="text-xs text-[#5C4E44]">Max budget</p>
                    <p className="tabular-nums text-lg font-bold text-[#A63D19]">
                      {formatInrFromPaise(d.maxBudgetPaise as number | null)}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-[#5C4E44]">Needed by</p>
                    <p className="tabular-nums text-lg font-semibold text-[#241A14]">
                      {String(d.neededByDate ?? "Flexible")}
                    </p>
                  </div>
                </>
              )}
            </div>

            {/* Owner summary */}
            <div className="flex items-center gap-3.5 rounded-2xl bg-[#F5EFE6] px-4 py-3.5">
              <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#A63D19] text-sm font-bold text-white">
                {ownerInitials || "CB"}
              </span>
              <div className="min-w-0 flex-1 text-xs">
                <p className="flex items-center gap-1.5 text-sm font-bold text-[#241A14]">
                  <span className="truncate">{listing.owner.displayName}</span>
                  <ShieldCheckIcon className="h-4 w-4 shrink-0 text-[#1D5E4C]" />
                </p>
                <p className="tabular-nums text-[#5C4E44]">
                  Verified email · Member since {memberSinceYear} · {listing.owner.completedBorrowsCount} completed borrow{listing.owner.completedBorrowsCount === 1 ? "" : "s"}
                </p>
              </div>
            </div>
          </div>
        </div>

        <aside className="space-y-4 lg:sticky lg:top-24 lg:self-start">
          <ListingDetailClient listing={listing} />
        </aside>
      </div>
    </div>
  );
}
