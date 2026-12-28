-- 0001_identity_and_catalog.sql
-- Identity, sessions, OTPs, communities, categories, shared listings,
-- normalized kind-specific detail tables (composite FKs), and upload records.

CREATE TABLE communities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug VARCHAR(80) NOT NULL UNIQUE,
  name VARCHAR(80) NOT NULL,
  city VARCHAR(60) NOT NULL,
  state VARCHAR(60) NOT NULL,
  pincode CHAR(6) NULL CHECK (pincode IS NULL OR pincode ~ '^[1-9][0-9]{5}$'),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug VARCHAR(60) NOT NULL UNIQUE,
  name VARCHAR(60) NOT NULL,
  allowed_kinds listing_kind[] NOT NULL,
  sort_order SMALLINT NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT true
);

CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email CITEXT NOT NULL UNIQUE,
  pending_email CITEXT NULL,
  password_hash TEXT NOT NULL,
  display_name VARCHAR(80) NOT NULL,
  phone CHAR(10) NULL CHECK (phone IS NULL OR phone ~ '^[6-9][0-9]{9}$'),
  phone_verified BOOLEAN NOT NULL DEFAULT false CHECK (phone_verified = false),
  default_community_id UUID NULL REFERENCES communities(id) ON DELETE SET NULL,
  bio VARCHAR(300) NULL,
  role user_role NOT NULL DEFAULT 'user',
  status user_status NOT NULL DEFAULT 'active',
  email_verified_at TIMESTAMPTZ NULL,
  restricted_until TIMESTAMPTZ NULL,
  suspended_until TIMESTAMPTZ NULL,
  failed_login_count SMALLINT NOT NULL DEFAULT 0 CHECK (failed_login_count >= 0),
  locked_until TIMESTAMPTZ NULL,
  completed_borrows_count INTEGER NOT NULL DEFAULT 0 CHECK (completed_borrows_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ NULL
);

CREATE TABLE sessions (
  token_hash CHAR(64) PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_agent VARCHAR(256) NULL,
  ip_hash CHAR(64) NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  absolute_expires_at TIMESTAMPTZ NOT NULL,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ NULL,
  revocation_reason VARCHAR(40) NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE email_otps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose otp_purpose NOT NULL,
  target_email CITEXT NOT NULL,
  code_hash CHAR(64) NOT NULL,
  attempts SMALLINT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts SMALLINT NOT NULL DEFAULT 5 CHECK (max_attempts > 0),
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ NULL,
  invalidated_at TIMESTAMPTZ NULL,
  requested_ip_hash CHAR(64) NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE listings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  short_id VARCHAR(10) NOT NULL UNIQUE,
  slug VARCHAR(120) NOT NULL,
  owner_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  community_id UUID NOT NULL REFERENCES communities(id) ON DELETE RESTRICT,
  category_id UUID NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
  kind listing_kind NOT NULL,
  status listing_status NOT NULL DEFAULT 'active',
  title VARCHAR(120) NOT NULL,
  description TEXT NOT NULL CHECK (char_length(description) BETWEEN 10 AND 4000),
  approx_area VARCHAR(80) NULL,
  search_vector TSVECTOR GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(description, '')), 'B') ||
    setweight(to_tsvector('english', coalesce(approx_area, '')), 'C')
  ) STORED,
  published_at TIMESTAMPTZ NULL,
  expires_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ NULL,
  CONSTRAINT listings_id_kind_unique UNIQUE (id, kind)
);

CREATE TABLE lend_details (
  listing_id UUID PRIMARY KEY,
  kind listing_kind NOT NULL DEFAULT 'lend' CHECK (kind = 'lend'),
  condition item_condition NOT NULL,
  rent_per_day_paise BIGINT NOT NULL CHECK (rent_per_day_paise >= 0),
  deposit_paise BIGINT NOT NULL DEFAULT 0 CHECK (deposit_paise >= 0),
  min_borrow_days SMALLINT NOT NULL DEFAULT 1 CHECK (min_borrow_days >= 1),
  max_borrow_days SMALLINT NOT NULL DEFAULT 30 CHECK (max_borrow_days >= min_borrow_days),
  availability_notes VARCHAR(300) NULL,
  CONSTRAINT lend_details_listing_fk
    FOREIGN KEY (listing_id, kind) REFERENCES listings(id, kind) ON DELETE CASCADE
);

CREATE TABLE sell_details (
  listing_id UUID PRIMARY KEY,
  kind listing_kind NOT NULL DEFAULT 'sell' CHECK (kind = 'sell'),
  condition item_condition NOT NULL,
  price_paise BIGINT NOT NULL CHECK (price_paise >= 0),
  is_negotiable BOOLEAN NOT NULL DEFAULT false,
  CONSTRAINT sell_details_listing_fk
    FOREIGN KEY (listing_id, kind) REFERENCES listings(id, kind) ON DELETE CASCADE
);

CREATE TABLE lost_found_details (
  listing_id UUID PRIMARY KEY,
  kind listing_kind NOT NULL CHECK (kind IN ('lost', 'found')),
  event_date DATE NOT NULL,
  claim_prompt VARCHAR(240) NULL,
  CONSTRAINT lost_found_details_listing_fk
    FOREIGN KEY (listing_id, kind) REFERENCES listings(id, kind) ON DELETE CASCADE
);

CREATE TABLE wanted_details (
  listing_id UUID PRIMARY KEY,
  kind listing_kind NOT NULL DEFAULT 'wanted' CHECK (kind = 'wanted'),
  max_budget_paise BIGINT NULL CHECK (max_budget_paise IS NULL OR max_budget_paise >= 0),
  needed_by_date DATE NULL,
  is_negotiable BOOLEAN NOT NULL DEFAULT false,
  CONSTRAINT wanted_details_listing_fk
    FOREIGN KEY (listing_id, kind) REFERENCES listings(id, kind) ON DELETE CASCADE
);

CREATE TABLE listing_images (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  listing_id UUID NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  uploaded_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  status upload_status NOT NULL DEFAULT 'initiated',
  declared_mime VARCHAR(30) NOT NULL CHECK (declared_mime IN ('image/jpeg', 'image/png', 'image/webp')),
  declared_bytes INTEGER NOT NULL CHECK (declared_bytes BETWEEN 1 AND 5242880),
  temp_object_key VARCHAR(220) NOT NULL UNIQUE,
  approved_object_key VARCHAR(220) NULL UNIQUE,
  detected_mime VARCHAR(30) NULL CHECK (detected_mime IS NULL OR detected_mime IN ('image/jpeg', 'image/png', 'image/webp')),
  actual_bytes INTEGER NULL CHECK (actual_bytes IS NULL OR actual_bytes BETWEEN 1 AND 5242880),
  sha256_checksum CHAR(64) NULL,
  width SMALLINT NULL CHECK (width IS NULL OR width BETWEEN 1 AND 4096),
  height SMALLINT NULL CHECK (height IS NULL OR height BETWEEN 1 AND 4096),
  exif_stripped BOOLEAN NOT NULL DEFAULT false,
  rejection_reason VARCHAR(120) NULL,
  sort_order SMALLINT NOT NULL DEFAULT 0,
  verified_at TIMESTAMPTZ NULL,
  cleanup_after TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT listing_images_ready_check CHECK (
    status <> 'ready' OR (
      approved_object_key IS NOT NULL AND
      exif_stripped = true AND
      verified_at IS NOT NULL
    )
  )
);
