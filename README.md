# ShareHub

Community-based marketplace focused on **dependable borrowing and lending**, plus Buy & Sell, Lost & Found (privacy-preserving claims), Wanted Board, local Community Discovery, and Admin/Moderation.

> **Status:** Planning blueprint complete. **No application code has been written yet.** Execution follows a strict backend-first phased plan (see [IMPLEMENTATION_PLAN.md](./IMPLEMENTATION_PLAN.md)).

## Confirmed Product Rules

- **No online payments in MVP:** No payment gateway, wallet, escrow, online refunds, or commission deductions. Agreed rental fees and deposits are settled directly in cash between users; ShareHub only records agreed amounts and dual-party confirmations (it does not collect or guarantee payment).
- **Email OTP only:** Required for account email verification (and password reset / email change). No SMS OTP.
- **Indian mobile validation:** Exactly 10 digits starting with `6–9` (`^[6-9]\d{9}$`). This is **format validation only**, not ownership verification (`phone_verified` stays `false` in MVP).
- **Transactional emails:** Required for verification OTPs and key account/booking/enquiry/claim/moderation events.
- **Low/zero cost first:** Prefer free tiers where safe; never compromise production data safety or violate commercial-use terms solely to stay at $0.
- **Privacy & defence-in-depth:** Private contact details and Lost & Found claim proof are hidden from public APIs and search engines. Never claim the system is breach-proof.

## Documentation Map (Minimal, Zero-Redundancy)

Only **6 Markdown files** exist — no PDFs/Word/HTML docs and no duplicated `TASKS.md`:

| File | Purpose | Why separate |
| --- | --- | --- |
| [README.md](./README.md) | Orientation, fixed product rules, docs index, execution rules | Entry point for humans and Antigravity |
| [ARCHITECTURE.md](./ARCHITECTURE.md) | Feasibility, all technical decisions & trade-offs, minimal repo layout, free-tier infra matrix, backup/DR, SEO design | Stable architectural source of truth |
| [DATABASE.md](./DATABASE.md) | Complete PostgreSQL 16 schema, constraints, indexes, transactions, retention, privacy boundaries | Schema source of truth until migrations exist |
| [API.md](./API.md) | Complete `/api/v1` contract, auth/authz, validation, idempotency, error envelope | Contract shared by backend tests and Phase 6 frontend |
| [SECURITY.md](./SECURITY.md) | Threat model, 12-step upload lifecycle, contact-access privacy model, failure/retry matrix | Focused security review & audit surface |
| [IMPLEMENTATION_PLAN.md](./IMPLEMENTATION_PLAN.md) | Revised 8-phase execution tracker (MVP/deferred/never, checklists, gates, rollback) | Single execution tracker (absorbs `TASKS.md` to prevent drift) |

## Execution Rules for Antigravity

1. **Backend-first:** Complete Phases 0–5 and pass all automated PostgreSQL-backed tests before creating any frontend pages or UI components (Phase 6).
2. **One phase at a time:** Do not start Phase *N+1* until every acceptance criterion and checklist item in Phase *N* passes.
3. **Minimum files:** Do not create one-file-per-function or speculative abstractions. Keep related domain logic co-located.
4. **No secret commits:** Keep `.env` untracked; maintain a single `.env.example` documenting every variable.
5. **Single source of truth:** Once Phase 0 migrations exist, Drizzle schema + SQL migrations govern the database; update `DATABASE.md` and `API.md` only when contracts change.

## Quickstart (Populated in Phase 0)

Commands will be finalized in Phase 0 once `package.json` and `docker-compose.yml` are initialized:

```bash
# Planned Phase 0 commands:
cp .env.example .env
# Option A (Docker): docker compose up -d db
# Option B (No Docker, $0): paste your Neon Free dev/test branch URLs into .env
npm install
npm run db:migrate
npm run dev
npm test                         # Vitest against real PostgreSQL
```
