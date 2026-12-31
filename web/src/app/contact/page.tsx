import type { Metadata } from "next";
import Link from "next/link";
import { AlertCircleIcon, ShieldCheckIcon } from "@/components/Icons";

export const metadata: Metadata = {
  title: "Contact & Support",
  description: "Safety tips, dispute escalation, and moderation support for CollegeBazar.",
  alternates: { canonical: "/contact" },
};

export default function ContactPage() {
  return (
    <div className="mx-auto max-w-3xl space-y-10 py-4">
      <div className="space-y-2">
        <h1 className="text-3xl font-extrabold tracking-tight text-[#241A14] sm:text-4xl">
          Contact &amp; Support
        </h1>
        <p className="text-base leading-relaxed text-[#5C4E44]">
          Get help with listings, booking disputes, or account safety using the built-in moderation tools.
        </p>
      </div>

      <div className="divide-y divide-[#EAE0D2] border-y border-[#EAE0D2]">
        <section className="space-y-2 py-6">
          <h2 className="inline-flex items-center gap-2 text-lg font-bold text-[#241A14]">
            <AlertCircleIcon className="h-5 w-5 text-[#A63D19]" />
            <span>Report a listing or user</span>
          </h2>
          <p className="text-sm leading-relaxed text-[#5C4E44]">
            Every listing detail page includes a <strong className="font-semibold text-[#241A14]">Report listing</strong> control that routes spam, scams, prohibited items, or privacy leaks directly to moderators with an audit trail.
          </p>
        </section>

        <section className="space-y-2 py-6">
          <h2 className="inline-flex items-center gap-2 text-lg font-bold text-[#241A14]">
            <ShieldCheckIcon className="h-5 w-5 text-[#A63D19]" />
            <span>Resolve a borrow dispute</span>
          </h2>
          <p className="text-sm leading-relaxed text-[#5C4E44]">
            If a handover, return, or cash deposit issue arises, open your{" "}
            <Link href="/dashboard" className="font-semibold text-[#A63D19] hover:underline">
              Dashboard
            </Link>{" "}
            and click <strong className="font-semibold text-[#241A14]">Dispute</strong> on that booking. The slot freezes immediately until a moderator reviews the history.
          </p>
        </section>

        <section className="space-y-2 py-6">
          <h2 className="text-lg font-bold text-[#241A14]">Safe meetup reminders</h2>
          <ul className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-[#5C4E44]">
            <li>Meet in well-lit public campus or neighborhood spots such as a library entrance or main gate.</li>
            <li>Inspect condition and count accessories before confirming handover in your Dashboard.</li>
            <li>Keep cash deposits mutually documented in the booking record.</li>
            <li>Never share OTP codes or full home addresses inside public listing descriptions.</li>
          </ul>
        </section>
      </div>

      <div className="flex flex-wrap gap-3">
        <Link href="/how-it-works" className="btn-secondary">Read How It Works</Link>
        <Link href="/privacy" className="btn-ghost">Privacy Policy</Link>
      </div>
    </div>
  );
}
