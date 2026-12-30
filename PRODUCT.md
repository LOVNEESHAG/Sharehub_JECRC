# ShareHub — Product Context

## What ShareHub Is
ShareHub is a community-first borrowing and lending marketplace built for campuses and local neighborhoods in India. Its core USP is making **borrowing and lending** effortless, dependable, and conflict-free.

## Core Capabilities
1. **Borrow & Lend (USP):** Half-open date booking (`[start, end)`), owner approve/reject, bilateral handover & return confirmations, and dispute escalation.
2. **Buy & Sell:** Pre-owned local listings with private enquiries (contact stays hidden until owner explicitly opts in).
3. **Lost & Found:** Privacy-preserving lost/found reports with private claim proofs visible only to claimant, owner, and moderators.
4. **Wanted Board:** Community members post items they need so neighbors can respond.
5. **Community Discovery:** Location-scoped hubs (`/c/[community]`), category hubs (`/category/[slug]`), and SEO-friendly listing pages.
6. **Dedicated Admin Console:** Isolated staff auth (`sh_admin_session`), TOTP MFA, 4-tier RBAC (`support`, `moderator`, `admin`, `super_admin`), moderation, appeals, taxonomy, settings, audit logs, and ops health.

## Fixed Constraints
- **Cash-only MVP:** No online payment gateway, wallet, escrow, or commission deductions. Direct settlement between users; ShareHub only records agreed amounts and confirmations.
- **Email OTP only:** No SMS OTP. Indian mobile numbers are validated as 10 digits starting with 6–9 (format-only).
- **Zero-cost stack:** Neon Free PG16 + Render Free API (Singapore) + Cloudflare R2 + Cloudflare Pages Free (no Cloudflare verification page on load).
- **Audience & Tone:** Friendly, trustworthy, practical college/neighborhood tone. Clear, concise microcopy — zero hype or dark patterns.
