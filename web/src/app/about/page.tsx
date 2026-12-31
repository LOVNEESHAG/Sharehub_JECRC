import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRightIcon, ShieldCheckIcon, WalletIcon } from "@/components/Icons";

export const metadata: Metadata = {
  title: "About CollegeBazar",
  description:
    "CollegeBazar helps campus and neighborhood communities borrow, lend, buy, sell, and recover lost items without middlemen or platform fees.",
  alternates: { canonical: "/about" },
};

export default function AboutPage() {
  return (
    <div className="mx-auto max-w-4xl space-y-12 py-4">
      <section className="grid items-center gap-8 md:grid-cols-[1.15fr_0.85fr]">
        <div className="space-y-4">
          <h1 className="text-3xl font-extrabold tracking-tight text-[#241A14] sm:text-4xl">
            Borrow More, Own Less.
          </h1>
          <p className="text-base leading-relaxed text-[#5C4E44]">
            CollegeBazar is a community marketplace built for students and nearby residents in India. Most cameras, drills, calculators, and sports gear sit unused for weeks at a time. Sharing them locally saves money, cuts waste, and keeps useful items moving inside trusted circles.
          </p>
        </div>
        <div className="aspect-[4/3] w-full overflow-hidden rounded-2xl bg-[#F5EFE6]">
          <img
            src="/images/community-trust.jpg"
            alt="Students chatting and sharing laptops around a wooden table"
            width={1000}
            height={750}
            className="h-full w-full object-cover"
          />
        </div>
      </section>

      <section className="grid gap-8 border-y border-[#EAE0D2] py-8 sm:grid-cols-2">
        <div className="space-y-2">
          <WalletIcon className="h-5 w-5 text-[#A63D19]" />
          <h2 className="text-lg font-bold text-[#241A14]">Direct cash, zero fees</h2>
          <p className="text-sm leading-relaxed text-[#5C4E44]">
            We intentionally do not run payment gateways, wallets, escrow accounts, or commission deductions. CollegeBazar records agreed amounts and handover confirmations for mutual clarity while neighbors settle directly in cash.
          </p>
        </div>
        <div className="space-y-2">
          <ShieldCheckIcon className="h-5 w-5 text-[#A63D19]" />
          <h2 className="text-lg font-bold text-[#241A14]">Privacy by design</h2>
          <p className="text-sm leading-relaxed text-[#5C4E44]">
            Personal phone numbers and email addresses are never exposed on public listings. Lost &amp; Found claim proofs remain visible only to the claimant, notice owner, and moderators, and uploaded photos automatically strip EXIF location metadata.
          </p>
        </div>
      </section>

      <section className="flex flex-wrap items-center gap-3">
        <Link href="/marketplace" className="btn-primary">
          <span>Explore Marketplace</span>
          <ArrowRightIcon className="h-4 w-4" />
        </Link>
        <Link href="/how-it-works" className="btn-secondary">
          How It Works
        </Link>
      </section>
    </div>
  );
}
