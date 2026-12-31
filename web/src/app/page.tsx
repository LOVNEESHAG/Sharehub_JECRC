import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import {
  ArrowRightIcon,
  CalendarIcon,
  CompassIcon,
  HandshakeIcon,
  LockIcon,
  MapPinIcon,
  PlusIcon,
  SearchIcon,
  ShieldCheckIcon,
  ShoppingBagIcon,
  WalletIcon,
} from "@/components/Icons";
import { ListingCard } from "@/components/ListingCard";
import { getApiBase, type CommunityDto, type ListingSummaryDto } from "@/lib/api";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "CollegeBazar — Borrow More, Own Less",
  description:
    "Borrow, lend, buy, sell, and recover lost items with people across your campus and neighborhood.",
  alternates: { canonical: "/" },
};

const POPULAR_CATEGORIES = [
  { slug: "electronics-gadgets", label: "Electronics", image: "/images/cat-electronics.jpg", alt: "Laptop and black headphones on a wooden desk" },
  { slug: "books-study", label: "Books & Study", image: "/images/cat-books.jpg", alt: "Open textbooks arranged in warm light" },
  { slug: "tools-equipment", label: "Tools & DIY", image: "/images/cat-tools.jpg", alt: "Cordless drill, multimeter, and hand tools" },
  { slug: "sports-fitness", label: "Sports & Fitness", image: "/images/cat-sports.jpg", alt: "Tennis serve on a sunlit terracotta clay court" },
  { slug: "hostel-home", label: "Hostel & Home", image: "/images/cat-furniture.jpg", alt: "Wooden study desk, chair, lamp, and kettle" },
  { slug: "cycles-mobility", label: "Cycles & Mobility", image: "/images/cat-cycles.jpg", alt: "Vintage white bicycle with leather saddle" },
];

async function fetchJson<T>(path: string, fallback: T): Promise<T> {
  try {
    const res = await fetch(`${getApiBase()}/api/v1${path}`, { cache: "no-store" });
    if (!res.ok) return fallback;
    return (await res.json()) as T;
  } catch {
    return fallback;
  }
}

export default async function HomePage() {
  const cookieStore = await cookies();
  const savedSlug = cookieStore.get("cb_community")?.value ?? "";
  const savedLabel = cookieStore.get("cb_location_label")?.value ?? "";

  const listingsQs = new URLSearchParams({ limit: "30" });
  if (savedSlug) listingsQs.set("community", savedSlug);

  const [commRes, listingsRes] = await Promise.all([
    fetchJson<{ data: CommunityDto[] }>("/communities", { data: [] }),
    fetchJson<{ data: ListingSummaryDto[] }>(`/listings?${listingsQs.toString()}`, { data: [] }),
  ]);

  const activeComm = commRes.data.find((c) => c.slug === savedSlug);
  const locationLabel =
    savedLabel || (activeComm ? `${activeComm.name}, ${activeComm.city}` : "Across campuses & neighborhoods");

  // Deduplicate identical titles so featured items stay diverse
  const seenTitles = new Set<string>();
  const featuredItems = listingsRes.data
    .filter((i) => i.kind !== "lost" && i.kind !== "found")
    .filter((i) => {
      const key = i.title.trim().toLowerCase();
      if (seenTitles.has(key)) return false;
      seenTitles.add(key);
      return true;
    })
    .slice(0, 4);

  return (
    <div className="space-y-16 py-2 sm:py-6">
      {/* 1. Editorial Hero + Prominent Search */}
      <section className="grid items-center gap-8 lg:grid-cols-[1.08fr_0.92fr] lg:gap-12">
        <div className="space-y-6">
          <div className="space-y-4">
            <h1 className="text-4xl font-extrabold leading-[1.08] tracking-[-0.03em] text-[#241A14] sm:text-5xl lg:text-[3.4rem]">
              Borrow More,{" "}
              <span className="text-[#A63D19]">Own Less.</span>
            </h1>
            <p className="max-w-xl text-base leading-relaxed text-[#5C4E44] sm:text-lg">
              Discover useful gear nearby, lend what sits idle, buy or sell essentials, and recover lost items inside your community.
            </p>
          </div>

          <form action="/marketplace" method="GET" className="max-w-xl space-y-2.5">
            {savedSlug && <input type="hidden" name="community" value={savedSlug} />}
            <div className="shadow-soft flex flex-col gap-2 rounded-2xl border border-[#EAE0D2] bg-white p-2 sm:flex-row sm:items-center sm:rounded-full">
              <div className="relative flex-1">
                <SearchIcon className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#847568]" />
                <input
                  type="search"
                  name="q"
                  aria-label="Search marketplace items"
                  placeholder="Try camera, drill, textbook, cycle…"
                  className="h-11 w-full rounded-full bg-transparent pl-10 pr-3 text-sm text-[#241A14] placeholder:text-[#847568] focus:outline-none"
                />
              </div>
              <button type="submit" className="btn-primary !min-h-[42px] !px-6">
                Search
              </button>
            </div>
            <p className="inline-flex items-center gap-1.5 pl-1 text-xs text-[#5C4E44]">
              <MapPinIcon className="h-3.5 w-3.5 text-[#A63D19]" />
              <span>Showing items for {locationLabel}</span>
            </p>
          </form>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Link href="/marketplace" className="btn-secondary">
              Explore Marketplace
            </Link>
            <Link href="/listings/new" className="btn-ghost !text-[#A63D19]">
              <PlusIcon className="h-4 w-4" />
              <span>List an Item</span>
            </Link>
          </div>
        </div>

        <div className="shadow-soft aspect-[4/3] w-full overflow-hidden rounded-2xl bg-[#F5EFE6]">
          <img
            src="/images/hero-sharing.jpg"
            alt="Students collaborating around laptops and books in a sunlit library"
            width={1200}
            height={900}
            fetchPriority="high"
            className="h-full w-full object-cover"
          />
        </div>
      </section>

      {/* 2. Two Core Pathways: Buy, Sell & Borrow + Lost & Found */}
      <section aria-label="Core sections" className="grid gap-6 md:grid-cols-2">
        <Link
          href="/marketplace"
          className="group flex flex-col justify-between gap-5 rounded-2xl border border-[#EFE2C6] bg-[#FBF5E8] p-5 transition duration-150 hover:border-[#DEC595] sm:p-6"
        >
          <div className="space-y-4">
            <div className="relative aspect-[4/3] w-full overflow-hidden rounded-xl bg-[#F5EFE6]">
              <img
                src="/images/marketplace-hero.jpg"
                alt="Camera, lens, film, and tripod packed inside an open backpack"
                width={1000}
                height={750}
                loading="lazy"
                className="h-full w-full object-cover transition duration-200 group-hover:scale-[1.02]"
              />
            </div>
            <div className="space-y-1.5">
              <h2 className="text-2xl font-bold text-[#241A14]">Buy, Sell &amp; Borrow</h2>
              <p className="text-sm leading-relaxed text-[#5C4E44]">
                Book items with conflict-free dates, lend spare gear, or find pre-owned campus essentials with zero commission.
              </p>
            </div>
          </div>
          <span className="inline-flex w-fit items-center gap-2 rounded-full bg-[#A63D19] px-4 py-2 text-sm font-semibold text-white transition group-hover:bg-[#8C3213]">
            <span>Explore Marketplace</span>
            <ArrowRightIcon className="h-4 w-4 transition group-hover:translate-x-0.5" />
          </span>
        </Link>

        <Link
          href="/lost-found"
          className="group flex flex-col justify-between gap-5 rounded-2xl border border-[#F0DCD7] bg-[#FBF1EE] p-5 transition duration-150 hover:border-[#DFB9AF] sm:p-6"
        >
          <div className="space-y-4">
            <div className="relative aspect-[4/3] w-full overflow-hidden rounded-xl bg-[#F5EFE6]">
              <img
                src="/images/lost-found-hero.jpg"
                alt="Student backpack sitting outdoors on a stone wall"
                width={1000}
                height={750}
                loading="lazy"
                className="h-full w-full object-cover transition duration-200 group-hover:scale-[1.02]"
              />
            </div>
            <div className="space-y-1.5">
              <h2 className="text-2xl font-bold text-[#241A14]">Lost &amp; Found</h2>
              <p className="text-sm leading-relaxed text-[#5C4E44]">
                Report misplaced or found belongings safely. Claim proofs stay strictly private between claimant, owner, and moderators.
              </p>
            </div>
          </div>
          <span className="inline-flex w-fit items-center gap-2 rounded-full border border-[#DFB9AF] bg-white px-4 py-2 text-sm font-semibold text-[#241A14] transition group-hover:border-[#A63D19] group-hover:text-[#A63D19]">
            <span>Open Noticeboard</span>
            <ArrowRightIcon className="h-4 w-4 transition group-hover:translate-x-0.5" />
          </span>
        </Link>
      </section>

      {/* 3. Popular Categories (6 unique real 4:3 photos, unboxed) */}
      <section className="space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h2 className="text-2xl font-bold tracking-tight text-[#241A14] sm:text-3xl">
            Popular categories
          </h2>
          <Link href="/marketplace" className="inline-flex items-center gap-1 text-sm font-semibold text-[#A63D19] hover:underline">
            <span>Browse all</span>
            <ArrowRightIcon className="h-4 w-4" />
          </Link>
        </div>

        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
          {POPULAR_CATEGORIES.map((cat) => (
            <Link
              key={cat.slug}
              href={`/category/${cat.slug}`}
              className="group space-y-2.5"
            >
              <div className="aspect-[4/3] w-full overflow-hidden rounded-xl bg-[#F5EFE6]">
                <img
                  src={cat.image}
                  alt={cat.alt}
                  width={400}
                  height={300}
                  loading="lazy"
                  className="h-full w-full object-cover transition duration-200 group-hover:scale-[1.04]"
                />
              </div>
              <p className="text-sm font-semibold text-[#241A14] transition group-hover:text-[#A63D19]">
                {cat.label}
              </p>
            </Link>
          ))}
        </div>
      </section>

      {/* 4. Featured / Nearby Live Items */}
      <section className="space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="space-y-1">
            <h2 className="text-2xl font-bold tracking-tight text-[#241A14] sm:text-3xl">
              {activeComm ? `Available in ${activeComm.name}` : "Nearby right now"}
            </h2>
            <p className="text-sm text-[#5C4E44]">
              Fresh listings ready to borrow, buy, or answer.
            </p>
          </div>
          <Link href="/marketplace" className="inline-flex items-center gap-1 text-sm font-semibold text-[#A63D19] hover:underline">
            <span>See all items</span>
            <ArrowRightIcon className="h-4 w-4" />
          </Link>
        </div>

        {featuredItems.length === 0 ? (
          <div className="rounded-2xl border border-[#EAE0D2] bg-white px-6 py-10 text-center text-sm text-[#5C4E44]">
            No active items in this location yet.{" "}
            <Link href="/listings/new" className="font-semibold text-[#A63D19] hover:underline">
              List the first item
            </Link>
            .
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {featuredItems.map((item) => (
              <ListingCard key={item.id} item={item} />
            ))}
          </div>
        )}
      </section>

      {/* 5. How CollegeBazar Works (3-step sequence, open layout) */}
      <section className="space-y-6 border-t border-[#EAE0D2] pt-12">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h2 className="text-2xl font-bold tracking-tight text-[#241A14] sm:text-3xl">
            How it works
          </h2>
          <Link href="/how-it-works" className="inline-flex items-center gap-1 text-sm font-semibold text-[#A63D19] hover:underline">
            <span>Full guide &amp; FAQs</span>
            <ArrowRightIcon className="h-4 w-4" />
          </Link>
        </div>

        <ol className="grid gap-8 md:grid-cols-3">
          {[
            {
              step: "1",
              icon: SearchIcon,
              title: "Find or list nearby",
              body: "Search by campus area or post a spare camera, tool, book, or cycle in under two minutes.",
            },
            {
              step: "2",
              icon: CalendarIcon,
              title: "Request conflict-free dates",
              body: "Pick pickup and return dates. Overlapping bookings are blocked automatically, and contacts stay hidden until approved.",
            },
            {
              step: "3",
              icon: HandshakeIcon,
              title: "Meet, confirm & return",
              body: "Both people confirm handover and return in the dashboard. Settle any agreed rent or deposit directly in cash.",
            },
          ].map((item) => {
            const Icon = item.icon;
            return (
              <li key={item.step} className="space-y-3">
                <div className="flex items-center gap-3">
                  <span className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-[#FBECE6] text-[#A63D19]">
                    <Icon className="h-5 w-5" />
                  </span>
                  <span className="tabular-nums text-xs font-bold text-[#5C4E44]">
                    Step {item.step}
                  </span>
                </div>
                <h3 className="text-lg font-bold text-[#241A14]">{item.title}</h3>
                <p className="text-sm leading-relaxed text-[#5C4E44]">{item.body}</p>
              </li>
            );
          })}
        </ol>
      </section>

      {/* 6. Why Borrow & Lend Split */}
      <section className="grid items-center gap-8 border-t border-[#EAE0D2] pt-12 lg:grid-cols-[0.95fr_1.05fr] lg:gap-12">
        <div className="aspect-[4/3] w-full overflow-hidden rounded-2xl bg-[#F5EFE6]">
          <img
            src="/images/community-trust.jpg"
            alt="Friends sharing laptops and notebooks around a wooden table"
            width={1000}
            height={750}
            loading="lazy"
            className="h-full w-full object-cover"
          />
        </div>

        <div className="space-y-6">
          <h2 className="text-2xl font-bold tracking-tight text-[#241A14] sm:text-3xl">
            Built for sharing, not hoarding
          </h2>
          <div className="divide-y divide-[#EAE0D2]">
            <div className="space-y-1.5 pb-5">
              <h3 className="text-base font-bold text-[#241A14]">Why borrow instead of buy</h3>
              <p className="text-sm leading-relaxed text-[#5C4E44]">
                Save money and hostel space by borrowing items you only need for a project, trip, or exam week — from verified neighbors nearby.
              </p>
            </div>
            <div className="space-y-1.5 py-5">
              <h3 className="text-base font-bold text-[#241A14]">Earn gently as a lender</h3>
              <p className="text-sm leading-relaxed text-[#5C4E44]">
                Set your own daily rate, refundable deposit, and pickup window. You keep 100% of what you agree on, paid directly in cash.
              </p>
            </div>
            <div className="space-y-1.5 pt-5">
              <h3 className="text-base font-bold text-[#241A14]">Active communities</h3>
              <div className="flex flex-wrap gap-2 pt-1">
                {commRes.data.map((c) => (
                  <Link
                    key={c.id}
                    href={`/c/${c.slug}`}
                    className="rounded-full border border-[#EAE0D2] bg-white px-3 py-1 text-xs font-medium text-[#241A14] transition hover:border-[#A63D19] hover:text-[#A63D19]"
                  >
                    {c.name} · {c.city}
                  </Link>
                ))}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 7. Trust & Safety Strip (authentic platform guarantees) */}
      <section aria-label="Trust and safety" className="grid gap-6 border-y border-[#EAE0D2] py-8 sm:grid-cols-2 lg:grid-cols-4">
        {[
          { icon: ShieldCheckIcon, title: "Verified email accounts", text: "Every member confirms a 6-digit email OTP before posting." },
          { icon: LockIcon, title: "Private contact reveal", text: "Phone numbers stay hidden until you explicitly approve sharing." },
          { icon: CompassIcon, title: "Safe Lost & Found claims", text: "Proof answers are never public or sent inside email alerts." },
          { icon: WalletIcon, title: "Direct cash settlement", text: "Zero gateway fees, wallets, or hidden platform commissions." },
        ].map((item) => {
          const Icon = item.icon;
          return (
            <div key={item.title} className="space-y-2">
              <Icon className="h-5 w-5 text-[#A63D19]" />
              <h3 className="text-sm font-bold text-[#241A14]">{item.title}</h3>
              <p className="text-xs leading-relaxed text-[#5C4E44]">{item.text}</p>
            </div>
          );
        })}
      </section>

      {/* 8. Strong Final CTA */}
      <section className="flex flex-col justify-between gap-6 rounded-2xl border border-[#EFE2C6] bg-[#FBF5E8] p-7 sm:flex-row sm:items-center sm:p-10">
        <div className="max-w-xl space-y-2">
          <h2 className="text-2xl font-extrabold tracking-tight text-[#241A14] sm:text-3xl">
            Have something sitting unused?
          </h2>
          <p className="text-sm leading-relaxed text-[#5C4E44]">
            List it for lending or sale in minutes, or check what neighbors are searching for today.
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-3">
          <Link href="/listings/new" className="btn-primary">
            <ShoppingBagIcon className="h-4 w-4" />
            <span>List an Item</span>
          </Link>
          <Link href="/marketplace" className="btn-secondary">
            Explore Items
          </Link>
        </div>
      </section>
    </div>
  );
}
