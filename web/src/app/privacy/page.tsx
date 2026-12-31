import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Privacy Policy",
  description: "How CollegeBazar protects account credentials, contact details, photos, and Lost & Found claim proofs.",
  alternates: { canonical: "/privacy" },
};

export default function PrivacyPage() {
  return (
    <article className="mx-auto max-w-3xl space-y-8 py-4">
      <div className="space-y-2">
        <h1 className="text-3xl font-extrabold tracking-tight text-[#241A14]">Privacy Policy</h1>
        <p className="text-xs text-[#5C4E44]">Effective date: December 31, 2026</p>
      </div>

      <div className="space-y-6 text-sm leading-relaxed text-[#463A32]">
        <section className="space-y-2">
          <h2 className="text-lg font-bold text-[#241A14]">1. Information we collect</h2>
          <p>
            When you create a CollegeBazar account, we collect your email address, display name, password (stored as an Argon2id hash), optional Indian mobile number (format-validated only, unverified), and default community preference. Listings include the description, general landmark, and images you choose to upload.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-lg font-bold text-[#241A14]">2. Contact privacy &amp; Lost &amp; Found proofs</h2>
          <p>
            Your email address and mobile number are never displayed publicly on listings or search endpoints. Contact details are revealed solely through time-limited, revocable contact access grants after an approved borrow, opt-in enquiry reply, or approved Lost &amp; Found claim. Every contact view is recorded in an audit log.
          </p>
          <p>
            Lost &amp; Found claim proof details are stored privately and excluded from public pages and email notification bodies.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-lg font-bold text-[#241A14]">3. Uploaded photos</h2>
          <p>
            Uploaded images enter a private quarantine store first, are validated for file signature and dimensions, re-encoded to safe formats, and stripped of EXIF metadata (including GPS coordinates) before becoming visible.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-lg font-bold text-[#241A14]">4. Sessions, cookies &amp; location</h2>
          <p>
            Authentication relies on opaque database-backed session cookies (<code className="rounded bg-[#F5EFE6] px-1">HttpOnly</code>, <code className="rounded bg-[#F5EFE6] px-1">SameSite=Lax</code>). Location picker preferences are stored in <code className="rounded bg-[#F5EFE6] px-1">cb_community</code> and <code className="rounded bg-[#F5EFE6] px-1">cb_location_label</code> cookies. Area search queries are proxied server-side to OpenStreetMap Nominatim without sending your account credentials.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-lg font-bold text-[#241A14]">5. Account deletion</h2>
          <p>
            You may delete your account from <strong className="font-semibold text-[#241A14]">Dashboard → Profile</strong> once no active or disputed borrows remain. Deletion anonymizes personal fields, revokes active sessions, and hides your active listings.
          </p>
        </section>
      </div>
    </article>
  );
}
