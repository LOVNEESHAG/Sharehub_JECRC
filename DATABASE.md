push audit fixes to commit & push them to origin/main (and verify CI)# ShareHub Database Design (PostgreSQL 16+)

> **Source of Truth Rule:** This document defines the normalized relational blueprint. Once Phase 0 migrations are written, `src/db/schema.ts` and `src/db/migrations/*.sql` are the executable source of truth.

## 1. Design Principles & Extensions

```sql
CREATE EXTENSION IF NOT EXISTS pgcrypto;    -- gen_random_uuid()
CREATE EXTENSION IF NOT EXISTS citext;      -- case-insensitive email
CREATE EXTENSION IF NOT EXISTS btree_gist;  -- EXCLUDE USING gist for booking ranges
```

- **Normalized class-table inheritance:** Shared `listings` table holds ONLY cross-cutting attributes; **4 focused detail tables** (`lend_details`, `sell_details`, `lost_found_details`, `wanted_details`) hold kind-specific fields with **composite foreign keys `(listing_id, kind) REFERENCES listings(id, kind)`** so mismatched detail rows are mathematically impossible!
- **Primary keys:** `UUID DEFAULT gen_random_uuid()` (prevents sequential ID enumeration). Exception: small composite/natural PKs (`sessions.token_hash`, detail tables `listing_id`, `idempotency_keys`, `security_counters`).
- **Timestamps:** `TIMESTAMPTZ NOT NULL DEFAULT now()` (UTC in DB; formatted to IST at display edge).
- **Money:** `BIGINT` in **paise** (₹1 = 100 paise), `CHECK (>= 0)`. Never floats or `NUMERIC` strings in JS math.
- **Phone:** Canonical 10-digit Indian mobile (`CHAR(10)` + `CHECK (phone ~ '^[6-9][0-9]{9}$')`) + `phone_verified BOOLEAN NOT NULL DEFAULT false` (**format-only** in MVP).
- **Deletion policies:** `ON DELETE RESTRICT` on business/audit references (prevents accidental history wipe); `ON DELETE CASCADE` only on ephemeral owned rows (`sessions`, `email_otps`, detail tables, images); `ON DELETE SET NULL` on optional actor/reviewer refs. Soft-delete (`deleted_at`) on `listings`; PII anonymization on `users` account deletion.
- **Migration strategy (no 1-file-per-table bloat!):** Group migrations logically into **4 cohesive baseline files** in Phase 0:
  1. `0000_extensions_and_enums.sql` — extensions + all native enums
  2. `0001_identity_and_catalog.sql` — `users`, `sessions`, `email_otps`, `communities`, `categories`, `listings`, 4 detail tables, `listing_images`
  3. `0002_borrow_interactions_moderation.sql` — `borrow_requests` (w/ GiST constraint), `borrow_events`, `listing_enquiries`, `lost_found_claims`, `contact_access_grants`, `reports`, `moderation_actions`, `appeals`, `audit_events`
  4. `0003_infra_triggers_and_indexes.sql` — `notification_jobs`, `idempotency_keys`, `security_counters`, `updated_at` trigger, immutability triggers (`audit_events`, `moderation_actions`, `borrow_events`), search GIN & composite cursor indexes
  *(Post-Phase 0: small incremental numbered migrations using expand → migrate → contract.)*

---

## 2. Entity-Relationship Overview

```mermaid
erDiagram
    users ||--o{ sessions : authenticates
    users ||--o{ email_otps : verifies
    users ||--o{ listings : owns
    communities ||--o{ listings : locates
    categories ||--o{ listings : classifies
    listings ||--o| lend_details : extends
    listings ||--o| sell_details : extends
    listings ||--o| lost_found_details : extends
    listings ||--o| wanted_details : extends
    listings ||--o{ listing_images : attaches
    listings ||--o{ borrow_requests : books
    borrow_requests ||--o{ borrow_events : logs
    listings ||--o{ listing_enquiries : receives
    listings ||--o{ lost_found_claims : receives
    users ||--o{ contact_access_grants : grants_or_reads
    users ||--o{ reports : files
    reports ||--o{ moderation_actions : triggers
    moderation_actions ||--o{ appeals : challenged_by
```

---

## 3. Native Enums

- `user_role`: `'user' | 'support' | 'moderator' | 'admin' | 'super_admin'` *(via `0004_admin_rbac_and_settings.sql` for `support` & `super_admin`; hierarchy: `user < support < moderator < admin < super_admin`)*
- `user_status`: `'active' | 'restricted' | 'suspended' | 'banned' | 'deleted'`
- `session_scope`: `'user' | 'admin'` *(via `0004`; isolates user cookie from admin cookie with zero duplicate session table)*
- `otp_purpose`: `'verify_email' | 'reset_password' | 'change_email'`
- `listing_kind`: `'lend' | 'sell' | 'lost' | 'found' | 'wanted'`
- `listing_status`: `'draft' | 'active' | 'paused' | 'completed' | 'expired' | 'hidden' | 'removed'`
- `item_condition`: `'new' | 'like_new' | 'good' | 'fair' | 'poor'`
- `upload_status`: `'initiated' | 'uploaded' | 'processing' | 'ready' | 'rejected' | 'deleted'`
- `borrow_status`: `'pending' | 'approved' | 'rejected' | 'cancelled' | 'handover_pending' | 'active' | 'return_pending' | 'completed' | 'disputed'`
- `enquiry_status`: `'open' | 'responded' | 'contact_shared' | 'closed' | 'blocked'`
- `claim_status`: `'pending' | 'approved' | 'rejected' | 'withdrawn' | 'disputed'`
- `contact_context_type`: `'borrow_request' | 'enquiry' | 'lost_found_claim'`
- `contact_grant_status`: `'requested' | 'active' | 'expired' | 'revoked'`
- `target_type`: `'listing' | 'user' | 'borrow_request' | 'enquiry' | 'claim'`
- `report_reason`: `'scam' | 'spam' | 'prohibited_item' | 'harassment' | 'fake_listing' | 'privacy_leak' | 'dispute' | 'other'`
- `report_priority`: `'low' | 'medium' | 'high' | 'critical'` *(via `0004`)*
- `report_status`: `'open' | 'assigned' | 'reviewing' | 'resolved' | 'dismissed'`
- `moderation_action_type`: `'warn' | 'restrict_user' | 'hide_listing' | 'restore_listing' | 'remove_listing' | 'suspend_user' | 'ban_user' | 'reinstate_user' | 'resolve_dispute' | 'redact_content'`
- `appeal_status`: `'open' | 'under_review' | 'upheld' | 'overturned'`
- `job_status`: `'pending' | 'processing' | 'sent' | 'failed' | 'dead'`

---

## 4. Schema Definition by Domain

### 4.1 Identity & Sessions

#### `users`
| Column | Type | Constraints / Notes |
| --- | --- | --- |
| `id` | `UUID` | PK |
| `email` | `CITEXT` | `NOT NULL UNIQUE` |
| `pending_email` | `CITEXT` | `NULL` (verified email-change target) |
| `password_hash` | `TEXT` | `NOT NULL` (Argon2id) |
| `display_name` | `VARCHAR(80)` | `NOT NULL` (public) |
| `phone` | `CHAR(10)` | `NULL CHECK (phone IS NULL OR phone ~ '^[6-9][0-9]{9}$')` (**private**) |
| `phone_verified` | `BOOLEAN` | `NOT NULL DEFAULT false` (format-only in MVP) |
| `default_community_id` | `UUID` | `NULL FK -> communities(id) ON DELETE SET NULL` |
| `bio` | `VARCHAR(300)` | `NULL` |
| `role` | `user_role` | `NOT NULL DEFAULT 'user'` |
| `status` | `user_status` | `NOT NULL DEFAULT 'active'` |
| `email_verified_at` | `TIMESTAMPTZ` | `NULL` |
| `restricted_until` | `TIMESTAMPTZ` | `NULL` (temporary posting/request cooldown) |
| `suspended_until` | `TIMESTAMPTZ` | `NULL` |
| `failed_login_count` | `SMALLINT` | `NOT NULL DEFAULT 0` |
| `locked_until` | `TIMESTAMPTZ` | `NULL` |
| `completed_borrows_count` | `INTEGER` | `NOT NULL DEFAULT 0 CHECK (>= 0)` |
| `mfa_secret_encrypted` | `TEXT` | `NULL` *(via `0004`: AES-256-GCM encrypted TOTP secret for staff accounts only)* |
| `mfa_enabled_at` | `TIMESTAMPTZ` | `NULL` *(via `0004`: mandatory for `super_admin` before `/admin/*` access)* |
| `mfa_recovery_codes_hash` | `TEXT[]` | `NULL` *(via `0004`: SHA-256 hashed one-time recovery codes)* |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |
| `deleted_at` | `TIMESTAMPTZ` | `NULL` |

Indexes: `UNIQUE (email)`, `(status) WHERE status <> 'active'`, `(default_community_id)`.

#### `sessions`
| Column | Type | Constraints / Notes |
| --- | --- | --- |
| `token_hash` | `CHAR(64)` | **PK** (SHA-256 of 32-byte CSPRNG cookie value) |
| `user_id` | `UUID` | `NOT NULL FK -> users(id) ON DELETE CASCADE` |
| `scope` | `session_scope` | `NOT NULL DEFAULT 'user'` *(via `0004`: `'user'` = `sh_session`, `'admin'` = `sh_admin_session` w/ 4 h idle / 12 h max TTL)* |
| `mfa_verified_at` | `TIMESTAMPTZ` | `NULL` *(via `0004`: required non-null for `super_admin` admin sessions)* |
| `user_agent` | `VARCHAR(256)` | `NULL` |
| `ip_hash` | `CHAR(64)` | `NULL` |
| `expires_at` | `TIMESTAMPTZ` | `NOT NULL` (14 d idle / 30 d max absolute) |
| `absolute_expires_at` | `TIMESTAMPTZ` | `NOT NULL` |
| `last_seen_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |
| `revoked_at` | `TIMESTAMPTZ` | `NULL` |
| `revocation_reason` | `VARCHAR(40)` | `NULL` (`logout | logout_all | rotated | password_reset | email_change | suspended | banned`) |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |

Indexes: `(user_id) WHERE revoked_at IS NULL`, `(expires_at)`.

#### `email_otps`
| Column | Type | Constraints / Notes |
| --- | --- | --- |
| `id` | `UUID` | PK |
| `user_id` | `UUID` | `NOT NULL FK -> users(id) ON DELETE CASCADE` |
| `purpose` | `otp_purpose` | `NOT NULL` |
| `target_email` | `CITEXT` | `NOT NULL` |
| `code_hash` | `CHAR(64)` | `NOT NULL` (HMAC-SHA256 w/ pepper + `user_id` + `purpose`) |
| `attempts` | `SMALLINT` | `NOT NULL DEFAULT 0` |
| `max_attempts` | `SMALLINT` | `NOT NULL DEFAULT 5` |
| `expires_at` | `TIMESTAMPTZ` | `NOT NULL` (created + 10 min) |
| `consumed_at` | `TIMESTAMPTZ` | `NULL` |
| `invalidated_at` | `TIMESTAMPTZ` | `NULL` |
| `requested_ip_hash` | `CHAR(64)` | `NULL` |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |

Indexes: `UNIQUE (user_id, purpose) WHERE consumed_at IS NULL AND invalidated_at IS NULL` (at most 1 active OTP per user+purpose), `(expires_at)`.

---

### 4.2 Catalog, Shared Listings & Normalized Detail Tables

#### `communities`
`id UUID PK`, `slug VARCHAR(80) UNIQUE NOT NULL`, `name VARCHAR(80) NOT NULL`, `city VARCHAR(60) NOT NULL`, `state VARCHAR(60) NOT NULL`, `pincode CHAR(6) NULL CHECK (pincode ~ '^[1-9][0-9]{5}$')`, `is_active BOOLEAN NOT NULL DEFAULT true`, `created_at TIMESTAMPTZ`.

#### `categories`
`id UUID PK`, `slug VARCHAR(60) UNIQUE NOT NULL`, `name VARCHAR(60) NOT NULL`, `allowed_kinds listing_kind[] NOT NULL`, `sort_order SMALLINT NOT NULL DEFAULT 0`, `is_active BOOLEAN NOT NULL DEFAULT true`.

#### `listings` (Core Shared Fields Only — Zero Kind-Specific Null Bloat!)
| Column | Type | Constraints / Notes |
| --- | --- | --- |
| `id` | `UUID` | PK |
| `short_id` | `VARCHAR(10)` | `NOT NULL UNIQUE` (immutable SEO URL key) |
| `slug` | `VARCHAR(120)` | `NOT NULL` (regenerates on title change; triggers `301`) |
| `owner_id` | `UUID` | `NOT NULL FK -> users(id) ON DELETE RESTRICT` |
| `community_id` | `UUID` | `NOT NULL FK -> communities(id) ON DELETE RESTRICT` |
| `category_id` | `UUID` | `NOT NULL FK -> categories(id) ON DELETE RESTRICT` |
| `kind` | `listing_kind` | `NOT NULL` (**immutable after create**) |
| `status` | `listing_status` | `NOT NULL DEFAULT 'active'` |
| `title` | `VARCHAR(120)` | `NOT NULL` |
| `description` | `TEXT` | `NOT NULL CHECK (char_length(description) BETWEEN 10 AND 4000)` |
| `approx_area` | `VARCHAR(80)` | `NULL` (non-sensitive landmark only — **never** full address) |
| `search_vector` | `TSVECTOR` | `GENERATED ALWAYS AS (setweight(to_tsvector('english', coalesce(title,'')), 'A') \|\| setweight(to_tsvector('english', coalesce(description,'')), 'B') \|\| setweight(to_tsvector('english', coalesce(approx_area,'')), 'C')) STORED` |
| `published_at` | `TIMESTAMPTZ` | `NULL` |
| `expires_at` | `TIMESTAMPTZ` | `NULL` (e.g., +90 d for `lost`/`found`/`wanted`) |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |
| `deleted_at` | `TIMESTAMPTZ` | `NULL` |

Unique composite target: **`UNIQUE (id, kind)`** (enables strict composite FKs from detail tables!).
Indexes:
- `GIN (search_vector) WHERE status = 'active' AND deleted_at IS NULL`
- `(status, community_id, kind, category_id, created_at DESC, id DESC) WHERE status = 'active' AND deleted_at IS NULL`
- `(owner_id, created_at DESC) WHERE deleted_at IS NULL`
- `(expires_at) WHERE status = 'active' AND expires_at IS NOT NULL`

#### Kind-Specific Detail Tables (Composite FK `(listing_id, kind) -> listings(id, kind) ON DELETE CASCADE`)

- **`lend_details`**: `listing_id UUID PK`, `kind listing_kind NOT NULL DEFAULT 'lend' CHECK (kind = 'lend')`, `condition item_condition NOT NULL`, `rent_per_day_paise BIGINT NOT NULL CHECK (>= 0)` (`0` = free lending), `deposit_paise BIGINT NOT NULL DEFAULT 0 CHECK (>= 0)`, `min_borrow_days SMALLINT NOT NULL DEFAULT 1 CHECK (>= 1)`, `max_borrow_days SMALLINT NOT NULL DEFAULT 30 CHECK (max_borrow_days >= min_borrow_days)`, `availability_notes VARCHAR(300) NULL`.
  - Index: `(rent_per_day_paise)` for price filtering & sorting.
- **`sell_details`**: `listing_id UUID PK`, `kind listing_kind NOT NULL DEFAULT 'sell' CHECK (kind = 'sell')`, `condition item_condition NOT NULL`, `price_paise BIGINT NOT NULL CHECK (>= 0)` (`0` = free giveaway), `is_negotiable BOOLEAN NOT NULL DEFAULT false`.
  - Index: `(price_paise)`.
- **`lost_found_details`**: `listing_id UUID PK`, `kind listing_kind NOT NULL CHECK (kind IN ('lost', 'found'))`, `event_date DATE NOT NULL`, `claim_prompt VARCHAR(240) NULL` (public verification question; **answers live strictly in `lost_found_claims`**).
- **`wanted_details`**: `listing_id UUID PK`, `kind listing_kind NOT NULL DEFAULT 'wanted' CHECK (kind = 'wanted')`, `max_budget_paise BIGINT NULL CHECK (max_budget_paise IS NULL OR max_budget_paise >= 0)`, `needed_by_date DATE NULL`, `is_negotiable BOOLEAN NOT NULL DEFAULT false`.

*(Note: Listing creation inserts into `listings` + the matching detail table inside ONE transaction, guaranteeing zero orphaned base rows.)*

---

### 4.3 Uploads Infrastructure (`listing_images`)

| Column | Type | Constraints / Notes |
| --- | --- | --- |
| `id` | `UUID` | PK |
| `listing_id` | `UUID` | `NOT NULL FK -> listings(id) ON DELETE CASCADE` |
| `uploaded_by` | `UUID` | `NOT NULL FK -> users(id) ON DELETE RESTRICT` |
| `status` | `upload_status` | `NOT NULL DEFAULT 'initiated'` (`initiated -> uploaded -> processing -> ready | rejected | deleted`) |
| `declared_mime` | `VARCHAR(30)` | `NOT NULL CHECK (declared_mime IN ('image/jpeg','image/png','image/webp'))` |
| `declared_bytes` | `INTEGER` | `NOT NULL CHECK (declared_bytes BETWEEN 1 AND 5242880)` (max 5 MB) |
| `temp_object_key` | `VARCHAR(220)` | `NOT NULL UNIQUE` (**private quarantine bucket key**) |
| `approved_object_key` | `VARCHAR(220)` | `NULL UNIQUE` (**public bucket key; NULL until verified!**) |
| `detected_mime` | `VARCHAR(30)` | `NULL` (verified via magic bytes) |
| `actual_bytes` | `INTEGER` | `NULL CHECK (actual_bytes IS NULL OR actual_bytes BETWEEN 1 AND 5242880)` |
| `sha256_checksum` | `CHAR(64)` | `NULL` |
| `width` / `height` | `SMALLINT` | `NULL CHECK (width IS NULL OR width BETWEEN 1 AND 4096)` (pixel cap!) |
| `exif_stripped` | `BOOLEAN` | `NOT NULL DEFAULT false` |
| `rejection_reason` | `VARCHAR(120)` | `NULL` |
| `sort_order` | `SMALLINT` | `NOT NULL DEFAULT 0` |
| `verified_at` | `TIMESTAMPTZ` | `NULL` |
| `cleanup_after` | `TIMESTAMPTZ` | `NULL` (set +24 h on `initiated`, immediate on `rejected`/`deleted`) |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |

Constraint: `CHECK (status <> 'ready' OR (approved_object_key IS NOT NULL AND exif_stripped = true AND verified_at IS NOT NULL))`. Max **5 non-rejected/non-deleted images per listing** enforced transactionally under row lock on `listings`.
Index: `(listing_id, sort_order) WHERE status = 'ready'`, `(cleanup_after) WHERE status IN ('initiated','uploaded','rejected','deleted')`.

---

### 4.4 Borrowing & Transactions

#### Pending-Request Reservation Policy (Explicit)
- **`pending` requests do NOT reserve or block calendar dates.**
  - *Reasoning:* Prevents griefing/denial-of-lending where a bad actor or indecisive user locks an owner's item for free without confirmation.
  - Multiple users may have competing `pending` requests for overlapping dates.
  - **On approval (inside one transaction):** DB `EXCLUDE USING gist` guarantees zero overlap against active bookings (`approved`, `handover_pending`, `active`, `return_pending`, `disputed`). Competing overlapping `pending` requests are **auto-rejected** with `decision_note = 'Selected dates were approved for another borrower'` and notified via outbox *(provisional default — flagged in final report if owner prefers leaving them open)*.

#### Booking Boundary Convention (Half-Open `[start_date, end_date)`)
- **`booking_range DATERANGE GENERATED ALWAYS AS (daterange(start_date, end_date, '[)')) STORED`** with **`CHECK (end_date > start_date)`**.
- `start_date` is inclusive (pickup day); `end_date` is exclusive (return morning/cutoff day). Minimum booking = 1 day.
- **Back-to-back bookings WORK:** `[2027-01-10, 2027-01-12)` and `[2027-01-12, 2027-01-15)` do **not** overlap (`&&` returns `false`), whereas `[2027-01-10, 2027-01-13)` and `[2027-01-12, 2027-01-15)` collide (`23P01` → `409 BOOKING_CONFLICT`).

#### `borrow_requests`
| Column | Type | Constraints / Notes |
| --- | --- | --- |
| `id` | `UUID` | PK |
| `listing_id` | `UUID` | `NOT NULL FK -> listings(id) ON DELETE RESTRICT` |
| `owner_id` | `UUID` | `NOT NULL FK -> users(id) ON DELETE RESTRICT` |
| `borrower_id` | `UUID` | `NOT NULL FK -> users(id) ON DELETE RESTRICT` |
| `start_date` | `DATE` | `NOT NULL` |
| `end_date` | `DATE` | `NOT NULL CHECK (end_date > start_date)` |
| `booking_range` | `DATERANGE` | `GENERATED ALWAYS AS (daterange(start_date, end_date, '[)')) STORED` |
| `status` | `borrow_status` | `NOT NULL DEFAULT 'pending'` |
| `message` | `VARCHAR(500)` | `NULL` |
| `agreed_rent_paise` | `BIGINT` | `NOT NULL CHECK (>= 0)` (snapshot; **cash record only**) |
| `agreed_deposit_paise` | `BIGINT` | `NOT NULL CHECK (>= 0)` (snapshot; **cash record only**) |
| `decision_note` | `VARCHAR(300)` | `NULL` |
| `decided_at` | `TIMESTAMPTZ` | `NULL` |
| `handover_owner_confirmed_at` | `TIMESTAMPTZ` | `NULL` |
| `handover_borrower_confirmed_at` | `TIMESTAMPTZ` | `NULL` |
| `cash_received_owner_confirmed_at` | `TIMESTAMPTZ` | `NULL` (direct cash confirmation only) |
| `return_owner_confirmed_at` | `TIMESTAMPTZ` | `NULL` |
| `return_borrower_confirmed_at` | `TIMESTAMPTZ` | `NULL` |
| `deposit_returned_owner_confirmed_at` | `TIMESTAMPTZ` | `NULL` |
| `deposit_returned_borrower_confirmed_at` | `TIMESTAMPTZ` | `NULL` |
| `state_deadline_at` | `TIMESTAMPTZ` | `NULL` (drives timeout/escalation sweeps!) |
| `completed_at` | `TIMESTAMPTZ` | `NULL` |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |

**Critical Constraints:**
- `CHECK (owner_id <> borrower_id)`
- **Conflict Exclusion Constraint:**
  ```sql
  ALTER TABLE borrow_requests
    ADD CONSTRAINT borrow_no_overlap
    EXCLUDE USING gist (listing_id WITH =, booking_range WITH &&)
    WHERE (status IN ('approved', 'handover_pending', 'active', 'return_pending', 'disputed'));
  ```
- Partial unique (anti-spam): `UNIQUE (listing_id, borrower_id, start_date, end_date) WHERE status = 'pending'`.
- Indexes: `(borrower_id, status, created_at DESC)`, `(owner_id, status, created_at DESC)`, `(state_deadline_at) WHERE state_deadline_at IS NOT NULL AND status IN ('pending','approved','handover_pending','active','return_pending')`.

#### Explicit 9-State Transition Matrix

| From | To | Authorized Actor | Guard / Effect | Timeout Policy (Provisional) |
| --- | --- | --- | --- | --- |
| `pending` | `approved` | Owner | Listing active; GiST check passes; auto-reject competing pending overlaps; create active `contact_access_grants` (both ways); set `state_deadline_at = start_date + 1d` | — |
| `pending` | `rejected` | Owner | Optional `decision_note` | — |
| `pending` | `cancelled` | Borrower or System | Frees nothing (was not reserved) | Auto-cancel after **48 h** or when `start_date` passes |
| `approved` | `handover_pending` | Owner or Borrower | First party confirms handover (sets own timestamp); `state_deadline_at = now() + 48h` | If still `approved` at `start_date + 1d` → auto-cancel & expire grant |
| `approved` | `cancelled` | Owner or Borrower | Frees slot immediately; expires contact grant (keeps 7 d? Default: expire in 24 h) | — |
| `approved` | `disputed` | Owner, Borrower, Mod | Creates `reports` row; freezes slot & contact grant | — |
| `handover_pending` | `active` | Other party | Second party confirms handover → **both confirmed**; `state_deadline_at = end_date + 1d` | Reminder at **24 h**; auto-escalate to `disputed` at **48 h** |
| `handover_pending` | `cancelled` | Blocked (escalate to `disputed`) | Unilateral cancel is disallowed once one party claims handover — escalate to `disputed` for moderator review | — |
| `handover_pending` | `disputed` | Owner, Borrower, Mod, System | Creates `reports` row; freezes slot | — |
| `active` | `return_pending` | Owner or Borrower | First party confirms return; `state_deadline_at = now() + 5d` | Overdue reminder at `end_date + 1d` (never auto-completes!) |
| `active` | `disputed` | Owner, Borrower, Mod | Freezes slot & contact grant | — |
| `return_pending` | `completed` | Other party | Second party confirms return → **both confirmed**; frees slot; increments `completed_borrows_count` on both users; sets contact grant expiry = `now() + 7 days` | Reminder at **48 h**; auto-escalate to `disputed` at **5 d** |
| `return_pending` | `disputed` | Owner, Borrower, Mod, System | Freezes slot | — |
| `disputed` | `completed` \| `cancelled` | **Moderator / Admin only** | Frees slot; resolves linked report; writes `moderation_actions` + `audit_events`; sets contact grant expiry = `now() + 7 days` (or revoke immediately if abusive) | Manual review SLA |

*(Every transition validates inside `BEGIN ... SELECT ... FOR UPDATE ... UPDATE ... INSERT borrow_events ... INSERT audit_events ... INSERT notification_jobs ... COMMIT`!)*

#### `borrow_events` (Append-Only Event History)
`id UUID PK`, `borrow_request_id UUID NOT NULL FK -> borrow_requests(id) ON DELETE RESTRICT`, `actor_id UUID NULL FK -> users(id) ON DELETE SET NULL`, `actor_role user_role NULL`, `from_status borrow_status NULL`, `to_status borrow_status NOT NULL`, `event_type VARCHAR(50) NOT NULL` (`created`, `approved`, `handover_confirmed`, `cash_confirmed`, `return_confirmed`, `disputed`, `timeout_cancelled`, `resolved`), `note VARCHAR(400) NULL`, `metadata JSONB NOT NULL DEFAULT '{}'`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`.
*(Protected by DB trigger blocking `UPDATE`/`DELETE`.)*

---

### 4.5 Interactions & Contact Access Privacy

#### `listing_enquiries` (Buy/Sell & Wanted Responses)
`id UUID PK`, `listing_id UUID FK`, `owner_id UUID FK`, `sender_id UUID FK`, `message VARCHAR(1000) NOT NULL`, `offered_price_paise BIGINT NULL CHECK (>= 0)`, `status enquiry_status NOT NULL DEFAULT 'open'`, `owner_reply VARCHAR(1000) NULL`, `created_at`, `updated_at`.
Constraints: `CHECK (owner_id <> sender_id)`, partial unique `(listing_id, sender_id) WHERE status IN ('open','responded','contact_shared')`.

#### `lost_found_claims` (Strictly Private)
`id UUID PK`, `listing_id UUID FK`, `listing_owner_id UUID FK`, `claimant_id UUID FK`, `proof_details TEXT NOT NULL CHECK (char_length(proof_details) BETWEEN 10 AND 1500)`, `status claim_status NOT NULL DEFAULT 'pending'`, `reviewer_note VARCHAR(300) NULL`, `reviewed_by UUID NULL FK`, `reviewed_at TIMESTAMPTZ NULL`, `created_at`, `updated_at`.
Constraints: `CHECK (listing_owner_id <> claimant_id)`, partial unique `(listing_id, claimant_id) WHERE status = 'pending'`.
*Privacy:* `proof_details` redacted to `'[redacted]'` 90 days post-resolution (unless `disputed`). Never included in public APIs, logs, or emails!

#### `contact_access_grants` (Dedicated Contact-Access Permission Model!)
| Column | Type | Constraints / Notes |
| --- | --- | --- |
| `id` | `UUID` | PK |
| `context_type` | `contact_context_type` | `NOT NULL` (`borrow_request | enquiry | lost_found_claim`) |
| `context_id` | `UUID` | `NOT NULL` |
| `grantor_id` | `UUID` | `NOT NULL FK -> users(id) ON DELETE RESTRICT` (whose contact is revealed) |
| `grantee_id` | `UUID` | `NOT NULL FK -> users(id) ON DELETE RESTRICT` (who may view it) |
| `status` | `contact_grant_status` | `NOT NULL DEFAULT 'requested'` |
| `granted_by` | `UUID` | `NULL FK -> users(id) ON DELETE SET NULL` |
| `granted_at` | `TIMESTAMPTZ` | `NULL` |
| `expires_at` | `TIMESTAMPTZ` | `NULL` (e.g., `now() + 7 days` post-completion or 14 days for enquiry share) |
| `revoked_by` | `UUID` | `NULL FK -> users(id) ON DELETE SET NULL` |
| `revoked_at` | `TIMESTAMPTZ` | `NULL` |
| `revocation_reason` | `VARCHAR(160)` | `NULL` |
| `access_count` | `INTEGER` | `NOT NULL DEFAULT 0` |
| `last_accessed_at` | `TIMESTAMPTZ` | `NULL` |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |

Constraints: `CHECK (grantor_id <> grantee_id)`, `UNIQUE (context_type, context_id, grantor_id, grantee_id)`.
Indexes: `(grantee_id, status) WHERE status = 'active'`, `(expires_at) WHERE status = 'active'`.
*Every read* via `GET /api/v1/contacts/:grantId` checks `grantee_id = auth.userId AND status = 'active' AND (expires_at IS NULL OR expires_at > now())` + grantor not banned (unless active dispute for mod), increments `access_count`, sets `last_accessed_at`, and appends `contact.accessed` to `audit_events`!

---

### 4.6 Moderation, Appeals & Immutable Audit

- **`reports`**: `id UUID PK`, `reporter_id UUID FK`, `target_type target_type NOT NULL`, `target_id UUID NOT NULL`, `reason report_reason NOT NULL`, `priority report_priority NOT NULL DEFAULT 'medium'` *(via `0004`)*, `details VARCHAR(1500) NULL`, `evidence_metadata JSONB NOT NULL DEFAULT '[]'` (sanitized internal refs/timestamps, never untrusted HTML), `status report_status NOT NULL DEFAULT 'open'`, `assigned_moderator_id UUID NULL FK`, `resolved_by UUID NULL FK`, `resolution_note VARCHAR(500) NULL`, `resolved_at TIMESTAMPTZ NULL`, `created_at`, `updated_at`.
  - Partial unique: `UNIQUE (reporter_id, target_type, target_id) WHERE status IN ('open','assigned','reviewing')`.
  - Priority queue index (`0004`): `(priority DESC, created_at ASC) WHERE status IN ('open','assigned','reviewing')`.
- **`moderation_actions`** (append-only via trigger): `id UUID PK`, `moderator_id UUID FK`, `target_type`, `target_id`, `action moderation_action_type NOT NULL`, `reason VARCHAR(500) NOT NULL`, `related_report_id UUID NULL FK`, `expires_at TIMESTAMPTZ NULL` (for restrictions/suspensions), `created_at`.
- **`appeals`**: `id UUID PK`, `moderation_action_id UUID NOT NULL FK -> moderation_actions(id) ON DELETE RESTRICT`, `appellant_id UUID NOT NULL FK -> users(id) ON DELETE RESTRICT`, `reason VARCHAR(1500) NOT NULL`, `status appeal_status NOT NULL DEFAULT 'open'`, `reviewed_by UUID NULL FK`, `decision_note VARCHAR(500) NULL`, `decided_at TIMESTAMPTZ NULL`, `created_at`, `updated_at`.
  - Partial unique: `UNIQUE (moderation_action_id, appellant_id) WHERE status IN ('open','under_review')` (one open appeal per action).
- **`audit_events`** (append-only via trigger): `id UUID PK`, `actor_id UUID NULL FK`, `actor_role user_role NULL`, `action VARCHAR(80) NOT NULL`, `entity_type VARCHAR(40) NOT NULL`, `entity_id UUID NULL`, `metadata JSONB NOT NULL DEFAULT '{}'` (strictly PII-free!), `ip_hash CHAR(64) NULL`, `request_id VARCHAR(64) NULL`, `created_at`.
  - Indexes: `(entity_type, entity_id, created_at DESC)`, `(actor_id, created_at DESC)`, `(created_at DESC)`.

---

### 4.7 Infrastructure Tables

- **`notification_jobs` (Transactional Outbox)**: `id UUID PK`, `event_id UUID NOT NULL UNIQUE DEFAULT gen_random_uuid()`, `user_id UUID NULL FK`, `recipient_email CITEXT NOT NULL`, `template VARCHAR(60) NOT NULL`, `payload JSONB NOT NULL` (OTP redacted immediately once `sent`/expired), `dedupe_key VARCHAR(160) NULL UNIQUE`, `status job_status NOT NULL DEFAULT 'pending'`, `provider_used VARCHAR(20) NULL`, `attempts SMALLINT NOT NULL DEFAULT 0`, `max_attempts SMALLINT NOT NULL DEFAULT 5`, `next_run_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `locked_at TIMESTAMPTZ NULL`, `last_error VARCHAR(400) NULL`, `sent_at TIMESTAMPTZ NULL`, `created_at`.
  - Index: `(next_run_at) WHERE status IN ('pending','failed')`, `(status, created_at) WHERE status = 'dead'`.
- **`idempotency_keys`**: PK `(user_id, key, method, path)`, `request_hash CHAR(64) NOT NULL`, `response_status SMALLINT NULL`, `response_body JSONB NULL`, `expires_at TIMESTAMPTZ NOT NULL`, `created_at`.
- **`security_counters`**: PK `(scope, key_hash, window_start)`, `count INTEGER NOT NULL DEFAULT 1`, `expires_at TIMESTAMPTZ NOT NULL`.
- **`platform_settings`** *(via `0004_admin_rbac_and_settings.sql`)*: `key VARCHAR(80) PK`, `value JSONB NOT NULL`, `description VARCHAR(200) NOT NULL`, `updated_by UUID NULL FK -> users(id) ON DELETE SET NULL`, `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`. Seeded defaults: `max_listings_per_user_day`, `max_images_per_listing`, `max_claims_per_user_day`, `max_reports_per_user_day`, `borrow_pending_timeout_hours`, `maintenance_mode`, `registrations_enabled`. Every update writes an `audit_events` row (`settings.updated`).

### Incremental Migration Plan (`0004_admin_rbac_and_settings.sql` — Phase 5)
- **Zero duplicate tables:** Reuses `users`, `sessions`, `reports`, `moderation_actions`, `appeals`, `audit_events`, `categories`, and `communities`. Only adds 1 tiny table (`platform_settings`).
- **Backward compatible:** All existing rows in `sessions` default to `scope = 'user'`; existing `reports` default to `priority = 'medium'`; existing user MFA columns stay `NULL`. Zero impact on completed Phases 0–3.
- **Rollback:** Safe forward-only migration on Postgres enums (`support`/`super_admin` values are harmless if unused); drop `platform_settings` & added columns via compensating SQL only if reverting Phase 5 before launch.

---

## 5. Immutability Triggers & Retention

- **Append-only trigger** (`BEFORE UPDATE OR DELETE ON audit_events / moderation_actions / borrow_events`): raises exception `'table is append-only'` so even app-code bugs cannot mutate or erase audit history.
- **Retention schedule (cleanup sweep inside worker):**
  - `email_otps`: delete 24 h past `expires_at`
  - `sessions`: delete 7 d past `expires_at`/`revoked_at`
  - `idempotency_keys` & `security_counters`: delete immediately past `expires_at`
  - `notification_jobs`: scrub OTP codes on `sent`/expire; delete non-dead sent jobs > 30 d
  - `listing_images` (`initiated`/`uploaded`/`rejected`/`deleted`): delete R2 object + row past `cleanup_after`
  - `lost_found_claims.proof_details`: redact to `'[redacted]'` 90 d post-resolution (unless `disputed`)
  - `contact_access_grants`: transition `active -> expired` once `expires_at <= now()`
  - `audit_events` / `moderation_actions` / `borrow_events`: retain 2 years (PII-free)
