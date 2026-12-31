import type { Metadata } from "next";
import { CASH_DISCLAIMER } from "@/lib/api";

export const metadata: Metadata = {
  title: "Terms & Conditions",
  description: "Rules for using CollegeBazar, cash-only direct settlement disclaimer, and moderation policies.",
  alternates: { canonical: "/terms" },
};

export default function TermsPage() {
  return (
    <article className="mx-auto max-w-3xl space-y-8 py-4">
      <div className="space-y-2">
        <h1 className="text-3xl font-extrabold tracking-tight text-[#241A14]">Terms &amp; Conditions</h1>
        <p className="text-xs text-[#5C4E44]">Effective date: December 31, 2026</p>
      </div>

      <p className="rounded-xl border border-[#F1DEB3] bg-[#FDF6E7] px-4 py-3 text-sm text-[#6B440A]">
        {CASH_DISCLAIMER}
      </p>

      <div className="space-y-6 text-sm leading-relaxed text-[#463A32]">
        <section className="space-y-2">
          <h2 className="text-lg font-bold text-[#241A14]">1. Peer-to-peer marketplace role</h2>
          <p>
            CollegeBazar is a listing, booking, and communication platform connecting community members. We are not a party to any borrow, sale, loan, or cash payment between users and do not inspect items or insure damage, loss, or non-return.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-lg font-bold text-[#241A14]">2. Accounts &amp; phone numbers</h2>
          <p>
            You must verify an email address via OTP to post listings or send requests. Indian mobile numbers entered on profiles are checked for format only and are not ownership-verified via SMS.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-lg font-bold text-[#241A14]">3. Prohibited listings &amp; conduct</h2>
          <p>
            Do not post illegal or hazardous items, counterfeit goods, stolen property, spam, fraudulent listings, harassment, or someone else’s private contact details. Do not misuse Lost &amp; Found claim flows to collect personal information.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-lg font-bold text-[#241A14]">4. Moderation &amp; disputes</h2>
          <p>
            Moderators may warn users, hide or remove listings, restrict posting, suspend accounts, or resolve booking disputes based on submitted reports and platform audit history. Suspended or banned accounts lose protected access immediately.
          </p>
        </section>
      </div>
    </article>
  );
}
