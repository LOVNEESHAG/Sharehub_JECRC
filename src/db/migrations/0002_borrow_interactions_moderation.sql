-- 0002_borrow_interactions_moderation.sql
-- Borrow & Lend 9-state engine with half-open [start, end) GiST exclusion,
-- append-only borrow events, enquiries, Lost & Found claims, contact grants,
-- reports, moderation actions, appeals, and immutable audit events.

CREATE TABLE borrow_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  listing_id UUID NOT NULL REFERENCES listings(id) ON DELETE RESTRICT,
  owner_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  borrower_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL CHECK (end_date > start_date),
  booking_range DATERANGE GENERATED ALWAYS AS (daterange(start_date, end_date, '[)')) STORED,
  status borrow_status NOT NULL DEFAULT 'pending',
  message VARCHAR(500) NULL,
  agreed_rent_paise BIGINT NOT NULL CHECK (agreed_rent_paise >= 0),
  agreed_deposit_paise BIGINT NOT NULL CHECK (agreed_deposit_paise >= 0),
  decision_note VARCHAR(300) NULL,
  decided_at TIMESTAMPTZ NULL,
  handover_owner_confirmed_at TIMESTAMPTZ NULL,
  handover_borrower_confirmed_at TIMESTAMPTZ NULL,
  cash_received_owner_confirmed_at TIMESTAMPTZ NULL,
  return_owner_confirmed_at TIMESTAMPTZ NULL,
  return_borrower_confirmed_at TIMESTAMPTZ NULL,
  deposit_returned_owner_confirmed_at TIMESTAMPTZ NULL,
  deposit_returned_borrower_confirmed_at TIMESTAMPTZ NULL,
  state_deadline_at TIMESTAMPTZ NULL,
  completed_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT borrow_no_self CHECK (owner_id <> borrower_id),
  CONSTRAINT borrow_no_overlap
    EXCLUDE USING gist (
      listing_id WITH =,
      booking_range WITH &&
    )
    WHERE (status IN ('approved', 'handover_pending', 'active', 'return_pending', 'disputed'))
);

CREATE TABLE borrow_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  borrow_request_id UUID NOT NULL REFERENCES borrow_requests(id) ON DELETE RESTRICT,
  actor_id UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  actor_role user_role NULL,
  from_status borrow_status NULL,
  to_status borrow_status NOT NULL,
  event_type VARCHAR(50) NOT NULL,
  note VARCHAR(400) NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE listing_enquiries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  listing_id UUID NOT NULL REFERENCES listings(id) ON DELETE RESTRICT,
  owner_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  sender_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  message VARCHAR(1000) NOT NULL,
  offered_price_paise BIGINT NULL CHECK (offered_price_paise IS NULL OR offered_price_paise >= 0),
  status enquiry_status NOT NULL DEFAULT 'open',
  owner_reply VARCHAR(1000) NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT enquiry_no_self CHECK (owner_id <> sender_id)
);

CREATE TABLE lost_found_claims (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  listing_id UUID NOT NULL REFERENCES listings(id) ON DELETE RESTRICT,
  listing_owner_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  claimant_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  proof_details TEXT NOT NULL CHECK (char_length(proof_details) BETWEEN 10 AND 1500),
  status claim_status NOT NULL DEFAULT 'pending',
  reviewer_note VARCHAR(300) NULL,
  reviewed_by UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT claim_no_self CHECK (listing_owner_id <> claimant_id)
);

CREATE TABLE contact_access_grants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  context_type contact_context_type NOT NULL,
  context_id UUID NOT NULL,
  grantor_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  grantee_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  status contact_grant_status NOT NULL DEFAULT 'requested',
  granted_by UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  granted_at TIMESTAMPTZ NULL,
  expires_at TIMESTAMPTZ NULL,
  revoked_by UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  revoked_at TIMESTAMPTZ NULL,
  revocation_reason VARCHAR(160) NULL,
  access_count INTEGER NOT NULL DEFAULT 0 CHECK (access_count >= 0),
  last_accessed_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT contact_grant_no_self CHECK (grantor_id <> grantee_id),
  CONSTRAINT contact_grant_unique UNIQUE (context_type, context_id, grantor_id, grantee_id)
);

CREATE TABLE reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  target_type target_type NOT NULL,
  target_id UUID NOT NULL,
  reason report_reason NOT NULL,
  details VARCHAR(1500) NULL,
  evidence_metadata JSONB NOT NULL DEFAULT '[]'::jsonb,
  status report_status NOT NULL DEFAULT 'open',
  assigned_moderator_id UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  resolved_by UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  resolution_note VARCHAR(500) NULL,
  resolved_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE moderation_actions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  moderator_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  target_type target_type NOT NULL,
  target_id UUID NOT NULL,
  action moderation_action_type NOT NULL,
  reason VARCHAR(500) NOT NULL,
  related_report_id UUID NULL REFERENCES reports(id) ON DELETE SET NULL,
  expires_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE appeals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  moderation_action_id UUID NOT NULL REFERENCES moderation_actions(id) ON DELETE RESTRICT,
  appellant_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  reason VARCHAR(1500) NOT NULL,
  status appeal_status NOT NULL DEFAULT 'open',
  reviewed_by UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  decision_note VARCHAR(500) NULL,
  decided_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE audit_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  actor_role user_role NULL,
  action VARCHAR(80) NOT NULL,
  entity_type VARCHAR(40) NOT NULL,
  entity_id UUID NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip_hash CHAR(64) NULL,
  request_id VARCHAR(64) NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
