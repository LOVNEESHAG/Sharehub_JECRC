-- 0004_admin_rbac_and_settings.sql
-- Phase 5: Dedicated Admin Auth, 4-tier Staff RBAC, TOTP MFA, report priority,
-- isolated session scope, and dynamic platform_settings table.
-- Backward-compatible: existing sessions default to scope='user', existing reports to priority='medium'.

ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'support';
ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'super_admin';

CREATE TYPE session_scope AS ENUM ('user', 'admin');
CREATE TYPE report_priority AS ENUM ('low', 'medium', 'high', 'critical');

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS mfa_secret_encrypted TEXT NULL,
  ADD COLUMN IF NOT EXISTS mfa_enabled_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS mfa_recovery_codes_hash TEXT[] NULL;

ALTER TABLE sessions
  ADD COLUMN IF NOT EXISTS scope session_scope NOT NULL DEFAULT 'user',
  ADD COLUMN IF NOT EXISTS mfa_verified_at TIMESTAMPTZ NULL;

CREATE INDEX IF NOT EXISTS idx_sessions_admin_active
  ON sessions (user_id)
  WHERE scope = 'admin' AND revoked_at IS NULL;

ALTER TABLE reports
  ADD COLUMN IF NOT EXISTS priority report_priority NOT NULL DEFAULT 'medium';

CREATE INDEX IF NOT EXISTS idx_reports_priority_queue
  ON reports (priority DESC, created_at ASC)
  WHERE status IN ('open', 'assigned', 'reviewing');

CREATE TABLE IF NOT EXISTS platform_settings (
  key VARCHAR(80) PRIMARY KEY,
  value JSONB NOT NULL,
  description VARCHAR(200) NOT NULL,
  updated_by UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_platform_settings_updated_at ON platform_settings;
CREATE TRIGGER trg_platform_settings_updated_at
  BEFORE UPDATE ON platform_settings
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
