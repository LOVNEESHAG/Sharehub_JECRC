-- 0003_infra_triggers_and_indexes.sql
-- Infrastructure tables (outbox, idempotency, DB rate counters),
-- updated_at triggers, append-only immutability triggers, and indexes.

CREATE TABLE notification_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id UUID NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  user_id UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  recipient_email CITEXT NOT NULL,
  template VARCHAR(60) NOT NULL,
  payload JSONB NOT NULL,
  dedupe_key VARCHAR(160) NULL UNIQUE,
  status job_status NOT NULL DEFAULT 'pending',
  provider_used VARCHAR(20) NULL,
  attempts SMALLINT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts SMALLINT NOT NULL DEFAULT 5 CHECK (max_attempts > 0),
  next_run_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_at TIMESTAMPTZ NULL,
  last_error VARCHAR(400) NULL,
  sent_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE idempotency_keys (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key VARCHAR(64) NOT NULL,
  method VARCHAR(10) NOT NULL,
  path VARCHAR(160) NOT NULL,
  request_hash CHAR(64) NOT NULL,
  response_status SMALLINT NULL,
  response_body JSONB NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key, method, path)
);

CREATE TABLE security_counters (
  scope VARCHAR(40) NOT NULL,
  key_hash CHAR(64) NOT NULL,
  window_start TIMESTAMPTZ NOT NULL,
  count INTEGER NOT NULL DEFAULT 1 CHECK (count >= 0),
  expires_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (scope, key_hash, window_start)
);

-- updated_at trigger
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_users_updated_at BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_listings_updated_at BEFORE UPDATE ON listings FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_listing_images_updated_at BEFORE UPDATE ON listing_images FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_borrow_requests_updated_at BEFORE UPDATE ON borrow_requests FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_listing_enquiries_updated_at BEFORE UPDATE ON listing_enquiries FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_lost_found_claims_updated_at BEFORE UPDATE ON lost_found_claims FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_contact_access_grants_updated_at BEFORE UPDATE ON contact_access_grants FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_reports_updated_at BEFORE UPDATE ON reports FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_appeals_updated_at BEFORE UPDATE ON appeals FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Append-only immutability trigger for audit, moderation, and borrow event logs
CREATE OR REPLACE FUNCTION prevent_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'Table % is append-only and cannot be modified or deleted', TG_TABLE_NAME
    USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_audit_events_immutable
  BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION prevent_mutation();

CREATE TRIGGER trg_moderation_actions_immutable
  BEFORE UPDATE OR DELETE ON moderation_actions
  FOR EACH ROW EXECUTE FUNCTION prevent_mutation();

CREATE TRIGGER trg_borrow_events_immutable
  BEFORE UPDATE OR DELETE ON borrow_events
  FOR EACH ROW EXECUTE FUNCTION prevent_mutation();

-- Partial unique & lookup indexes
CREATE INDEX idx_communities_city_name ON communities (city, name);

CREATE INDEX idx_users_non_active_status ON users (status) WHERE status <> 'active';
CREATE INDEX idx_users_default_community ON users (default_community_id);

CREATE INDEX idx_sessions_user_active ON sessions (user_id) WHERE revoked_at IS NULL;
CREATE INDEX idx_sessions_expires_at ON sessions (expires_at);

CREATE UNIQUE INDEX uq_email_otps_active ON email_otps (user_id, purpose)
  WHERE consumed_at IS NULL AND invalidated_at IS NULL;
CREATE INDEX idx_email_otps_expires_at ON email_otps (expires_at);

CREATE INDEX idx_listings_search_gin ON listings USING GIN (search_vector)
  WHERE status = 'active' AND deleted_at IS NULL;
CREATE INDEX idx_listings_discovery ON listings (status, community_id, kind, category_id, created_at DESC, id DESC)
  WHERE status = 'active' AND deleted_at IS NULL;
CREATE INDEX idx_listings_owner ON listings (owner_id, created_at DESC)
  WHERE deleted_at IS NULL;
CREATE INDEX idx_listings_expires_at ON listings (expires_at)
  WHERE status = 'active' AND expires_at IS NOT NULL;

CREATE INDEX idx_lend_details_rent ON lend_details (rent_per_day_paise);
CREATE INDEX idx_sell_details_price ON sell_details (price_paise);

CREATE INDEX idx_listing_images_ready ON listing_images (listing_id, sort_order)
  WHERE status = 'ready';
CREATE INDEX idx_listing_images_cleanup ON listing_images (cleanup_after)
  WHERE status IN ('initiated', 'uploaded', 'rejected', 'deleted');

CREATE UNIQUE INDEX uq_borrow_pending_dup ON borrow_requests (listing_id, borrower_id, start_date, end_date)
  WHERE status = 'pending';
CREATE INDEX idx_borrow_borrower ON borrow_requests (borrower_id, status, created_at DESC);
CREATE INDEX idx_borrow_owner ON borrow_requests (owner_id, status, created_at DESC);
CREATE INDEX idx_borrow_deadlines ON borrow_requests (state_deadline_at)
  WHERE state_deadline_at IS NOT NULL AND status IN ('pending', 'approved', 'handover_pending', 'active', 'return_pending');

CREATE INDEX idx_borrow_events_req ON borrow_events (borrow_request_id, created_at ASC);

CREATE UNIQUE INDEX uq_enquiries_active_dup ON listing_enquiries (listing_id, sender_id)
  WHERE status IN ('open', 'responded', 'contact_shared');
CREATE INDEX idx_enquiries_owner ON listing_enquiries (owner_id, created_at DESC);
CREATE INDEX idx_enquiries_sender ON listing_enquiries (sender_id, created_at DESC);

CREATE UNIQUE INDEX uq_claims_pending_dup ON lost_found_claims (listing_id, claimant_id)
  WHERE status = 'pending';
CREATE INDEX idx_claims_owner ON lost_found_claims (listing_owner_id, created_at DESC);
CREATE INDEX idx_claims_claimant ON lost_found_claims (claimant_id, created_at DESC);

CREATE INDEX idx_contact_grants_grantee_active ON contact_access_grants (grantee_id, status)
  WHERE status = 'active';
CREATE INDEX idx_contact_grants_expires_active ON contact_access_grants (expires_at)
  WHERE status = 'active';

CREATE UNIQUE INDEX uq_reports_open_dup ON reports (reporter_id, target_type, target_id)
  WHERE status IN ('open', 'assigned', 'reviewing');
CREATE INDEX idx_reports_queue ON reports (status, created_at ASC)
  WHERE status IN ('open', 'assigned', 'reviewing');

CREATE UNIQUE INDEX uq_appeals_open_dup ON appeals (moderation_action_id, appellant_id)
  WHERE status IN ('open', 'under_review');

CREATE INDEX idx_audit_events_entity ON audit_events (entity_type, entity_id, created_at DESC);
CREATE INDEX idx_audit_events_actor ON audit_events (actor_id, created_at DESC);
CREATE INDEX idx_audit_events_created ON audit_events (created_at DESC);

CREATE INDEX idx_notification_jobs_due ON notification_jobs (next_run_at)
  WHERE status IN ('pending', 'failed');
CREATE INDEX idx_notification_jobs_dead ON notification_jobs (status, created_at)
  WHERE status = 'dead';

CREATE INDEX idx_idempotency_expires_at ON idempotency_keys (expires_at);
CREATE INDEX idx_security_counters_expires_at ON security_counters (expires_at);
