# ShareHub Architecture & Technical Decisions

> **Revision Note:** Updated to integrate the architecture audit (normalized listing detail tables, 9-state borrow machine, half-open `[start, end)` booking boundaries, dedicated `contact_access_grants` model, 12-step quarantined R2 image upload pipeline, moderation appeals, worker health monitoring, and explicit dev/staging/prod + rollback rules). **No application code exists yet.**

## 1. Technical Feasibility Assessment

ShareHub is **highly feasible** for a solo developer (college student, $0/month Student Pack stack) because:

- **No payment rails / KYC / PCI-DSS scope:** Cash-only direct settlement removes payment gateway webhooks, escrow licensing, ledger reconciliation, and automated commission compliance.
- **No real-time chat or SMS:** Transactional email + structured enquiries/claims + opt-in contact grants eliminate WebSocket infrastructure and India SMS DLT registration.
- **Bounded concurrency:** Community marketplaces have modest write QPS. A single PostgreSQL 16+ database cleanly handles normalized listings, full-text search, booking exclusion constraints, opaque sessions, transactional outbox emails, contact grants, and audit events.
- **Primary engineering risks & mitigations:**
  1. *Booking race conditions / double-lending* → PostgreSQL `btree_gist` + `EXCLUDE USING gist` over half-open `daterange(start_date, end_date, '[)')` + row locks.
  2. *Privacy leaks (Lost & Found claims, personal contact details)* → Dedicated private tables (`lost_found_claims`, `contact_access_grants`), strict DTO allow-lists, content-free emails, `noindex` headers, and automated authz/privacy tests.
  3. *Malicious or unverified image uploads* → Quarantine/approved R2 prefix split + 12-step verification (magic bytes, size/dimension caps, EXIF/GPS strip, re-encode).
  4. *Free-tier sleep / email outage / data loss* → Transactional outbox + retry/dead-letter + Resend/Brevo failover + daily encrypted `pg_dump` to a separate private R2 bucket + tested restore drills.
  5. *Data residency & student budget* → Zero-cost Singapore stack during dev/campus pilot; pure standard PostgreSQL 16 enables `pg_dump`/`pg_restore` move to Mumbai (`ap-south-1`) whenever required.

### Documented Assumptions & Provisional Defaults

| Item | Status | Current Assumption / Default |
| --- | --- | --- |
| Primary market | Confirmed | India (INR integer paise, 10-digit Indian mobile format validation only, English UI) |
| User roles | Confirmed | Single account can lend, borrow, buy, sell, post wanted, report/claim lost & found. Elevated roles (`moderator`, `admin`) granted only via CLI/SQL |
| Payments | Confirmed | Cash-only directly between users; ShareHub records agreed amounts & confirmations only |
| Hosting budget | Confirmed | Strictly **$0/month** via free tiers + GitHub Student Developer Pack domain |
| Pending booking policy | Provisional (flag for owner review) | `pending` requests do **not** reserve dates; competing overlaps are allowed until approval (see `DATABASE.md` §4.4) |
| Booking timeouts | Provisional (flag for owner review) | `pending`: 48 h; `handover_pending`: 48 h → dispute; `return_pending`: 5 d → dispute; contact grace: 7 d |
| Contact reveal rule | Provisional (flag for owner review) | Auto-grant on borrow approval / L&F claim approval; explicit owner opt-in on Buy-Sell / Wanted |
| Free-tier limits | Verified 2025/2026 | Re-verify provider terms and quotas before public launch |

---

## 2. Architectural Decisions

### Style: Modular Monolith (Single Fastify API + Single PostgreSQL 16 DB)

- **Why:** Shared ACID transactions across domain tables, `borrow_events`, `audit_events`, and `notification_jobs`; minimal operational overhead; zero distributed-systems failure modes.
- **Explicitly excluded:** Microservices, Kubernetes, Kafka/event buses, Redis (unless measured load or multi-instance rate limiting justifies it), GraphQL, SMS OTP, payment gateways.
- **Split/upgrade trigger:** Extract background worker or image processing only when CPU/RAM contention demonstrably pushes API p95 latency > 500 ms or team exceeds ~6 engineers.

### Technology Decision Matrix

| Area | Choice | Why for ShareHub | Alternatives Rejected | Free Option | Limitations | Replace / Upgrade Trigger |
| --- | --- | --- | --- | --- | --- | --- |
| **Language / Runtime** | **TypeScript (Node.js 22 LTS target; verify compat on local Node `v26.13.1`)** | Single language across API + Phase 6 web; shared Zod contracts | Python/FastAPI (dual language), Go (more CRUD boilerplate) | Yes (OSS) | Single-threaded CPU (guard `sharp` concurrency = 1) | N/A |
| **Backend Framework** | **Fastify 5** | Low RAM (fits 512 MB), fast cold start, native Pino logs, clean plugin encapsulation | Express (weaker error hygiene), NestJS (heavy DI/file bloat) | Yes (OSS) | Smaller tutorial pool than Express | N/A |
| **Frontend (Phase 6)** | **Next.js (App Router, TS)** on **Cloudflare Pages** | SSR/ISR required for SEO listing/community/category pages, canonical URLs, JSON-LD, XML sitemaps | Vite SPA (weak SEO), Vercel Hobby (**forbids commercial use!**) | Yes (commercial use allowed) | OpenNext adapter care on Cloudflare Workers | Workers Paid ($5/mo) if SSR quota exceeded |
| **Database** | **PostgreSQL 16+** (`pgcrypto`, `citext`, `btree_gist`) | Normalized constraints, composite FKs, **`EXCLUDE USING gist`**, built-in FTS (`tsvector` + GIN), transactional outbox | MySQL (no exclusion constraints), MongoDB (weak relational invariants) | Yes (Neon Free: 1 GB, branching) | No typo-tolerant fuzzy search | Meilisearch/Typesense only if >50k listings & relevance complaints |
| **ORM / Migrations** | **Drizzle ORM + `drizzle-kit`** | Thin SQL-transparent layer, tiny footprint, raw SQL support for GiST & triggers, logically grouped migrations | Prisma (heavy binary engine), TypeORM (maintenance debt) | Yes (OSS) | Manual SQL for GiST/triggers/composite FKs | N/A |
| **Auth & Sessions** | **Email + Argon2id + Opaque DB Sessions** (`HttpOnly`, `Secure`, `SameSite=Lax`) | Instant server-side revocation, SHA-256 hashed tokens in DB, rotation on sensitive events | JWT + refresh (hard instant revocation, refresh races), Clerk/Auth0 (lock-in) | Yes | 1 indexed DB lookup/req (~1–5 ms) | Redis session cache only at >1,000 req/s |
| **Email OTP** | **Custom 6-digit CSPRNG OTP (`HMAC-SHA256` hashed)** | Full control over TTL (10 m), attempt cap (5), cooldown (60 s), single-use, anti-enum | Vendor magic-link lock-in | Yes | Needs verified custom domain (SPF/DKIM/DMARC) | Optional admin TOTP 2FA post-MVP |
| **Image Storage** | **Cloudflare R2** (quarantine prefix + approved prefix) | 10 GB free/mo, **$0 egress**, S3-compatible, commercial use allowed | S3 (egress fees), Cloudinary (tight free transform credits), Supabase Storage (project pauses) | Yes (10 GB, 1M A-ops, 10M B-ops) | No built-in AV scan; own EXIF strip via `sharp` | Cloudflare Images / async AV scan on abuse/scale |
| **API & Versioning** | **REST JSON `/api/v1`** + cursor pagination + `Idempotency-Key` | Simple, cacheable, debuggable, web/mobile friendly | GraphQL (unnecessary complexity), tRPC (TS-web only) | Yes | Keep DTOs purposeful to avoid chatty clients | `/api/v2` only on breaking changes |
| **Validation** | **Zod** (`.strict()` objects, shared primitives) | Runtime validation + TS inference + zero mass-assignment | Joi/Yup, class-validator | Yes (OSS) | Keep schemas co-located per module | N/A |
| **Error Handling** | **Centralized `AppError` + global Fastify error handler** | Uniform safe JSON envelope, zero stack/SQL leaks | Route-level ad-hoc try/catch | Yes | Enforce discipline across all modules | N/A |
| **Caching** | **HTTP `Cache-Control`/`ETag` + Cloudflare CDN** (no Redis) | Zero extra infra for public catalog & approved images | Redis/Upstash (premature infra & failure mode) | Yes | In-memory limiter resets on restart (mitigated by DB `security_counters`) | Upstash Redis only for multi-instance API |
| **Background Jobs** | **PG Outbox (`notification_jobs`) + in-process poller (`SKIP LOCKED`)** | Atomic writes, zero broker, crash/sleep resilient, worker heartbeat exposed | BullMQ+Redis, SQS, fire-and-forget email | Yes | ~15–30 s poll lag (mitigated by best-effort fast send after commit for OTPs) | Separate worker process at >10k jobs/hr |
| **Email Providers** | **Resend Free** primary + **Brevo Free** failover behind `EmailProvider` | Clean OTP delivery (no Brevo branding on primary), 1-env failover | Gmail SMTP (violates/throttles), SES (sandbox delay for student project) | Yes (Resend 100/d, 3k/mo; Brevo 300/d w/ footer) | Resend hard-caps (`429` over 100/d — handled by outbox + failover) | **AWS SES** ($0.10/1k, `ap-south-1`) at >70 emails/day |
| **Logging / Monitoring** | **Pino JSON (redacted)** + **Sentry Developer** + **UptimeRobot** | Structured logs, exception tracking, 5-min uptime checks, worker heartbeat | Datadog/New Relic (costly), self-hosted Grafana (ops load) | Yes (Sentry 5k/mo, UptimeRobot 50 monitors) | Sentry drops past 5k/mo; 1 user seat | Better Stack / Sentry Team when team >1 |
| **Testing** | **Vitest** + `app.inject()` + **real PostgreSQL 16** (+ Playwright in P6) | Verifies real GiST exclusion, composite FKs, triggers, locks, concurrency | SQLite/mocked DB (hides Postgres bugs!) | Yes (OSS) | Slightly slower CI (~20–40 s) | k6 light load test in Phase 7 |
| **CI/CD** | **GitHub Actions** | PR checks w/ PG16 service + daily encrypted backup cron | Self-hosted runners (maintenance) | Yes (2,000 min/mo private; unlimited public) | Watch minutes on private repo | Cache npm/build steps cleanly |

---

## 3. Minimal-File Repository Structure

Keep a **single-package backend repo** during Phases 0–5. Add `web/` only in Phase 6. Do **not** create one file per table or per endpoint.

```text
sharehub/
├── README.md
├── IMPLEMENTATION_PLAN.md          # Master 8-phase tracker (no duplicate TASKS.md)
├── ARCHITECTURE.md                 # System design, decisions, infra, DR, SEO
├── DATABASE.md                     # Normalized PG16 schema, constraints, migrations
├── API.md                          # Complete /api/v1 contract & errors
├── SECURITY.md                     # Threat model, upload/contact/auth rules, failure matrix
├── .env.example
├── .gitignore
├── package.json
├── tsconfig.json
├── drizzle.config.ts
├── docker-compose.yml              # Optional local PG16 + Mailpit (Neon branch works w/o Docker)
├── .github/workflows/
│   ├── ci.yml                      # Typecheck, lint, test (real PG16), build, npm audit
│   └── backup.yml                  # Daily encrypted pg_dump -> private R2 bucket (Phase 7)
├── src/
│   ├── server.ts                   # Boot, env check, worker start, graceful shutdown
│   ├── app.ts                      # Fastify builder, security plugins, hooks, route mount
│   ├── config.ts                   # Zod-validated env vars & constants
│   ├── db/
│   │   ├── index.ts                # pg Pool (Neon-friendly), Drizzle client, readiness query
│   │   ├── schema.ts               # All normalized Drizzle tables, enums, relations
│   │   ├── migrations/             # Logically grouped SQL migrations (4 baseline or 1 init + deltas)
│   │   └── seed.ts                 # Idempotent categories, communities, CLI admin promotion
│   ├── lib/
│   │   ├── errors.ts               # AppError hierarchy, PG error mapper (23P01, 23505, 23503)
│   │   ├── security.ts             # Argon2id, OTP HMAC, session SHA-256, timingSafeEqual, IP hash
│   │   ├── validation.ts           # Shared Zod primitives (email, IN phone, UUID, money, cursor)
│   │   ├── authz.ts                # Reusable requireAuth/Verified/Role, CSRF check, contact grant check
│   │   ├── email.ts                # EmailProvider interface + console/resend/brevo + templates
│   │   ├── storage.ts              # R2 presign, quarantine->approved promote, magic bytes, sharp EXIF strip
│   │   ├── idempotency.ts          # DB Idempotency-Key wrapper
│   │   ├── rateLimit.ts            # Fastify limiter + DB security_counters
│   │   └── outbox.ts               # Outbox enqueue, SKIP LOCKED worker, heartbeat, timeout sweeps
│   └── modules/
│       ├── auth.ts                 # Register, OTP, login/rotation, logout, reset, email change, /me
│       ├── catalog.ts              # Communities, categories, listings + detail tables, uploads, FTS, SEO
│       ├── borrow.ts               # 9-state borrow machine, events, GiST conflicts, handover/return
│       ├── interactions.ts         # Enquiries, L&F private claims, contact_access_grants endpoints
│       └── moderation.ts           # Reports, assignment, actions, appeals, disputes, audit, ops health
└── tests/
    ├── helpers.ts                  # App factory, DB reset, auth helpers, fake email/R2
    ├── auth.test.ts                # Auth, OTP, session rotation/revocation, CSRF, phone regex
    ├── catalog.test.ts             # Normalized detail tables, 12-step uploads, FTS, SEO, redirects
    ├── borrow.test.ts              # 9-state transitions, [) back-to-back, CONCURRENT races, timeouts
    ├── interactions.test.ts        # Enquiries, L&F privacy, contact grants/expiry/revocation/logging
    ├── moderation.test.ts          # Reports, assignment, appeals, disputes, immediate ban revocation
    └── security.test.ts            # Cross-module IDOR matrix, mass-assignment, headers, spoofing
```

**Backend MVP footprint:** ~20 source files under `src/` + 7 test files under `tests/`.

---

## 4. Environments, Infrastructure & Zero-Cost Student Pack Strategy

### Environments (Strict Isolation)

| Environment | API Host | Database | R2 Buckets | Email Mode | Secrets |
| --- | --- | --- | --- | --- | --- |
| **Development** | Local Node (`localhost:3000`) | Docker PG16 **or** Neon Free `dev` branch | Local fake/test R2 bucket | `console` (or Mailpit) | `.env` (untracked) |
| **Test (CI / Local)** | `app.inject()` (no port) | GitHub Actions PG16 **or** Neon Free `test` branch | In-memory fake adapter | In-memory fake adapter | Test-only env |
| **Staging** | Render Free (`ap-southeast-1`) | Neon Free `staging` branch (`aws-ap-southeast-1`) | `sharehub-staging-quarantine` & `sharehub-staging-public` | Resend Free (test domain / verified inbox) | Render Env Vars |
| **Production** | Render Free (`ap-southeast-1`) *(upgrade when needed)* | Neon Free `main` (`aws-ap-southeast-1`) | `sharehub-prod-quarantine`, `sharehub-prod-public`, `sharehub-prod-backups` (separate creds!) | Resend Free primary, Brevo Free failover | Render Env Vars + GitHub Secrets |

### Free-Tier Matrix & Commercial-Use Audit

| Layer | Provider | Key Free Limits | Sleep / Expiry | Commercial Use | Upgrade Path |
| --- | --- | --- | --- | --- | --- |
| **Database** | **Neon Free** (`aws-ap-southeast-1`) | 1 GB, 100 CU-hrs/mo, 10 branches | Scales to zero after 5 min (1–2 s wake) | Allowed | Neon Launch or **Supabase Pro Mumbai (`ap-south-1`, $25/mo)** for India residency / >1 GB |
| **API Host** | **Render Free** (`ap-southeast-1`) | 0.1 CPU, 512 MB RAM, 750 hrs/mo, 5 GB egress | Spins down after 15 min (~50 s cold start) | Allowed (no SLA) | Render Starter ($7/mo) or **Azure for Students** ($100 credit) if cold starts hurt pilot |
| **Frontend (P6)** | **Cloudflare Pages Free** | Unlimited static bandwidth; generous Functions quota | Always-on | **Allowed** (do NOT use Vercel Hobby!) | Workers Paid ($5/mo) |
| **Storage** | **Cloudflare R2 Free** | 10 GB-mo, 1M A-ops, 10M B-ops, **$0 egress** | None | Allowed | PAYG ($0.015–$0.0185/GB-mo; $0 egress) |
| **Email** | **Resend Free** (+ Brevo failover) | Resend: 100/d, 3,000/mo hard cap; Brevo: 300/d w/ footer | None | Allowed | AWS SES (`ap-south-1`, $0.10/1k) |
| **DNS / CDN / TLS** | **Cloudflare Free** | DNS, TLS, CDN cache, basic DDoS/WAF (**keep Under Attack Mode / JS challenge / Turnstile interstitials OFF** so visitors & crawlers land directly) | None | Allowed | Cloudflare Pro ($20/mo) |
| **CI/CD** | **GitHub Free** | 2,000 min/mo private; unlimited public | None | Allowed | GitHub Team |
| **Errors** | **Sentry Developer Free** | 5,000 errors/mo, 1 user, 30-day retention, 1 cron monitor | None | Allowed | Sentry Team |
| **Uptime** | **UptimeRobot Free** | 50 monitors, 5-min checks | None | Allowed | Better Stack / Pro |

> **Traps explicitly avoided:** Never use **Vercel Hobby** (non-commercial ToS), **Render Free PostgreSQL** (expires after 30 days), or rely on **Supabase Free** (0 automated backups, manual unpause after 7 days idle).

### Locked Zero-Cost Student Developer Pack Plan
- Claim **1 free domain** for Year 1 via **Namecheap (`.me`)**, **`.TECH`**, or **Name.com (`.app`/`.dev`/`.live`/`.software`/`.studio`)** — disable auto-renew immediately.
- Point nameservers to **Cloudflare Free DNS** → verify SPF/DKIM/DMARC on **Resend Free** so OTPs reach arbitrary user inboxes at $0.
- Use **Neon Free `dev` / `test` branches** locally because Docker/`psql` are not installed on the current workstation (keep `docker-compose.yml` for contributors who use Docker).

---

## 5. Reliability, Connection Pooling, Graceful Shutdown & Rollback

1. **DB Connection Pooling (`src/db/index.ts`):**
   - Use Neon's **pooled** connection string (`-pooler`) for app traffic, and direct (non-pooled) URL strictly for `drizzle-kit` migrations and `pg_dump`!
   - Pool caps tuned for 512 MB RAM & free tier: `max: 5` connections, `idleTimeoutMillis: 30000`, `connectionTimeoutMillis: 10000`, `statement_timeout: 10000` (10 s query guard).
2. **Health & Worker Monitoring:**
   - `GET /api/v1/health` — process liveness only (`{ status: "ok" }`, zero version/env leakage).
   - `GET /api/v1/health/ready` — executes `SELECT 1`, checks pool health & outbox worker heartbeat (warns/flags `degraded` if last successful poll > 2 min).
   - `GET /api/v1/admin/ops/status` (Admin only) — dead-letter count, oldest pending email age, orphan upload count, DB pool stats, last cleanup run timestamp.
3. **Graceful Shutdown (`SIGTERM` / `SIGINT`):**
   1. Mark readiness failing (`shuttingDown = true`).
   2. Stop accepting new HTTP connections (`fastify.close()`, drain up to 10 s).
   3. Stop outbox/cleanup timers and wait for in-flight batch (up to 10 s).
   4. Close PostgreSQL pool (`pool.end()`).
   5. Exit `0` (force-exit `1` after 25 s watchdog).
4. **Deployment Rollback Procedure:**
   - Every schema migration must be **backward-compatible with the previous app version** where feasible (*expand → migrate → contract* pattern — e.g., add nullable column before requiring it).
   - Render instant rollback redeploys previous commit image in < 60 s.
   - Cloudflare Pages instant rollback switches to previous production deployment.
   - Destructive DB rollback (only if necessary): restore pre-migration Neon branch / encrypted R2 backup (never run ad-hoc destructive SQL on prod without a verified snapshot first!).

---

## 6. Backup, Recovery, R2 Strategy & RPO/RTO

| Target | Guarantee | Mechanism |
| --- | --- | --- |
| **PostgreSQL RPO** | **≤ 24 hours** (off-site) / **≤ 6 hours** (Neon PITR) | Daily GitHub Actions cron (`02:30 IST`): `pg_dump --format=custom --no-owner --no-acl` (direct URL) → encrypt with `age` (public key in repo secret; private key offline in password manager!) → upload to **separate private bucket** `sharehub-prod-backups` |
| **PostgreSQL RTO** | **≤ 60 minutes** | Create fresh PG16 branch/DB → decrypt dump → `pg_restore` → run row-count & constraint smoke query → swap `DATABASE_URL` → restart Render |
| **Retention** | **30 daily + 6 monthly** | Automated cleanup/lifecycle rule on `sharehub-prod-backups` |
| **Verification** | **Monthly restore drill** | Restore latest encrypted backup into disposable Neon branch; verify table counts & `borrow_no_overlap` constraint; record drill date & duration |
| **R2 Media Safety** | Best-effort (user-reuploadable) | Public bucket (`sharehub-prod-public`) has scoped API key (no bucket-delete permission). Quarantine bucket auto-expires objects after **48 h** via R2 lifecycle rule! Enable R2 versioning/object protection where supported; keep backup bucket on **separate credentials**. |

---

## 7. Search & SEO Architecture

- **PostgreSQL FTS:** Weighted `tsvector` (`title` weight A, `description` weight B, `approx_area` weight C) stored column + partial `GIN` index (`status = 'active' AND deleted_at IS NULL`). Query via parameterized `websearch_to_tsquery('english', $q)`.
- **Search Abuse Protection:** Trim & cap `q` at **100 chars**, cap `limit` at **50** (default 20), stricter rate limit on search queries (e.g., 30/min/IP), PG `statement_timeout = 10 s`, deterministic tie-breaker sorting (`(created_at, id)`).
- **URL Structure & Duplicate Prevention:**
  - Canonical paths: `/borrow/{community}/{slug}-{shortId}`, `/buy-sell/{community}/{slug}-{shortId}`, `/lost-found/{community}/{slug}-{shortId}`, `/wanted/{community}/{slug}-{shortId}`.
  - Hubs: `/c/{community}` (≥ 1 active listing) and `/category/{category}` (≥ 1 active listing). Combo `/c/{community}/{category}` **only** when ≥ 3 active listings (no thin/artificial SEO pages!).
  - **Slug redirects:** Lookups resolve by immutable `short_id`; if incoming URL slug differs from canonical `listing.slug`, frontend issues **`301 Permanent Redirect`**.
- **XML Sitemap & Pagination:** `GET /api/v1/seo/sitemap-data?type=...&cursor=...` emits chunks ≤ **50,000 URLs** (Phase 6 serves `/sitemap.xml` index + `/sitemap-{type}-{n}.xml` chunks). Excludes drafts, paused, completed, expired, hidden, removed, soft-deleted listings, empty hubs, and all private pages.
- **Robots, Meta & Structured Data:**
  - `X-Robots-Tag: noindex, nofollow` on all `/api/*` responses.
  - `robots.txt` disallows `/auth/*`, `/account/*`, `/dashboard/*`, `/requests/*`, `/claims/*`, `/enquiries/*`, `/contacts/*`, `/admin/*`.
  - Parameterized filter/search URLs (`?q=`, `?sort=`, `?cursor=`, `?minPrice=`) emit `<meta name="robots" content="noindex, follow">` + canonical pointing to clean hub path.
  - Listing detail API returns `seo`: `{ canonicalPath, title, description, ogImageUrl, indexable, schemaOrg }` (JSON-LD `Product`/`Offer` for `lend`/`sell` — **zero PII, zero contact details, zero claim proof**).
