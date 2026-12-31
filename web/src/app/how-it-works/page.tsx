import type { Metadata } from "next";
import Link from "next/link";
import {
  CalendarIcon,
  ChevronDownIcon,
  CompassIcon,
  HandshakeIcon,
  SearchIcon,
} from "@/components/Icons";
import { CASH_DISCLAIMER } from "@/lib/api";

export const metadata: Metadata = {
  title: "How It Works",
  description:
    "Learn how borrowing, lending, buying, selling, and private Lost & Found claims work on CollegeBazar.",
  alternates: { canonical: "/how-it-works" },
};

const FAQS = [
  {
    q: "Does CollegeBazar hold payments or charge a commission?",
    a: "No. CollegeBazar has no online checkout, wallet, escrow, or fee. Users agree on any rental or deposit amount and settle directly in cash during handover.",
  },
  {
    q: "How do you prevent double bookings?",
    a: "Approved borrowing slots are enforced directly by PostgreSQL date-range exclusion constraints. Back-to-back bookings are allowed because dates use half-open [start, end) ranges.",
  },
  {
    q: "When does another user see my phone number or email?",
    a: "Never on public listings. Contact access is granted only after an owner approves a borrow request, chooses to share contact on an enquiry, or approves a Lost & Found claim. You can revoke access at any time.",
  },
  {
    q: "Are mobile numbers verified?",
    a: "No SMS OTP is used. Indian mobile numbers are format-validated only (10 digits starting with 6–9). Account ownership is verified through 6-digit email OTP.",
  },
  {
    q: "What if a handover or return goes wrong?",
    a: "Either party can open a dispute from the Dashboard. That freezes the booking slot and alerts a moderator to review the record and resolve it fairly.",
  },
];

export default function HowItWorksPage() {
  return (
    <div className="mx-auto max-w-4xl space-y-12 py-4">
      <div className="max-w-2xl space-y-3">
        <h1 className="text-3xl font-extrabold tracking-tight text-[#241A14] sm:text-4xl">
          How CollegeBazar works
        </h1>
        <p className="text-base leading-relaxed text-[#5C4E44]">
          Simple, conflict-free sharing built around verified email accounts, mutual confirmations, and privacy-first contact reveals.
        </p>
      </div>

      <section className="space-y-6">
        <h2 className="text-xl font-bold text-[#241A14]">Borrow &amp; Lend</h2>
        <ol className="divide-y divide-[#EAE0D2] border-y border-[#EAE0D2]">
          {[
            { icon: SearchIcon, title: "1. Browse or post an item", text: "Filter by campus area, category, or daily rate. Owners upload photos that are automatically cleaned of EXIF GPS data." },
            { icon: CalendarIcon, title: "2. Request dates", text: "Pick pickup and return dates. Pending requests do not block the calendar until the owner approves." },
            { icon: HandshakeIcon, title: "3. Confirm handover & return", text: "Once approved, contact details unlock safely. Both people confirm handover and return in the Dashboard so everyone shares a clear record." },
          ].map((step) => {
            const Icon = step.icon;
            return (
              <li key={step.title} className="flex gap-4 py-5">
                <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#FBECE6] text-[#A63D19]">
                  <Icon className="h-5 w-5" />
                </span>
                <div className="space-y-1">
                  <h3 className="text-base font-bold text-[#241A14]">{step.title}</h3>
                  <p className="text-sm leading-relaxed text-[#5C4E44]">{step.text}</p>
                </div>
              </li>
            );
          })}
        </ol>
        <p className="rounded-xl border border-[#F1DEB3] bg-[#FDF6E7] px-4 py-3 text-xs text-[#6B440A]">
          {CASH_DISCLAIMER}
        </p>
      </section>

      <section className="grid gap-8 sm:grid-cols-2">
        <div className="space-y-2">
          <h2 className="text-lg font-bold text-[#241A14]">Buy, Sell &amp; Wanted</h2>
          <p className="text-sm leading-relaxed text-[#5C4E44]">
            Interested buyers send a private enquiry with an optional offer. The seller decides whether to reply and share contact details. Wanted posts let neighbors respond when they have the item available.
          </p>
        </div>
        <div className="space-y-2">
          <h2 className="inline-flex items-center gap-2 text-lg font-bold text-[#241A14]">
            <CompassIcon className="h-5 w-5 text-[#9B2C2C]" />
            <span>Lost &amp; Found claims</span>
          </h2>
          <p className="text-sm leading-relaxed text-[#5C4E44]">
            Post only the general area and an optional verification question. Claimants submit private proof details that stay hidden from public view and email alerts until the finder approves.
          </p>
        </div>
      </section>

      <section className="space-y-4 border-t border-[#EAE0D2] pt-8">
        <h2 className="text-xl font-bold text-[#241A14]">Frequently asked questions</h2>
        <div className="divide-y divide-[#EAE0D2] border-y border-[#EAE0D2]">
          {FAQS.map((item) => (
            <details key={item.q} className="group py-4">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-sm font-semibold text-[#241A14]">
                <span>{item.q}</span>
                <ChevronDownIcon className="h-4 w-4 shrink-0 text-[#5C4E44] transition-transform duration-150 group-open:rotate-180" />
              </summary>
              <p className="mt-2.5 max-w-prose text-sm leading-relaxed text-[#5C4E44]">
                {item.a}
              </p>
            </details>
          ))}
        </div>
      </section>

      <div className="flex flex-wrap gap-3">
        <Link href="/marketplace" className="btn-primary">Explore Marketplace</Link>
        <Link href="/listings/new" className="btn-secondary">List an Item</Link>
      </div>
    </div>
  );
}
