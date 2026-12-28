-- 0000_extensions_and_enums.sql
-- ShareHub PostgreSQL 16+ baseline: required extensions and native enums.

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TYPE user_role AS ENUM ('user', 'moderator', 'admin');
CREATE TYPE user_status AS ENUM ('active', 'restricted', 'suspended', 'banned', 'deleted');
CREATE TYPE otp_purpose AS ENUM ('verify_email', 'reset_password', 'change_email');

CREATE TYPE listing_kind AS ENUM ('lend', 'sell', 'lost', 'found', 'wanted');
CREATE TYPE listing_status AS ENUM ('draft', 'active', 'paused', 'completed', 'expired', 'hidden', 'removed');
CREATE TYPE item_condition AS ENUM ('new', 'like_new', 'good', 'fair', 'poor');
CREATE TYPE upload_status AS ENUM ('initiated', 'uploaded', 'processing', 'ready', 'rejected', 'deleted');

CREATE TYPE borrow_status AS ENUM (
  'pending',
  'approved',
  'rejected',
  'cancelled',
  'handover_pending',
  'active',
  'return_pending',
  'completed',
  'disputed'
);

CREATE TYPE enquiry_status AS ENUM ('open', 'responded', 'contact_shared', 'closed', 'blocked');
CREATE TYPE claim_status AS ENUM ('pending', 'approved', 'rejected', 'withdrawn', 'disputed');

CREATE TYPE contact_context_type AS ENUM ('borrow_request', 'enquiry', 'lost_found_claim');
CREATE TYPE contact_grant_status AS ENUM ('requested', 'active', 'expired', 'revoked');

CREATE TYPE target_type AS ENUM ('listing', 'user', 'borrow_request', 'enquiry', 'claim');
CREATE TYPE report_reason AS ENUM (
  'scam',
  'spam',
  'prohibited_item',
  'harassment',
  'fake_listing',
  'privacy_leak',
  'dispute',
  'other'
);
CREATE TYPE report_status AS ENUM ('open', 'assigned', 'reviewing', 'resolved', 'dismissed');

CREATE TYPE moderation_action_type AS ENUM (
  'warn',
  'restrict_user',
  'hide_listing',
  'restore_listing',
  'remove_listing',
  'suspend_user',
  'ban_user',
  'reinstate_user',
  'resolve_dispute',
  'redact_content'
);

CREATE TYPE appeal_status AS ENUM ('open', 'under_review', 'upheld', 'overturned');
CREATE TYPE job_status AS ENUM ('pending', 'processing', 'sent', 'failed', 'dead');
