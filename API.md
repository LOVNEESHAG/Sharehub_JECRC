# ShareHub API Specification (`/api/v1`)

> **Filename note:** Replaces `API_SPEC.md` as the single authoritative API contract (no duplicate spec files).

## 1. Global Conventions

- **Base path:** `/api/v1` (breaking changes only warrant `/api/v2`).
- **Content type:** `application/json` (except direct presigned R2 `PUT` to quarantine bucket).
- **Authentication:** Opaque session cookie `sh_session` (`HttpOnly; Secure; SameSite=Lax; Path=/`). Protected routes check `user.status === 'active'` (or restricted allow-list) on **every request** so suspensions/bans take immediate effect.
- **CSRF protection:** State-changing cookie-authenticated requests (`POST/PATCH/PUT/DELETE`) require matching `Origin` (or `Referer`) from `ALLOWED_ORIGINS` + `Content-Type: application/json` + `SameSite=Lax`.
- **Pagination:** Keyset/cursor pagination (`?cursor=<opaque>&limit=20`, max `50`). Deterministic tie-breaker `(sort_col, id)`. Response: `{ data: [...], nextCursor: string | null }`.
- **Idempotency:** Header `Idempotency-Key` (8–64 chars) supported/required on routes marked **Idem: Yes**. Same key + same body replays stored response; same key + different body returns `409 IDEMPOTENCY_CONFLICT`; concurrent duplicate returns `409 REQUEST_IN_PROGRESS`.
- **Headers on all `/api/*`:** `X-Robots-Tag: noindex, nofollow`, `X-Request-Id`, `X-Content-Type-Options: nosniff`.
- **Caching:** Anon public reads return `Cache-Control: public, max-age=30, stale-while-revalidate=60` + `ETag`. Authenticated/private routes return `Cache-Control: private, no-store`.

### Standard Error Envelope

```json
{
  "error": {
    "code": "BOOKING_CONFLICT",
    "message": "Selected dates overlap with an existing booking.",
    "requestId": "req_01j...",
    "details": [{ "field": "startDate", "issue": "must be today or later" }]
  }
}
```

Codes: `VALIDATION_ERROR` (400), `UNAUTHORIZED` (401), `EMAIL_NOT_VERIFIED` (403), `FORBIDDEN` (403), `ACCOUNT_RESTRICTED` (403), `NOT_FOUND` (404), `BOOKING_CONFLICT` (409), `INVALID_STATE_TRANSITION` (409), `DUPLICATE_RESOURCE` (409), `IDEMPOTENCY_CONFLICT` (409), `REQUEST_IN_PROGRESS` (409), `OTP_INVALID` (400), `OTP_EXPIRED` (400), `OTP_LOCKED` (429), `RATE_LIMITED` (429), `UPLOAD_INVALID` (400), `CONTACT_ACCESS_DENIED` (403), `SERVICE_UNAVAILABLE` (503), `INTERNAL_ERROR` (500).

---

## 2. System, Health & Ops

| Method | Endpoint | Auth | Notes |
| --- | --- | --- | --- |
| `GET` | `/health` | Public | Liveness only (`{ status: "ok" }`) — no versions, secrets, or DB check |
| `GET` | `/health/ready` | Public | Readiness: `SELECT 1` + pool check + outbox heartbeat (< 2 min). `503` if DB unreachable |
| `GET` | `/admin/ops/status` | **Admin** | Outbox counts (`pending`, `failed`, `dead`), oldest pending age, orphan uploads, worker heartbeat, DB pool stats |
| `POST` | `/admin/ops/outbox/:jobId/replay` | **Admin** | Re-queues a `dead` email job (resets attempts, sets `pending`, logs audit event) |

---

## 3. Auth & Account (`/auth`, `/me`)

| Method | Endpoint | Auth | Notes / Idem | Request | Response | Security & Errors |
| --- | --- | --- | --- | --- | --- | --- |
| `POST` | `/auth/register` | Public | Anti-enum | `{ email, password, displayName, phone?, communityId? }` | `202 { message }` | pw 10–128 chars; IN phone optional `^[6-9]\d{9}$`; existing email returns **identical generic `202`** (sends notice or fresh OTP) |
| `POST` | `/auth/verify-email` | Public | DB-throttled | `{ email, code }` | `200 { verified: true }` | 6-digit HMAC, `timingSafeEqual`, 10 min TTL, max 5 attempts, single-use |
| `POST` | `/auth/resend-otp` | Public | Anti-enum | `{ email, purpose: 'verify_email'\|'reset_password' }` | `202 { message }` | 60 s cooldown, 5/hr/email + IP DB counter |
| `POST` | `/auth/login` | Public | DB-throttled | `{ email, password }` | `200 { user }` + `Set-Cookie` | Argon2id; requires verified email & `status IN ('active','restricted')`; 10 fails → 15 min lock; **rotates session token** |
| `POST` | `/auth/logout` | User | Own session | — | `204` + clear cookie | Revokes current session (`reason='logout'`) |
| `POST` | `/auth/logout-all` | User | Own sessions | — | `204` + clear cookie | Revokes all active sessions |
| `POST` | `/auth/forgot-password` | Public | Anti-enum | `{ email }` | `202 { message }` | Always `202`; queues `reset_password` OTP if eligible; DB IP+email throttled |
| `POST` | `/auth/reset-password` | Public | DB-throttled | `{ email, code, newPassword }` | `200 { reset: true }` | Atomic OTP consume + new Argon2id hash + **revoke all sessions** + audit event |
| `GET` | `/me` | User | Self | — | `200 { user }` | Includes own `email`, `phone`, `phoneVerified: false`, `role`, `status`, `restrictedUntil` |
| `PATCH` | `/me` | User | Self | `{ displayName?, phone?, bio?, defaultCommunityId? }` | `200 { user }` | Zod `.strict()`; blocks `role`/`status`/`email`/`phoneVerified` |
| `POST` | `/me/change-email/request` | User | Self | `{ newEmail, currentPassword }` | `202 { message }` | Checks password, saves `pending_email`, sends OTP to `newEmail`, **sends alert to old email** |
| `POST` | `/me/change-email/confirm` | User | Self | `{ code }` | `200 { user }` | Swaps email, **rotates current session & revokes all other sessions**, sends notice to old & new email |
| `DELETE` | `/me` | User | Self | `{ currentPassword }` | `204` | Blocks on `approved`/`handover_pending`/`active`/`return_pending`/`disputed` borrow (`409`); anonymizes PII, revokes sessions, hides listings |

---

## 4. Discovery, Listings, 12-Step Uploads & SEO

| Method | Endpoint | Auth | Notes / Idem | Request / Query | Response | Rules |
| --- | --- | --- | --- | --- | --- | --- |
| `GET` | `/communities` | Public | Cached | `?city=&q=` | `200 { data }` | Active only + `activeListingCount` |
| `GET` | `/categories` | Public | Cached | `?kind=` | `200 { data }` | Active only ordered by `sort_order` |
| `GET` | `/listings` | Public | Cached, rate-limited | `?kind=&community=&category=&q=&minPrice=&maxPrice=&condition=&freeOnly=&sort=newest\|price_asc\|price_desc&cursor=&limit=20` | `200 { data, nextCursor }` | Active & non-deleted only; `q` ≤ 100 chars (`websearch_to_tsquery`); deterministic `(sort, id)` cursor; **zero PII/phone/email** |
| `GET` | `/listings/:shortId` | Public | Cached (anon) | Path `shortId` | `200 { listing, seo, canonicalMismatch? }` | Resolves by immutable `short_id`; includes normalized detail object + `ready` images only + public owner summary + `seo` (`canonicalPath`, `title`, `description`, `ogImageUrl`, `indexable`, `schemaOrg`). Hidden/deleted → `404` (except owner/mod) |
| `GET` | `/my/listings` | User | Self | `?status=&kind=&cursor=` | `200 { data, nextCursor }` | Own listings across statuses (except `removed`) |
| `POST` | `/listings` | User | Verified, not restricted, **Idem: Yes** | `{ kind, communityId, categoryId, title, description, approxArea?, details: <kind-specific> }` | `201 { listing }` | Inserts `listings` + matching detail table in **1 txn**; validates `allowed_kinds`; generates `short_id` + `slug`; 10/day quota |
| `PATCH` | `/listings/:id` | User | Owner only | Partial base + detail fields (`kind` immutable) | `200 { listing }` | Blocks setting `hidden`/`removed`; regenerates `slug` (`short_id` unchanged) |
| `DELETE` | `/listings/:id` | User | Owner or Admin | — | `204` | Soft-deletes; blocks if active/approved/disputed borrow exists (`409`); schedules image cleanup |
| `POST` | `/listings/:id/images/presign` | User | Owner, **Idem: Yes** | `{ mimeType: 'image/jpeg'\|'image/png'\|'image/webp', byteSize }` | `201 { imageId, uploadUrl, expiresIn: 300 }` | Step 1–4 of upload pipeline: row-lock listing (max 5), create `initiated` row, presign PUT to **private quarantine bucket** |
| `POST` | `/listings/:id/images/:imageId/confirm` | User | Owner | — | `200 { image }` | Step 6–11: `HEAD` quarantine object → verify size/type → download stream → **magic bytes** → dimension/pixel cap → `sharp` **EXIF/GPS strip & re-encode** → upload to **public bucket** → delete quarantine object → mark `ready`. Any failure deletes temp object & marks `rejected` (`400 UPLOAD_INVALID`) |
| `DELETE` | `/listings/:id/images/:imageId` | User | Owner | — | `204` | Marks `deleted`, removes public & temp objects |
| `GET` | `/seo/sitemap-data` | Public | Cached 5 min | `?type=listings\|communities\|categories\|combos&cursor=` | `200 { urls: [{ path, lastModified }], nextCursor }` | Max 50,000/chunk; excludes expired/deleted/hidden/empty hubs (`combos` require ≥ 3 active listings) |

---

## 5. Borrow & Lend Engine (9-State Machine, Half-Open `[start, end)`)

> Every borrow response includes `cashDisclaimer`: *"Agreed rental/deposit amounts are recorded for mutual reference only. ShareHub does not collect, hold, or guarantee cash payments."*

| Method | Endpoint | Auth | Authz / Idem | Body / Query | Response | Rules & Errors |
| --- | --- | --- | --- | --- | --- | --- |
| `GET` | `/listings/:shortId/availability` | Public | Cached 30 s | `?from=YYYY-MM-DD&to=YYYY-MM-DD` | `200 { blockedRanges: [{ startDate, endDate }] }` | Half-open `[startDate, endDate)` ranges blocking `approved/handover_pending/active/return_pending/disputed` — **zero borrower identity** |
| `POST` | `/listings/:shortId/borrow-requests` | User | Verified, not owner/restricted, **Idem: Yes** | `{ startDate, endDate, message? }` | `201 { request }` | `endDate > startDate`, `startDate >= today`, respects `min/max_borrow_days`. Snapshots rent/deposit. `pending` does **not** hold slot. |
| `GET` | `/borrow-requests` | User | Self | `?role=borrower\|owner&status=&cursor=` | `200 { data, nextCursor }` | Includes `contactGrantId` if active (no raw phone/email in list!) |
| `GET` | `/borrow-requests/:id` | User | Party or Mod/Admin | — | `200 { request, events, contactGrantId? }` | `404` for unrelated users |
| `POST` | `/borrow-requests/:id/approve` | User | **Owner**, **Idem: Yes** | `{ decisionNote? }` | `200 { request }` | Row lock + GiST check (`23P01` → `409 BOOKING_CONFLICT`); auto-rejects competing overlapping `pending` requests; creates active bilateral `contact_access_grants` |
| `POST` | `/borrow-requests/:id/reject` | User | **Owner** | `{ decisionNote? }` | `200 { request }` | From `pending` only |
| `POST` | `/borrow-requests/:id/cancel` | User | Borrower (`pending`/`approved`) or Owner (`approved`) | `{ decisionNote? }` | `200 { request }` | Frees slot immediately; expires contact grant |
| `POST` | `/borrow-requests/:id/confirm-handover` | User | Party, **Idem: Yes** | `{ cashReceived?: boolean }` | `200 { request }` | From `approved` → `handover_pending` (1st party) → `active` (2nd party). Idempotent timestamp set! |
| `POST` | `/borrow-requests/:id/confirm-return` | User | Party, **Idem: Yes** | `{ depositReturned?: boolean }` | `200 { request }` | From `active` → `return_pending` (1st party) → `completed` (2nd party); increments `completed_borrows_count` once; sets 7 d grant expiry |
| `POST` | `/borrow-requests/:id/dispute` | User | Party, **Idem: Yes** | `{ reason, details }` | `201 { request, report }` | From `approved/handover_pending/active/return_pending` → `disputed`; freezes slot & grant; creates report |

---

## 6. Interactions, Lost & Found Claims & Contact Access Grants

| Method | Endpoint | Auth | Authz / Idem | Request | Response | Privacy Rules |
| --- | --- | --- | --- | --- | --- | --- |
| `POST` | `/listings/:shortId/enquiries` | User | Verified, not owner, **Idem: Yes** | `{ message, offeredPricePaise? }` | `201 { enquiry }` | `sell` / `wanted` only; **contact stays hidden** |
| `GET` | `/enquiries` | User | Self | `?role=sent\|received&status=&cursor=` | `200 { data, nextCursor }` | Shows `contactGrantId` only when active |
| `POST` | `/enquiries/:id/respond` | User | **Owner** | `{ reply, shareContact: boolean }` | `200 { enquiry, contactGrantId? }` | Only `shareContact=true` creates active `contact_access_grants` (14 d expiry) |
| `POST` | `/enquiries/:id/close` | User | Owner or Sender | — | `200 { enquiry }` | Marks `closed` |
| `POST` | `/listings/:shortId/claims` | User | Verified, not owner, **Idem: Yes** | `{ proofDetails }` | `201 { claim }` | `lost`/`found` only; DB limit 3/day/user, 1 pending/listing/user; email **omits `proofDetails`** |
| `GET` | `/claims` | User | Self | `?role=submitted\|received&status=&cursor=` | `200 { data, nextCursor }` | Scoped strictly to claimant / listing owner |
| `GET` | `/claims/:id` | User | Claimant, Owner, or Mod/Admin | — | `200 { claim, contactGrantId? }` | `404` for unrelated users |
| `POST` | `/claims/:id/approve` | User | **Owner**, **Idem: Yes** | `{ reviewerNote? }` | `200 { claim, contactGrantId }` | Creates active bilateral `contact_access_grants` (7 d expiry) + audit event |
| `POST` | `/claims/:id/reject` | User | **Owner** | `{ reviewerNote? }` | `200 { claim }` | From `pending` |
| `POST` | `/claims/:id/withdraw` | User | **Claimant** | — | `200 { claim }` | From `pending` |
| `GET` | `/contacts/:grantId` | User | **Grantee only** | — | `200 { contact: { displayName, phone?, email?, phoneVerified: false, expiresAt } }` | **Only endpoint returning another user's phone/email!** Checks `active` & unexpired; increments `access_count`; writes `contact.accessed` audit event. `Cache-Control: private, no-store` |
| `POST` | `/contacts/:grantId/revoke` | User | Grantor or Mod/Admin | `{ reason? }` | `200 { grant }` | Immediately sets `status='revoked'`, logs audit event |

---

## 7. Dedicated Admin Auth, RBAC, Dashboard, Moderation, Settings & Audit

> **Session isolation:** All `/admin/*` endpoints (except `/admin/auth/login` and `/admin/auth/forgot-password` / `/admin/auth/reset-password`) require the dedicated **`sh_admin_session`** cookie (`sessions.scope = 'admin'`, 4 h idle / 12 h max TTL). Regular user cookies (`sh_session`) are **rejected with `401`**. **`super_admin`** sessions additionally require `mfa_verified_at IS NOT NULL` (except `/admin/auth/mfa/*` setup/verify). **No public admin registration endpoint exists.**
>
> **Role hierarchy:** `user < support < moderator < admin < super_admin`. Sensitive actions (`suspend`/`ban`, `settings` update, staff role changes) require step-up `confirmPassword` (and `totpCode` when MFA enabled).

### 7.1 Admin Authentication (`/admin/auth`)

| Method | Endpoint | Auth | Notes |
| --- | --- | --- | --- |
| `POST` | `/admin/auth/login` | Public (staff only) | Stricter DB rate limit (5 fails → 30 min lock); generic `401` for non-staff/bad creds; if MFA enabled, returns `{ mfaRequired: true }` with unverified admin session (only `/admin/auth/mfa/verify` allowed); if `super_admin` w/o MFA, returns `{ mfaSetupRequired: true }` (only `/admin/auth/mfa/setup` & `confirm` allowed) |
| `POST` | `/admin/auth/mfa/setup` | Admin session | Generates RFC 6238 TOTP secret (AES-256-GCM encrypted at rest) + `otpauth://` URI |
| `POST` | `/admin/auth/mfa/confirm` | Admin session | Verifies 6-digit TOTP code, enables MFA, returns **10 one-time recovery codes** (shown once, stored SHA-256 hashed), sets `mfa_verified_at` |
| `POST` | `/admin/auth/mfa/verify` | Admin session | Verifies TOTP or single-use recovery code (DB-throttled: 5/15 min), sets `mfa_verified_at` + rotates token |
| `POST` | `/admin/auth/logout` | Admin session | Revokes current `admin` session & clears `sh_admin_session` |
| `POST` | `/admin/auth/forgot-password` / `/reset-password` | Public | Anti-enum `202`; OTP-based reset revokes **all** user + admin sessions |
| `GET` | `/admin/auth/me` | Admin session | Returns staff identity, role, MFA status |

### 7.2 Dashboard, Users, Listings, Borrows, Reports, Appeals, Settings & Audit

| Method | Endpoint | Min Role | Request / Query | Response | Notes |
| --- | --- | --- | --- | --- | --- |
| `GET` | `/admin/dashboard` | `support` | — | `200 { stats }` | Total/active/suspended users, total/active listings, borrow activity by status, pending approvals, open reports by priority, ops alerts |
| `GET` | `/admin/users` | `support` | `?q=&role=&status=&cursor=` | `200 { data, nextCursor }` | Search/view users (excludes `password_hash`, `mfa_*`) |
| `GET` | `/admin/users/:id` | `support` | — | `200 { user, activity }` | Recent listings, borrows, reports, moderation actions |
| `POST` | `/admin/users/:id/moderate` | `moderator` (`warn`/`restrict`) / `admin` (`suspend`/`ban`/`reinstate`) | `{ action, reason, expiresAt?, confirmPassword? }` | `200 { user }` | **Immediate session + grant revocation** on suspend/ban; cannot target self or equal/higher role |
| `POST` | `/admin/users/:id/role` | **`super_admin`** | `{ role, reason, confirmPassword, totpCode }` | `200 { user }` | Step-up auth; revokes target's admin sessions on change; writes `audit_events` |
| `GET` | `/admin/listings` | `support` | `?status=&kind=&reportedOnly=&q=&cursor=` | `200 { data, nextCursor }` | All listings incl. hidden/removed/reported |
| `POST` | `/admin/listings/:id/moderate` | `moderator` | `{ action: 'hide'\|'restore'\|'remove', reason }` | `200 { listing }` | Writes `moderation_actions` + `audit_events` + owner email |
| `GET` | `/admin/borrow-requests` | `support` | `?status=&disputedOnly=&cursor=` | `200 { data, nextCursor }` | Monitor transactions, cancellations, disputes |
| `POST` | `/admin/borrow-requests/:id/resolve-dispute` | `support` | `{ outcome: 'completed'\|'cancelled', resolutionNote }` | `200 { request }` | Unfreezes GiST slot, resolves report, notifies both parties |
| `POST` | `/reports` | User | `{ targetType, targetId, reason, details? }` | `201 { report }` | DB quota 10/day; dup open → `409` |
| `GET` | `/admin/reports` | `support` | `?status=&priority=&assignedTo=&cursor=` | `200 { data, nextCursor }` | Sorted `priority DESC, created_at ASC` |
| `POST` | `/admin/reports/:id/assign` | `moderator` | `{ moderatorId?, priority? }` | `200 { report }` | Sets assignment & priority |
| `POST` | `/admin/reports/:id/resolve` | `moderator` | `{ status: 'resolved'\|'dismissed', resolutionNote }` | `200 { report }` | Writes `audit_events` |
| `POST` | `/appeals` | User | `{ moderationActionId, reason }` | `201 { appeal }` | Allow-listed for suspended users |
| `GET` | `/admin/appeals` | `admin` | `?status=open&cursor=` | `200 { data, nextCursor }` | Appeals queue |
| `POST` | `/admin/appeals/:id/decide` | `admin` | `{ status: 'upheld'\|'overturned', decisionNote }` | `200 { appeal }` | Cannot decide appeal on own action; overturn reinstates |
| `GET`/`POST`/`PATCH` | `/admin/categories` & `/admin/communities` | `admin` | CRUD payload | `200`/`201` | Manages discovery/SEO taxonomy + writes `audit_events` |
| `GET` | `/admin/settings` | `admin` | — | `200 { settings }` | Operational limits & flags |
| `PATCH` | `/admin/settings/:key` | **`super_admin`** | `{ value, reason, confirmPassword, totpCode }` | `200 { setting }` | Step-up auth; writes before/after in `audit_events` |
| `GET` | `/admin/audit-events` | `admin` | `?entityType=&entityId=&actorId=&action=&cursor=` | `200 { data, nextCursor }` | Immutable read-only log (never contains secrets/OTPs/tokens) |
| `GET` | `/admin/ops/status` | `admin` | — | `200 { ops }` | System health, worker heartbeat, dead-letter emails, orphan uploads |
| `POST` | `/admin/ops/outbox/:jobId/replay` | `admin` | — | `200 { job }` | Re-queues dead email job + audit log |
