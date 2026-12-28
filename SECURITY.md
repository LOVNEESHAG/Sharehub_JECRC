# ShareHub Security, Privacy & Resilience

> **Position:** No web platform is breach-proof. ShareHub uses **defence-in-depth**: layered preventive controls, strict least privilege, database-enforced invariants, sanitised observability, and tested recovery.

---

## 1. Threat Model & Controls

| Risk | Controls Implemented in ShareHub |
| --- | --- |
| **SQL Injection** | Drizzle parameterized queries only. Zero SQL string concatenation (`websearch_to_tsquery` parameterized). Strict Zod schemas. Least-privilege prod DB role (no superuser; revoke `UPDATE`/`DELETE` on append-only tables). |
| **XSS** | Plain-text user input only (no HTML stored/rendered). Reject SVG/HTML uploads. `Content-Type: application/json`, `X-Content-Type-Options: nosniff`. Phase 6 Next.js React escaping + strict CSP (`default-src 'self'`, `img-src` restricted to R2 public CDN). |
| **CSRF** | `HttpOnly; Secure; SameSite=Lax` cookie + strict `Origin`/`Referer` allow-list on all state-changing routes + `Content-Type: application/json` enforcement. |
| **IDOR / BOLA** | UUID primary keys + mandatory ownership/party predicates inside every query/transaction. Unrelated users receive `404` (prevents existence probing). Dedicated automated IDOR matrix tests. |
| **Privilege Escalation / Mass Assignment** | Default-deny auth hook; explicit 5-tier role hierarchy (`user < support < moderator < admin < super_admin`); Zod `.strict()` rejects `role`, `status`, `phoneVerified`, `emailVerifiedAt`. Dedicated `sh_admin_session` (`scope='admin'`, 4 h idle / 12 h max TTL) rejects regular user cookies. Mandatory RFC 6238 TOTP MFA (`AES-256-GCM` encrypted secret, `node:crypto`, zero extra deps) for `super_admin`. Step-up password/TOTP confirm on ban, role change, and `platform_settings` updates. No staff can modify self or equal/higher role. Initial `super_admin` provisioned strictly via CLI (`seed.ts --promote-super-admin`). |
| **Immediate Authorization Revocation** | Auth preHandler checks live `users.status` on **every** protected request (not only at login!). Suspending or banning a user immediately revokes all `sessions` rows inside the same transaction. *(Restricted users may read/appeal; suspended users may only submit/view their own appeal.)* |
| **Auth Abuse, Enumeration & Reset Abuse** | Argon2id (19–32 MiB, tuned for 512 MB RAM). **Identical generic responses** on register, login, resend OTP, and forgot-password (zero email existence leakage!). DB-backed login lockout (10 fails → 15 min) + IP/email rate counters. Password reset expires in 10 min & revokes **all** sessions. |
| **OTP Brute Force & Bombing** | 6-digit CSPRNG (`crypto.randomInt`), **HMAC-SHA256 hashed** w/ pepper + `user_id` + `purpose`. `crypto.timingSafeEqual`. **Max 5 attempts** (atomic increment + invalidate). **10 min TTL**. Single-use (`consumed_at`). Only 1 active OTP per `(user, purpose)`. DB-backed **60 s cooldown** + **5 sends/hr/email** + IP limit. OTP scrubbed from `notification_jobs` immediately on `sent`/expiry. |
| **Session Theft / Fixation** | 32-byte CSPRNG opaque token, stored only as **SHA-256 hash** in `sessions`. **Session rotation** on login, password change/reset, email change, and role change. 14 d idle / 30 d absolute expiry. |
| **Email Change Hijack** | Requires `currentPassword` + OTP verification sent to **`newEmail`** + immediate security alert email to **old email** + revokes all other sessions + rotates current session. |
| **Rate-Limit Bypass** | Dual layer: Fastify in-memory limiter (fast burst) **+** DB `security_counters` (survives restarts/cold starts for OTP, login, search, claims, reports). Correctly configured `trustProxy` for Cloudflare/Render hops prevents `X-Forwarded-For` spoofing. |
| **Sensitive Info Leakage** | Public DTO strict allow-lists (never spread raw DB rows). Pino redaction on secrets/PII. Sentry `beforeSend` scrubber. `X-Robots-Tag: noindex, nofollow` on `/api/*`. Generic `500` envelopes. |
| **Database / Media Loss** | Daily encrypted `pg_dump` (`age`) → separate private R2 backup bucket (30 d daily + 6 mo monthly) + monthly restore drill. Scoped R2 credentials (no bucket-delete permission on app keys). |
| **Email Outage / Quota Exhaustion** | Transactional outbox (`notification_jobs`) w/ unique `event_id` & `dedupe_key`, 5 retries, exponential backoff (`30s→2m→10m→30m→2h`), stale-lock recovery (>5 min), `dead` state + admin replay, `EmailProvider` failover (**Resend → Brevo**). Email failures **never** roll back marketplace writes! |
| **Races & Duplicate Requests** | `Idempotency-Key` table (24 h TTL) on create/transition POSTs. Row locks (`FOR UPDATE`) on transitions. PG `EXCLUDE USING gist` over `[start_date, end_date)` (`23P01` → `409`). Partial unique indexes prevent duplicate pending claims/reports/appeals. |

---

## 2. 12-Step Quarantined Image Upload Lifecycle

Unverified uploads **never** enter the public R2 bucket and are **never** publicly exposed.

1. **Authenticate user** (verified, active, non-restricted owner of listing).
2. **Validate upload request** (`declaredMime` ∈ `jpeg|png|webp`, `declaredBytes` ≤ 5 MB, listing lock shows < 5 active/pending images).
3. **Create upload record** in `listing_images` (`status = 'initiated'`, `temp_object_key = uploads/tmp/{userId}/{imageId}`, `cleanup_after = now() + 24h`).
4. **Generate short-lived presigned PUT URL** (5 min TTL) targeting the **private quarantine bucket**, bound to `Content-Type` and `Content-Length`.
5. **Client uploads directly to R2 quarantine** (Node API never buffers raw untrusted uploads in RAM).
6. **Verify ownership & object existence** (`POST /listings/:id/images/:imageId/confirm`): verify owner + `HEAD` quarantine object (must exist, size ≤ 5 MB).
7. **Validate actual file content:** stream bytes and inspect **magic bytes** (reject disguised SVG, HTML, PDF, GIF, JS, EXE regardless of extension/header!). Compute `sha256_checksum`.
8. **Enforce size & dimension limits:** decode metadata via `sharp` (concurrency = 1, `limitInputPixels` cap, max **4096×4096 px** — blocks decompression bombs!).
9. **Remove EXIF metadata:** strip ALL metadata including GPS coordinates, camera serials, and thumbnails.
10. **Re-encode into approved format:** output clean **WebP** (or normalized JPEG/PNG) into memory/stream.
11. **Approve & attach:** upload sanitized file to **public approved bucket** (`listings/{listingId}/{uuid}.webp`), delete quarantine object, update DB (`status = 'ready'`, `approved_object_key`, `exif_stripped = true`, `verified_at = now()`). Any failure deletes quarantine object, marks `rejected` with safe reason, returns `400 UPLOAD_INVALID`.
12. **Clean up orphaned uploads:** background sweep deletes quarantine/public objects & rows past `cleanup_after` (`initiated`/`uploaded`/`rejected`/`deleted`), plus R2 quarantine **48 h lifecycle auto-expire** rule as defence-in-depth.

---

## 3. Lost & Found & Contact-Access Privacy Model

### Lost & Found Privacy
- **Public view:** Title, general `approx_area`, approximate `event_date`, optional category photo, optional public `claim_prompt` question. **Never** full address or distinguishing secret proofs.
- **Private claims (`lost_found_claims`):** `proof_details` readable **only** by `claimant_id`, `listing_owner_id`, and `moderator`/`admin`.
- **Zero leakage:** `proof_details` is **forbidden** in public listing APIs, sitemaps, search index, Pino logs, Sentry payloads, and email notification bodies (emails say only *"New private claim received — log in to review"*).
- **Duplicate & spam control:** Partial unique pending claim per `(listing_id, claimant_id)` + DB counter (3 claims/day/user).
- **Retention:** Redact `proof_details` to `'[redacted]'` 90 days post-resolution (unless `disputed`).

### Dedicated Contact-Access Permission Model (`contact_access_grants`)
- **Zero raw `phone`/`email` on public, list, search, or detail endpoints.**
- **Who can request:** Verified non-owner participating in a `borrow_request`, `enquiry`, or `lost_found_claim`.
- **Who approves:**
  - *Borrow request:* Auto-activated bilaterally when listing owner **approves** request.
  - *Lost & Found claim:* Auto-activated bilaterally when listing owner **approves** claim.
  - *Buy/Sell & Wanted enquiry:* **Explicit owner action** (`shareContact: true`) — default stays masked!
- **Expiration:** `7 days` post-completion/claim approval, `24 h` post-cancel, `14 days` for shared enquiry (background sweep transitions `active -> expired`).
- **Revocation:** Grantor or Moderator/Admin may call `POST /contacts/:grantId/revoke` anytime; banning a user revokes active grants (except mod-accessible dispute context).
- **Access logging:** Only `GET /api/v1/contacts/:grantId` returns personal phone/email. Every read verifies `status = 'active' AND expires_at > now()`, increments `access_count`, updates `last_accessed_at`, and appends `contact.accessed` to immutable `audit_events`.

---

## 4. Security Headers, Timeouts & Logging Redaction

- **Headers:** `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Strict-Transport-Security: max-age=31536000; includeSubDomains` (prod), `X-Robots-Tag: noindex, nofollow`, `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'` (API).
- **Limits:** JSON body ≤ **128 KB**; HTTP request timeout **15 s**; PG `statement_timeout = 10 s`; explicit CORS `ALLOWED_ORIGINS` with `credentials: true` (never `*`).
- **Pino Redaction Paths:** `req.headers.cookie`, `req.headers.authorization`, `*.password`, `*.newPassword`, `*.currentPassword`, `*.code`, `*.otp`, `*.token`, `*.phone`, `*.email`, `*.proofDetails`, `*.recipient_email`.
- **Admin Ops & Alerts:** Sentry alerts on unhandled `5xx` & missed daily backup cron (>26 h); UptimeRobot pings `/api/v1/health` every 5 min; `/admin/ops/status` exposes dead-letter emails, oldest pending job age, orphan uploads, and worker heartbeat.

---

## 5. User-Journey Failure, Retry & Recovery Matrix

| Journey | Success | Validation / Authz Fail | DB Failure | External Outage | Duplicate Submit | Recovery |
| --- | --- | --- | --- | --- | --- | --- |
| **Register + OTP** | User + OTP + outbox queued; fast-path send | `400` field details; existing email → generic `202` | `500` full rollback | Resend down/`429` → user still saved, outbox retries + Brevo failover | Generic `202` | Resend after 60 s; dead-letter replay |
| **Login / Reset / Email Change** | Argon2id ok, fresh rotated session | Generic `401`/`202`, `403 EMAIL_NOT_VERIFIED`, `429` lock | `503`/`500` generic | Email outage → outbox retries | Safe / capped | Reset revokes all sessions |
| **Create Listing + 12-Step Upload** | Txn creates listing + detail row; quarantine→public ready | `400` bad kind/magic bytes/dims; `404` non-owner | `500` rollback | R2 down → `503` (listing usable w/o photo) | `Idempotency-Key` replay | Temp object deleted + 24 h cleanup sweep |
| **Borrow Request / Approve** | `pending` saved; approve locks GiST `[)` + auto-rejects overlaps + grants contact | `400` bad dates; `404` non-party; `409 BOOKING_CONFLICT` (`23P01`) | `500` rollback | Email outage → booking still committed | `Idempotency-Key` + partial unique | User picks non-overlapping `[)` dates |
| **Handover / Return (Cash)** | `approved→handover_pending→active→return_pending→completed` | `409 INVALID_STATE_TRANSITION`; `404` non-party | `500` rollback | Email outage → state persisted | Idempotent timestamp + `Idempotency-Key` | Timeout escalates 1-sided stall to `disputed` |
| **Enquiry / L&F Claim** | Saved privately; contact masked until explicit/approved grant | `400` short proof; `404` non-party; `429` spam cap | `500` rollback | Email outage → outbox retries | Partial unique pending | Withdraw/reject/appeal via mod |
| **Moderation / Appeal / Ban** | Atomic action + `audit_events` + immediate session revoke | `403` role mismatch; `409` dup open appeal | `500` rollback | Email outage → ban still active immediately | `Idempotency-Key` | Overturned appeal restores access + logs audit |
