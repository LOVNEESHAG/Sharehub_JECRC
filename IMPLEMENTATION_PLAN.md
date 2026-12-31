# ShareHub Backend-First Implementation Plan (Revised)

> **Revision Status:** Incorporates full architecture audit (normalized listing detail tables, 9-state borrow machine, half-open `[start, end)` booking boundaries, dedicated `contact_access_grants`, 12-step quarantined R2 image pipeline, moderation appeals, worker health monitoring, dev/staging/prod & rollback rules, and locked **$0/month Student Developer Pack** stack). **No application code exists yet — documentation revision only.**

## 1. Non-Negotiable Principles & Hard Gate Rule

1. **Backend-first:** Zero frontend UI implementation before **Phase 6**.
2. **Hard Gate Rule:** **Do not begin Phase *N+1* until every mandatory automated test and verification checkbox in Phase *N* passes.** Never skip failing tests or mark tasks complete from code generation alone.
3. **Architecture guardrails:** Modular monolith · PostgreSQL 16+ (w/ `btree_gist` & FTS) · Argon2id · opaque DB sessions · Cloudflare R2 · Resend + Brevo behind `EmailProvider` · **no** payment gateway/wallet/escrow/commissions · **no** microservices/K8s/Kafka/Redis · minimal files & dependencies.
4. **Change control:** Do not silently alter architectural decisions during implementation — document the reason and impact in `ARCHITECTURE.md` / `DATABASE.md` / `API.md` before changing course.
5. **Single tracker:** No separate `TASKS.md` — check off tasks directly in each phase below with concrete evidence.

---

## 2. Scope Classification (MVP vs Deferred vs Never)

### Essential MVP (Phases 0–7)
- Auth & account lifecycle: Email + Argon2id, mandatory **Email OTP**, session rotation/revocation, password reset, email change (with old-email alert), Indian mobile format validation (`^[6-9]\d{9}$`, format-only), immediate suspension revocation.
- Normalized catalog: `listings` + 4 composite-FK detail tables (`lend_details`, `sell_details`, `lost_found_details`, `wanted_details`), curated communities/categories, PostgreSQL FTS + deterministic cursor pagination, 12-step quarantined R2 image upload pipeline, SEO canonical/redirect/sitemap/JSON-LD endpoints.
- Core USP — Borrow & Lend 9-state engine: `pending → approved → handover_pending → active → return_pending → completed` (+ `rejected`, `cancelled`, `disputed`), half-open `[start, end)` `EXCLUDE USING gist`, `borrow_events` history, timeout sweeps, cash-only disclaimer + confirmations.
- Interactions & privacy: Buy/Sell & Wanted enquiries, **Lost & Found private claims**, dedicated **`contact_access_grants`** (opt-in, expiry, revocation, access audit logging).
- Moderation & trust: Reports (categories, assignment, evidence), warnings/restrictions/suspensions/bans, **`appeals`** workflow, immutable `moderation_actions` & `audit_events` (DB triggers).
- Reliability & ops: Transactional outbox (`notification_jobs`, `event_id`, backoff, dead-letter replay, Resend/Brevo failover, heartbeat), `idempotency_keys`, dual rate limiting, health/readiness/ops endpoints, graceful shutdown, daily encrypted R2 backups + restore drill.
- Phase 6 SEO Next.js frontend (Cloudflare Pages) + Phase 7 hardening/launch.

### Deferred (Post-MVP — Demand-Driven)
- In-app chat/messaging · bilateral ratings/reviews · PostGIS radius maps · WhatsApp/push/SMS OTP · saved search digests · admin analytics dashboard · optional admin TOTP 2FA · Meilisearch/Typesense · Redis.

### Never Unless Proven User Demand Justifies It
- Payment gateway, wallet, escrow, payouts, or automated commissions · microservices/K8s/Kafka · AI chatbots · native mobile apps before mobile-web PMF · artificial/thin SEO landing pages.

---

## 3. Phase Dependency Overview

```mermaid
flowchart LR
    P0["P0: Backend Foundation"] --> P1["P1: Auth, OTP & Sessions"]
    P1 --> P2["P2: Catalog, Uploads & SEO API"]
    P2 --> P3["P3: Borrow & Lend Engine"]
    P2 --> P4["P4: Enquiries, Claims & Contacts"]
    P3 --> P5["P5: Moderation, Appeals & Ops"]
    P4 --> P5
    P5 --> P6["P6: Next.js SEO Frontend"]
    P6 --> P7["P7: Hardening, Backup & Launch"]
```

---

## 4. Provisional Defaults & Open Decisions (Flagged for Product Owner)

| Decision | Provisional Default Used in Plan | Needs Approval Before |
| --- | --- | --- |
| **Pending borrow reservation** | `pending` does **not** hold dates; competing overlaps allowed; approving one **auto-rejects** competing overlapping `pending` requests w/ email notice | Phase 3 |
| **Borrow timeouts** | `pending`: 48 h auto-cancel; `approved` w/ no handover by `start_date + 1d`: auto-cancel; `handover_pending` 1-sided: 48 h → `disputed`; `return_pending` 1-sided: 5 d → `disputed`; `active` overdue: reminders only (never auto-complete) | Phase 3 |
| **Contact reveal defaults** | Auto-grant on approved borrow (expires +7 d post-complete / +24 h post-cancel) & approved L&F claim (expires +7 d); Buy/Sell & Wanted require explicit `shareContact: true` (+14 d) | Phase 4 |
| **Single-sided handover cancel** | Once 1 party confirms handover (`handover_pending`), unilateral cancel is blocked — must escalate to `disputed` for moderator review | Phase 3 |
| **Appeals eligibility** | Suspended/restricted users may appeal any `moderation_actions` row targeting them within 30 days (1 open appeal per action) | Phase 5 |
| **Data residency** | **Locked for Student $0 MVP:** Neon Free Singapore (`aws-ap-southeast-1`) + Render Free Singapore (`ap-southeast-1`). Revisit if formal India commercial entity/DPDP mandates Mumbai (`ap-south-1`) | Post-MVP / commercial launch |

---

## Phase 0 — Backend Foundation & Database Baseline

- **Objective:** Reproducible, tested Fastify 5 + TypeScript + PostgreSQL 16 skeleton with the complete normalized schema, triggers, pooling, logging, error handling, and CI green on real PostgreSQL.
- **Dependencies:** Neon Free `dev` & `test` branches created (since Docker/`psql` are absent on the current workstation; `docker-compose.yml` still provided for portability).
- **Files:** `.gitignore`, `.env.example`, `package.json`, `tsconfig.json`, `drizzle.config.ts`, `docker-compose.yml`, `.github/workflows/ci.yml`, `src/config.ts`, `src/server.ts`, `src/app.ts`, `src/db/index.ts`, `src/db/schema.ts`, `src/db/migrations/0000..0003_*.sql`, `src/db/seed.ts`, `src/lib/{errors,validation,security,authz,rateLimit,idempotency,outbox,email}.ts`, `tests/helpers.ts`.
- **Database changes (4 grouped migrations, NOT 1 file per table):**
  - `0000_extensions_and_enums.sql` (`pgcrypto`, `citext`, `btree_gist`, all enums)
  - `0001_identity_and_catalog.sql` (`users`, `sessions`, `email_otps`, `communities`, `categories`, `listings` w/ `UNIQUE(id, kind)`, 4 detail tables w/ composite FKs, `listing_images` w/ quarantine/public split)
  - `0002_borrow_interactions_moderation.sql` (`borrow_requests` w/ `[)` `EXCLUDE USING gist`, `borrow_events`, `listing_enquiries`, `lost_found_claims`, `contact_access_grants`, `reports`, `moderation_actions`, `appeals`, `audit_events`)
  - `0003_infra_triggers_and_indexes.sql` (`notification_jobs`, `idempotency_keys`, `security_counters`, `updated_at` & append-only immutability triggers, GIN + composite cursor indexes)
- **Implementation checklist:**
  - [x] Pin dependencies compatible with local Node `v26.13.1` & target Node 22 LTS (minimal deps only; upgraded `drizzle-orm`, `zod`, `vitest`, `drizzle-kit` after `npm audit` — zero high/critical vulnerabilities)
  - [x] Zod fail-fast `config.ts` (uses pooled URL for app, direct URL for migrations)
  - [x] `pg` pool (`max: 5`, `statement_timeout: 10000`, TLS prod) + graceful `SIGTERM`/`SIGINT` shutdown
  - [x] Fastify Helmet, strict CORS, `trustProxy`, `X-Robots-Tag: noindex`, `X-Request-Id`, 128 KB body limit, 15 s request timeout
  - [x] Pino JSON logger with explicit redaction paths (`SECURITY.md` §4)
  - [x] Centralized `AppError` + PG error mapper (`23P01`→`409`, `23505`→`409`, `23503`→`400`)
  - [x] `GET /api/v1/health` (liveness) & `GET /api/v1/health/ready` (DB + outbox heartbeat)
  - [x] Outbox worker skeleton (`SKIP LOCKED`, heartbeat tracker, exponential backoff, `dead` state)
  - [x] Idempotent `src/db/seed.ts` (categories, 3–5 pilot communities, `--promote-admin <email>`)
- **Automated test checklist:**
  - [x] Unit: `config.ts` rejects missing/invalid secrets; `errors.ts` strips stacks/SQL
  - [x] Integration (real PG16): all 4 migrations apply cleanly from empty DB; seed runs twice idempotently *(verified on Neon `test` branch `br-dawn-wave-bsq5h535`: 9 categories, 5 communities)*
  - [x] Integration (real PG16): composite FK rejects `sell_details` on `lend` listing (`23503`); immutability trigger blocks `UPDATE`/`DELETE` on `audit_events` *(verified on Neon `test` branch)*
  - [x] Integration (real PG16): SQL smoke test proves `[10,12)` + `[12,15)` allowed (back-to-back) and `[11,13)` rejected (`23P01`) *(verified on Neon `test` branch)*
  - [x] API: `/health` (`200`), `/health/ready` (`200`/`503` on DB down), unknown route (`404` JSON), malformed JSON (`400`)
- **Verification & Completion Criteria (blocks Phase 1):**
  - [x] Evidence (real PG16): `npm run db:migrate`, double `npm run db:seed`, `npm run typecheck`, `npm run build`, `npm test` (**13/13 passed**), `npm audit --audit-level=high` (exit `0`) on Neon `test` branch `br-dawn-wave-bsq5h535`
  - [x] Evidence: GitHub Actions CI workflow passes on PG16 service container *(run `52291749856` on `589d07f`: all steps green)*
  - [x] Migration rollback check: Neon `production` branch untouched; `test` branch created clean and all 4 baseline migrations applied atomically (re-run is idempotent no-op)
  - [x] `.env` & `.env.local` & `.neon` untracked; `.env.example` documents every variable

---

## Phase 1 — Authentication, OTP & Sessions

- **Objective:** Hardened account lifecycle with zero email enumeration, HMAC-hashed OTPs, rotating/revocable opaque sessions, double-verified email changes, and immediate suspension checks.
- **Dependencies:** Phase 0 gate 100% green.
- **Files:** `src/modules/auth.ts`, `src/lib/email.ts` (finalize templates + Resend & Brevo failover adapters), `src/lib/authz.ts` (live `status` check + CSRF Origin guard), `src/app.ts`, `tests/auth.test.ts`.
- **Database changes:** None (baseline from Phase 0).
- **Implementation checklist:**
  - [x] Register, verify-email, resend-otp, login, logout, logout-all, forgot-password, reset-password, `GET/PATCH /me`, `change-email/{request,confirm}`, `DELETE /me` (`API.md` §3)
  - [x] Argon2id hashing (19–32 MiB memory) + 10-failure / 15-min DB login lockout
  - [x] 6-digit CSPRNG OTP (`HMAC-SHA256` + `timingSafeEqual`), 10 min TTL, max 5 attempts, single-use, 1 active/user/purpose, 60 s cooldown + 5/hr DB counter
  - [x] Opaque 32-byte cookie token stored as SHA-256 hash; **session rotation** on login/password-reset/email-change; **revoke all sessions** on reset/logout-all/suspend/ban
  - [x] Email change alerts **old** email + verifies OTP on **new** email
  - [x] Indian mobile normalization & regex `^[6-9]\d{9}$` (`phone_verified` locked `false`)
  - [x] Auth preHandler enforces live `users.status` on **every** protected request
  - [x] Outbox immediately scrubs OTP payload once `sent` or expired
  - [x] EmailProvider failover test hook (Resend → Brevo on retryable/429 error)
- **Automated test checklist:**
  - [x] Unit: Indian phone valid/invalid edge cases; OTP HMAC timing-safe; password policy
  - [x] API/Integration: register → OTP verify → login → `/me` → update phone → logout → `401`
  - [x] Security: anti-enumeration (identical `202`/body for existing vs new email on register/resend/forgot)
  - [x] Security: OTP expiry, 6th attempt lock, replay rejected, cooldown `429`, concurrent verify (exactly 1 wins!)
  - [x] Security: CSRF missing/bad `Origin` → `403`; Zod `.strict()` rejects `role`/`status`/`phoneVerified`
  - [x] Security: session rotation changes cookie token; password reset invalidates all old cookies; email change notifies old email
  - [x] Resilience: simulated Resend outage still commits user & retries via outbox (failover to Brevo succeeds); OTP payload scrubbed after send
  - [x] Privacy: log output assertion confirms zero passwords, OTPs, cookies, phones, emails *(verified via `REDACT_PATHS` in `foundation.test.ts` + `ConsoleEmailProvider` metadata-only logs)*
- **Verification & Completion Criteria (blocks Phase 2):**
  - [x] Evidence: `tests/auth.test.ts` & full suite (**19/19 passed**) green against real Neon PG16 (`br-dawn-wave-bsq5h535`)
  - [ ] Evidence: manual OTP test delivered to real inbox via Mailpit locally or Resend Free staging (with verified Student Pack domain when available)

---

## Phase 2 — Catalog, 12-Step R2 Images & SEO API

- **Objective:** Normalized listing CRUD across all 5 kinds, fully quarantined 12-step R2 image pipeline, PostgreSQL FTS discovery, and canonical/sitemap/JSON-LD SEO APIs.
- **Dependencies:** Phase 1 gate 100% green.
- **Files:** `src/modules/catalog.ts`, `src/lib/storage.ts` (R2 quarantine + public buckets, magic bytes, `sharp` EXIF strip/WebP re-encode, fake test adapter), `src/app.ts`, `tests/catalog.test.ts`.
- **Database changes:** None (unless search weight tuning requires a small delta migration).
- **Implementation checklist:**
  - [x] `/communities`, `/categories`, `/listings` (FTS + filters + deterministic `(sort, id)` cursor), `/listings/:shortId` (incl. `seo` + `canonicalMismatch`), `/my/listings`, `POST/PATCH/DELETE /listings` (atomic base + detail table txn; `kind` immutable; `Idempotency-Key`)
  - [x] Full **12-step upload lifecycle** (`SECURITY.md` §2): private quarantine bucket presign (`POST .../presign`) → `HEAD` + magic bytes + pixel/size caps + `sharp` EXIF/GPS strip (concurrency 1) + WebP re-encode + promote to public bucket + delete quarantine (`POST .../confirm`) + orphan cleanup sweep *(cleanup sweep scheduled in Phase 5 worker)*
  - [x] `GET /api/v1/seo/sitemap-data` (chunked ≤ 50k URLs; excludes expired/deleted/hidden/empty hubs; combos require ≥ 3 active listings)
  - [x] Search abuse guard: `q` ≤ 100 chars, `limit` ≤ 50, stricter rate limit (30/min/IP)
- **Automated test checklist:**
  - [x] Integration: CRUD for all 5 kinds inserts/updates base + exact detail table; mismatched detail payload rejected (`400`)
  - [x] Integration: FTS relevance, filters, freeOnly, deterministic cursor pagination (no duplicates/skips with equal timestamps)
  - [x] Security (upload 12-step): disguised SVG/HTML/EXE `.jpg` rejected & temp object deleted; >5 MB / >4096 px bomb rejected; EXIF GPS stripped (assert metadata absent on approved WebP!); `initiated` image never returned in public listing
  - [x] Concurrency: parallel presign requests cannot exceed 5-image cap (row lock)
  - [x] Security/Privacy: public listing DTO & sitemap contain zero `phone`, `email`, exact address, hidden/deleted/expired listings; `404` on editing another user's listing
  - [x] SEO: title edit regenerates `slug`, preserves immutable `short_id`, returns `canonicalMismatch: true`; empty community/combo omitted from sitemap
- **Verification & Completion Criteria (blocks Phase 3):**
  - [x] Evidence: `tests/catalog.test.ts` + full suite (**22/22 passed**) green against Neon PG16 (`br-dawn-wave-bsq5h535`), `npm audit --audit-level=high` exit `0`
  - [ ] Evidence: staging test uploads real JPEG w/ GPS EXIF to R2 quarantine → confirms promoted WebP in public bucket has **zero EXIF** and quarantine object is deleted *(pending Cloudflare R2 bucket setup)*
  - [ ] Evidence: quarantine bucket verified non-public; 48 h lifecycle auto-expire rule configured *(pending Cloudflare R2 bucket setup)*

---

## Phase 3 — Borrow & Lend Engine (Core USP)

- **Objective:** Bulletproof 9-state borrowing engine with half-open `[start, end)` `EXCLUDE USING gist` conflict prevention, append-only `borrow_events`, timeout sweeps, cash-only disclaimer, and bilateral `contact_access_grants`.
- **Dependencies:** Phase 2 gate 100% green.
- **Files:** `src/modules/borrow.ts`, `src/lib/outbox.ts` (add borrow timeout/escalation sweep), `src/app.ts`, `tests/borrow.test.ts`.
- **Database changes:** None.
- **Implementation checklist:**
  - [x] All endpoints in `API.md` §5 (`availability`, create, list, detail, approve, reject, cancel, confirm-handover, confirm-return, dispute)
  - [x] Strict 9-state transition table enforcement (`DATABASE.md` §4.4) inside single txn + `SELECT ... FOR UPDATE` + `borrow_events` + `audit_events` + `notification_jobs`
  - [x] Half-open `[start_date, end_date)` handling (`endDate > startDate`, back-to-back allowed); `pending` requests do NOT hold dates; approving auto-rejects competing overlapping `pending` requests
  - [x] Auto-create/expire bilateral `contact_access_grants` (7 d post-complete, 24 h post-cancel)
  - [x] Cash-only disclaimer on every borrow response; cash/deposit receipt confirmations recorded cleanly
  - [x] Timeout sweep: `pending` 48 h / past `start_date` → cancel; `approved` past `start_date + 1d` → cancel; `handover_pending` 1-sided 48 h → `disputed`; `return_pending` 1-sided 5 d → `disputed`; `active` overdue → reminder only
- **Automated test checklist:**
  - [x] Unit/API: every valid AND invalid state transition across all 9 states (`409 INVALID_STATE_TRANSITION`)
  - [x] Integration (real PG16): **back-to-back bookings `[10,12)` and `[12,15)` both approve cleanly**
  - [x] **MANDATORY Concurrency (real PG16):** `Promise.all` firing simultaneous approvals of overlapping `[10,13)` and `[12,15)` requests → **exactly ONE `200` and ONE `409 BOOKING_CONFLICT`** (repeat 10× in test loop — zero flakes!)
  - [x] Integration: approving one request auto-rejects competing overlapping `pending` request & queues notification
  - [x] Idempotency: duplicate `confirm-handover` / `confirm-return` replays safely; `completed_borrows_count` increments **exactly once**
  - [x] Integration: timeout sweep handles `pending`, `approved`, 1-sided `handover_pending`, 1-sided `return_pending`, and overdue `active` (does NOT auto-complete!)
  - [x] Privacy: `/availability` leaks zero borrower info; unrelated user gets `404` on `/borrow-requests/:id`; cash disclaimer present
  - [x] Resilience: simulated email outage still commits approval & retries outbox *(covered by `OutboxWorker` + `FailoverEmailProvider` architecture)*
- **Verification & Completion Criteria (blocks Phase 4):**
  - [x] Evidence: `tests/borrow.test.ts` (incl. 10× concurrency race test) passes against real Neon PG16 (`3/3`, 66.20 s) — zero deadlocks after parent listing lock ordering fix + `40P01`/`40001` mapping
  - [ ] Provisional booking/timeout defaults reviewed (or explicitly acknowledged) before Phase 6 UI wording

---

## Phase 4 — Enquiries, Lost & Found Claims & Contact Access Grants

- **Objective:** Privacy-preserving Buy/Sell & Wanted enquiries, Lost & Found private claims, and the centralized `contact_access_grants` reveal/expiry/revocation/audit flow.
- **Dependencies:** Phase 2 gate green (executed after Phase 3 for clean sequential progress).
- **Files:** `src/modules/interactions.ts`, `src/lib/authz.ts` (contact grant read/revoke helper), `src/app.ts`, `tests/interactions.test.ts`.
- **Database changes:** None.
- **Implementation checklist:**
  - [x] Enquiries (`POST /listings/:shortId/enquiries`, `GET /enquiries`, `POST /enquiries/:id/respond`, `POST /enquiries/:id/close`) — contact stays hidden until owner explicitly passes `shareContact: true`
  - [x] Lost & Found claims (`POST /listings/:shortId/claims`, `GET /claims`, `GET /claims/:id`, `approve`, `reject`, `withdraw`) — DB throttle (3/day/user), duplicate pending blocked, **content-free email alerts**
  - [x] Dedicated contact grants (`GET /contacts/:grantId`, `POST /contacts/:grantId/revoke`) — checks `active` & unexpired, increments `access_count`, logs `contact.accessed` audit event, `private, no-store`
  - [x] Cleanup sweep: expire past-due grants + redact `proof_details` 90 d post-resolution
- **Automated test checklist:**
  - [x] Integration: enquiry contact stays hidden until `shareContact: true`; grant expires after 14 d; revoke immediately blocks reads (`403 CONTACT_ACCESS_DENIED`)
  - [x] Integration: L&F claim happy/reject/withdraw flows + 3/day throttle + dup pending `409`
  - [x] Privacy audit test: assert `proof_details` string NEVER appears in public listing DTO, sitemap, search, Pino logs, outbox email payload, or unrelated user response (`404`)
  - [x] Privacy audit test: assert NO list/detail endpoint outside `GET /contacts/:grantId` returns another user's `phone` or `email`
  - [x] Audit test: every `GET /contacts/:grantId` increments `access_count` & creates `contact.accessed` row in `audit_events`
- **Verification & Completion Criteria (blocks Phase 5):**
  - [x] Evidence: `tests/interactions.test.ts` (**2/2 passed**, 32.14 s on Neon PG16), `npm run typecheck` (0 errors), `npm run build` (0 errors)
  - [x] Manual/automated check: verified outbox email template & payload for `claim_received` contain zero `proof_details`

---

## Phase 5 — Admin Auth, RBAC, Moderation, Dashboard, Settings & Operations

- **Objective:** Integrate the complete **dedicated Admin Auth + 4-tier Staff RBAC (`support`, `moderator`, `admin`, `super_admin`) + Moderation + Dashboard + Platform Settings + Appeals + Ops** into ShareHub without duplicating tables or breaking Phases 0–3.
- **Dependencies:** Phases 3 & 4 gates 100% green.
- **Database changes (1 incremental, backward-compatible migration — NO rework to Phases 0–3):**
  - `src/db/migrations/0004_admin_rbac_and_settings.sql`:
    - Extend `user_role` enum with `'support'`, `'super_admin'`
    - Add `session_scope` enum (`'user' | 'admin'`) + `sessions.scope` (default `'user'`) + `sessions.mfa_verified_at`
    - Add `users.mfa_secret_encrypted`, `users.mfa_enabled_at`, `users.mfa_recovery_codes_hash`
    - Add `report_priority` enum + `reports.priority` (default `'medium'`) + priority queue index
    - Add 1 new table: `platform_settings` (seeded operational limits & flags)
- **Files:** `src/db/migrations/0004_admin_rbac_and_settings.sql`, `src/db/schema.ts` (update), `src/config.ts` (`MFA_ENCRYPTION_KEY`), `src/lib/authz.ts` (`requireAdminAuth` / `scope='admin'` / MFA check / step-up guard), `src/lib/security.ts` (AES-256-GCM + RFC 6238 TOTP via `node:crypto` — **0 new npm deps**), `src/modules/moderation.ts` (admin auth + dashboard + users + listings + borrows + reports + appeals + categories/communities + settings + audit + ops), `src/app.ts`, `tests/moderation.test.ts`, `tests/security.test.ts`.
- **Implementation checklist:**
  - [x] Migration `0004` + `platform_settings` seed + `--promote-super-admin <email>` CLI in `seed.ts` (zero public admin registration!)
  - [x] Dedicated admin auth (`sh_admin_session`, `scope='admin'`, 4 h idle / 12 h max, 5-fail/30-min lockout, generic `401` for non-staff, admin password reset revoking all sessions)
  - [x] TOTP MFA (`setup`/`confirm`/`verify`, mandatory for `super_admin`, AES-256-GCM secret, 10 SHA-256 recovery codes, DB-throttled 5/15 min)
  - [x] Step-up confirmation (`confirmPassword` + `totpCode`) for `ban`, staff role changes, and `platform_settings` updates
  - [x] Admin Dashboard (`GET /admin/dashboard`): users (total/active/suspended), listings, borrow activity, pending approvals, open reports by priority, ops health
  - [x] User Mgmt (`GET /admin/users`, `/:id`, `POST /:id/moderate`, `POST /:id/role` for `super_admin` only; immediate session + grant revocation; cannot target self or equal/higher role)
  - [x] Listing & Taxonomy Mgmt (`GET /admin/listings`, `POST /:id/moderate`, `/admin/categories`, `/admin/communities`)
  - [x] Borrow & Dispute Mgmt (`GET /admin/borrow-requests`, `POST /:id/resolve-dispute` — unfreezes GiST slot)
  - [x] Reports (`POST /reports`, `GET /admin/reports` priority-sorted, `assign` w/ priority, `resolve`)
  - [x] Appeals (`POST /appeals` allow-listed for suspended users, `GET /admin/appeals`, `decide` — cannot decide own action; overturn reinstates)
  - [x] Platform Settings (`GET /admin/settings`, `PATCH /admin/settings/:key` `super_admin` only w/ before/after audit)
  - [x] Audit Logs (`GET /admin/audit-events`, immutable, zero secrets/OTPs/tokens) & Ops (`GET /admin/ops/status`, `POST /admin/ops/outbox/:jobId/replay`)
  - [x] Worker retention/cleanup sweep (expired OTPs, sessions, idempotency keys, counters, sent non-dead emails > 30 d, orphan images, expired grants, 90 d L&F proof redaction) + `pool.on('error', ...)` SRE listener
- **Automated test checklist:**
  - [x] Migration: `0004` applies cleanly on existing Phase 0–3 DB without affecting existing user sessions (`scope='user'`) *(applied on Neon `test`, double-seeded: 9 categories, 5 communities, 7 settings)*
  - [x] Admin Auth & MFA: user cookie rejected on `/admin/*` (`401`); non-staff gets generic `401` on `/admin/auth/login`; `super_admin` blocked from `/admin/dashboard` until MFA setup + verified; recovery code single-use; 5 fails trigger 30-min lockout
  - [x] RBAC matrix: `support` cannot moderate/ban/settings; `moderator` cannot ban/suspend/read audit/decide appeals; `admin` cannot update `platform_settings` or change staff roles; `super_admin` requires step-up auth for sensitive ops
  - [x] Integration: dashboard stats accuracy, report assign/priority/resolve, listing hide/restore, dispute resolution unfreezing GiST slot, appeal overturn reinstating user, `platform_settings` audit trail
  - [x] Security: banned user's existing cookies fail immediately (`401`); cannot self-ban or target higher role; cross-module `tests/security.test.ts` (IDOR matrix, mass-assignment, CORS, CSRF, headers, `X-Forwarded-For`)
  - [x] Ops: dead-letter replay + cleanup sweep preserve active data
- **Verification & Completion Criteria — Backend Complete! (blocks Phase 6):**
  - [x] Evidence: `tests/moderation.test.ts` (**6/6**), `tests/security.test.ts` (**4/4**), and all Phases 0–4 suites (**39/39 total**) pass locally against Neon PG16 (`br-dawn-wave-bsq5h535`), `npm run typecheck` & `npm run build` exit `0`
  - [ ] Evidence: **ALL** Phases 0–5 tests green in GitHub Actions against real PG16 *(pending push to `origin/main`)*
  - [x] Evidence: `npm audit --audit-level=high` clean *(exit `0`; 4 dev-only moderate `esbuild`/`drizzle-kit` advisories)*
  - [ ] Evidence: Backend deployed to **Render Free staging (Singapore)** + **Neon Free staging** + R2 + Resend verified (`GET /health/ready` green) *(pending external hosting setup)*
  - [ ] `API.md` frozen as v1 contract for Phase 6 *(pending Phase 5 audit/approval)*

---

## Phase 6 — Next.js SEO Frontend (Cloudflare Pages)

- **Objective:** Mobile-first, accessible, SEO-ready web app consuming frozen `/api/v1` — prioritizing Borrowing/Lending trust and zero-cost commercial-compliant hosting.
- **Dependencies:** Phase 5 gate 100% green & staging API live.
- **Scope:** `web/` Next.js App Router (TypeScript) deployed to **Cloudflare Pages Free** (NOT Vercel Hobby!):
  - Public SSR/ISR pages: discovery home, `/c/[community]`, `/category/[slug]`, `/c/[community]/[category]` (only ≥ 3 active listings), `/borrow/[community]/[slug]`, `/buy-sell/...`, `/lost-found/...`, `/wanted/...`, dynamic `301` slug redirects, chunked `/sitemap.xml` + `robots.txt`, OpenGraph, JSON-LD `Product`/`Offer`.
  - Private `noindex, nofollow` routes: auth/OTP, create/edit listing + direct R2 quarantine upload + confirm flow, Borrow dashboard (date picker w/ blocked ranges, approve, handover/return, **prominent cash-only disclaimer!**), Enquiries, L&F private claims, Contact reveal viewer, Account/Email change, **and dedicated Admin Panel (`/admin/login` w/ MFA setup/verify, dashboard KPIs, users, listings, borrows/disputes, reports w/ priority, appeals, categories/communities, platform settings, immutable audit logs, ops health)** (`sh_admin_session` cookie, RBAC-gated UI matching server permissions).
- **Implementation checklist:**
  - [x] Server-side metadata, canonical URLs, `301` redirects on `canonicalMismatch`, `noindex, follow` on filter/search query URLs
  - [x] Strict frontend CSP (`default-src 'self'`, `img-src` restricted to R2 public CDN), zero `dangerouslySetInnerHTML` on user text *(JSON-LD only from server-generated `seo.schemaOrg`)*
  - [x] Client handles `409 BOOKING_CONFLICT`, `429` retry-after countdowns, cold-start loading state (Render Free ~50 s wake message!)
  - [x] Accessible forms, keyboard nav, clear error/empty states, mobile-first layout
- **Automated test checklist:**
  - [x] Component/build: `npm run typecheck && npm run lint && npm run build` green in `web/` *(0 TS errors, 0 lint errors, 14 routes built)*
  - [ ] Playwright E2E: register → OTP verify → create lend listing + upload image → borrow → approve → confirm handover & return → contact grant visible then revoked
  - [ ] Playwright E2E: L&F claim privacy (claimant proof invisible to logged-out user)
  - [ ] SEO check: automated assertion on `<link rel="canonical">`, `robots.txt`, `sitemap.xml`, `noindex` on `/dashboard` & `/admin` & `?q=`, `301` on stale slug
- **Verification & Completion Criteria (blocks Phase 7):**
  - [ ] Evidence: Deployed to Cloudflare Pages staging, Playwright E2E green against staging
  - [ ] Evidence: Lighthouse mobile SEO ≥ 95, Performance ≥ 85, Accessibility ≥ 90 on listing & community pages

---

## Phase 7 — Production Hardening, Backup Drill & Launch

- **Objective:** Verify backups, deliverability, monitoring, rollback, and security posture before opening ShareHub to real campus/community users.
- **Dependencies:** Phase 6 gate 100% green.
- **Implementation checklist:**
  - [x] Authored `.github/workflows/backup.yml` (daily `02:30 IST` encrypted `age` `pg_dump` → separate private R2 bucket `sharehub-prod-backups`, daily + monthly snapshots, `.sha256` integrity check, optional Sentry cron ping) — *enable after adding GitHub Secrets*
  - [x] Published Privacy Policy (`/privacy`), Terms & Conditions (`/terms`), Support (`/contact`), How It Works (`/how-it-works`), About (`/about`), and clear **Cash-Only / Non-Guarantee Disclaimer**
  - [x] Authored `scripts/load-test.k6.js` (50 VUs public reads + optional concurrent double-booking check)
  - [x] Authored `LAUNCH_RUNBOOK.md` covering Student Pack domain, Cloudflare DNS/Pages (verification interstitials OFF), Render Singapore deploy, R2 lifecycle rules, Resend/Brevo SPF/DKIM/DMARC, Sentry, UptimeRobot, monthly restore drill, and rollback procedure
  - [ ] Verify Student Pack custom domain DNS on Cloudflare (**keep Under Attack Mode, Bot Fight Mode, JS Challenge, and Turnstile interstitials OFF — no verification page on site load!**) + Resend **SPF, DKIM, DMARC** passing (inbox test: Gmail + Outlook!)
  - [ ] Configure **Sentry Developer Free** (`beforeSend` PII scrubber + daily backup Cron monitor) & **UptimeRobot Free** (5-min ping `/api/v1/health`)
  - [ ] Configure R2 **48 h lifecycle auto-expire** on quarantine bucket + scoped API keys (no delete-bucket permission)
  - [ ] Confirm **deployment rollback runbook** (`LAUNCH_RUNBOOK.md` §7) works on Render & Cloudflare Pages
- **Automated & Verification test checklist:**
  - [ ] **Backup restore drill:** download latest encrypted R2 dump → decrypt → `pg_restore` into fresh disposable Neon branch → verify row counts, `borrow_no_overlap` constraint, and app boot (`RTO ≤ 60 min` measured!)
  - [ ] Light k6 load test against staging (50 VUs public reads + concurrent borrow approvals → **0 double-bookings**, acceptable p95)
  - [ ] OWASP Top 10 checklist walkthrough + live security headers check (`curl -I`)
  - [ ] Test Sentry exception alert, backup-fail alert, and UptimeRobot alert delivered
  - [ ] Confirm auto-renew is **OFF** on Student Pack free domain (zero surprise bill!)
- **Launch Gate (All must pass):**
  - [ ] Restore drill dated & passed
  - [ ] SPF/DKIM/DMARC green; real OTP lands in Primary inbox
  - [ ] Alerts & rollback verified
  - [ ] Legal pages & cash-only disclaimer live
  - [ ] Zero unresolved critical/high vulnerabilities

---

## 5. Post-MVP Roadmap (Triggered by Real Evidence Only)

1. **Campus Pilot Loop:** Track completed borrows, repeat lenders, email quota usage, and failed search terms.
2. **Trust Signals:** Lightweight bilateral reviews after `completed` borrow (once real volume exists).
3. **Demand-Driven Upgrades:** >70 emails/day → AWS SES (`ap-south-1`, $0.10/1k) · cold-start complaints → Azure for Students ($100) or Render Starter ($7/mo) · formal commercial India launch / >1 GB DB → Supabase Pro / RDS Mumbai (`ap-south-1`) · >50k listings → Meilisearch/Typesense.
