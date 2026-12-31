import Link from "next/link";
import { BrandMarkIcon } from "@/components/Icons";
import { CASH_DISCLAIMER } from "@/lib/api";

const POPULAR_CATEGORIES = [
  { href: "/category/electronics-gadgets", label: "Electronics & Gadgets" },
  { href: "/category/books-study", label: "Books & Study Material" },
  { href: "/category/tools-equipment", label: "Tools & Equipment" },
  { href: "/category/sports-fitness", label: "Sports & Fitness" },
  { href: "/category/hostel-home", label: "Hostel & Home" },
  { href: "/category/cycles-mobility", label: "Cycles & Mobility" },
];

export function Footer() {
  return (
    <footer className="mt-16 border-t border-[#EAE0D2] bg-white">
      <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8">
        <div className="grid gap-10 sm:grid-cols-2 lg:grid-cols-[1.5fr_1fr_1fr_1fr]">
          {/* Brand column */}
          <div className="space-y-3">
            <Link href="/" className="inline-flex items-center gap-2">
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-[#FBECE6] text-[#A63D19]">
                <BrandMarkIcon className="h-4 w-4" />
              </span>
              <span translate="no" className="text-base font-extrabold tracking-tight text-[#241A14]">
                College<span className="text-[#A63D19]">Bazar</span>
              </span>
            </Link>
            <p className="max-w-xs text-sm leading-relaxed text-[#5C4E44]">
              Borrow More, Own Less. A peer-to-peer campus and neighborhood marketplace for borrowing, lending, buying, selling, and recovering lost items.
            </p>
            <p className="max-w-xs rounded-xl border border-[#F1DEB3] bg-[#FDF6E7] px-3 py-2 text-xs leading-relaxed text-[#6B440A]">
              {CASH_DISCLAIMER}
            </p>
          </div>

          {/* Marketplace */}
          <div className="space-y-3">
            <h2 className="text-sm font-bold text-[#241A14]">Marketplace</h2>
            <ul className="space-y-2 text-sm text-[#5C4E44]">
              <li><Link href="/marketplace" className="hover:text-[#A63D19]">Explore All</Link></li>
              <li><Link href="/marketplace?kind=lend" className="hover:text-[#A63D19]">Borrow &amp; Lend</Link></li>
              <li><Link href="/marketplace?kind=sell" className="hover:text-[#A63D19]">Buy &amp; Sell</Link></li>
              <li><Link href="/marketplace?kind=wanted" className="hover:text-[#A63D19]">Wanted Board</Link></li>
              <li><Link href="/lost-found" className="hover:text-[#A63D19]">Lost &amp; Found</Link></li>
              <li><Link href="/listings/new" className="hover:text-[#A63D19]">List an Item</Link></li>
            </ul>
          </div>

          {/* Popular Categories */}
          <div className="space-y-3">
            <h2 className="text-sm font-bold text-[#241A14]">Categories</h2>
            <ul className="space-y-2 text-sm text-[#5C4E44]">
              {POPULAR_CATEGORIES.map((c) => (
                <li key={c.href}>
                  <Link href={c.href} className="hover:text-[#A63D19]">{c.label}</Link>
                </li>
              ))}
            </ul>
          </div>

          {/* Company & Legal */}
          <div className="space-y-3">
            <h2 className="text-sm font-bold text-[#241A14]">Company &amp; Help</h2>
            <ul className="space-y-2 text-sm text-[#5C4E44]">
              <li><Link href="/about" className="hover:text-[#A63D19]">About CollegeBazar</Link></li>
              <li><Link href="/how-it-works" className="hover:text-[#A63D19]">How It Works</Link></li>
              <li><Link href="/contact" className="hover:text-[#A63D19]">Contact &amp; Support</Link></li>
              <li><Link href="/privacy" className="hover:text-[#A63D19]">Privacy Policy</Link></li>
              <li><Link href="/terms" className="hover:text-[#A63D19]">Terms &amp; Conditions</Link></li>
              <li><Link href="/admin/login" className="hover:text-[#A63D19]">Staff Sign In</Link></li>
            </ul>
          </div>
        </div>

        <div className="mt-10 flex flex-col gap-2 border-t border-[#EAE0D2] pt-6 text-xs text-[#5C4E44] sm:flex-row sm:items-center sm:justify-between">
          <p>© 2026 CollegeBazar. Built for campus and local communities in India.</p>
          <p>Zero platform fees · Direct cash settlement · Email OTP verified</p>
        </div>
      </div>
    </footer>
  );
}
