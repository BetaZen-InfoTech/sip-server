-- 0001_security_foundation
-- Owner identity, MFA, sessions, encrypted secrets, audit log, throttling, settings.
-- Requirement IDs: DB-02, SEC-01..SEC-04, SEC-06, SEC-07, SEC-11..SEC-13, FND-08.
-- Conventions: all timestamps are timestamptz (UTC). Hashes/ciphertext are text (hex/base64)
-- so the production `pg` driver and the PGlite test engine return identical types.

-- ---------------------------------------------------------------- settings
CREATE TABLE server_settings (
  key         text PRIMARY KEY CHECK (key ~ '^[a-z][a-z0-9_.]{1,99}$'),
  value       jsonb NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  text NOT NULL DEFAULT 'system'
);

INSERT INTO server_settings (key, value) VALUES
  ('node.id', '"primary-node"'),
  -- Becomes true only after SMTP is configured and the owner proved receipt of a test OTP.
  ('security.email_otp_active', 'false');

-- ---------------------------------------------------------------- owner (singleton)
CREATE TABLE owner_account (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Enforces exactly one owner row: no public registration, no second admin (SEC-01).
  singleton             boolean NOT NULL DEFAULT true UNIQUE CHECK (singleton),
  email                 text NOT NULL CHECK (email = lower(email) AND position('@' in email) > 1),
  password_hash         text NOT NULL,
  password_changed_at   timestamptz NOT NULL DEFAULT now(),
  totp_secret_id        uuid,               -- FK added below (secrets_metadata)
  totp_enrolled_at      timestamptz,
  totp_last_used_step   bigint,             -- TOTP replay protection (SEC-04)
  status                text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'locked')),
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);

-- Single-use tokens printed on the server's local console (root shell), never over the web.
--   enrollment    : creates the one owner account (INS-07)
--   console_login : replaces the email OTP factor while SMTP is not yet verified
--   enrollment_totp_secret_id: TOTP secret staged during enrollment, before the owner exists
CREATE TABLE console_tokens (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purpose                    text NOT NULL CHECK (purpose IN ('enrollment', 'console_login')),
  token_hash                 text NOT NULL UNIQUE,
  enrollment_totp_secret_id  uuid,
  expires_at                 timestamptz NOT NULL,
  used_at                    timestamptz,
  created_by                 text NOT NULL DEFAULT 'local-console',
  created_at                 timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- encrypted secrets (SEC-11)
CREATE TABLE secrets_metadata (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name             text NOT NULL UNIQUE CHECK (name ~ '^[a-z0-9][a-z0-9_.:-]{1,127}$'),
  purpose          text NOT NULL,
  current_version  integer NOT NULL DEFAULT 1 CHECK (current_version >= 1),
  created_at       timestamptz NOT NULL DEFAULT now(),
  rotated_at       timestamptz,
  last_accessed_at timestamptz
);

CREATE TABLE secret_values (
  secret_id    uuid NOT NULL REFERENCES secrets_metadata(id) ON DELETE CASCADE,
  version      integer NOT NULL CHECK (version >= 1),
  key_version  integer NOT NULL CHECK (key_version >= 1),  -- master key generation used
  nonce        text NOT NULL,   -- base64, 12 bytes
  ciphertext   text NOT NULL,   -- base64
  auth_tag     text NOT NULL,   -- base64, 16 bytes
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (secret_id, version)
);

ALTER TABLE owner_account
  ADD CONSTRAINT owner_totp_secret_fk FOREIGN KEY (totp_secret_id) REFERENCES secrets_metadata(id);
ALTER TABLE console_tokens
  ADD CONSTRAINT console_tokens_totp_fk FOREIGN KEY (enrollment_totp_secret_id)
  REFERENCES secrets_metadata(id) ON DELETE SET NULL;

-- ---------------------------------------------------------------- login flow
-- A challenge exists between "password accepted" and "session issued" (or step-up granted).
-- Two independent factors must be verified on the same challenge:
--   possession : email OTP (normal) or console_login token (only before SMTP is verified)
--   second     : TOTP, or a single-use recovery code; WebAuthn later (SEC-05)
CREATE TABLE auth_challenges (
  id                          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash                  text NOT NULL UNIQUE,
  owner_id                    uuid NOT NULL REFERENCES owner_account(id) ON DELETE CASCADE,
  purpose                     text NOT NULL CHECK (purpose IN ('login', 'step_up')),
  session_id                  uuid,  -- step_up: the session being elevated
  possession_method           text NOT NULL CHECK (possession_method IN ('email_otp', 'console_token')),
  possession_verified_at      timestamptz,
  second_factor_method        text CHECK (second_factor_method IN ('totp', 'recovery_code', 'webauthn')),
  second_factor_verified_at   timestamptz,
  expires_at                  timestamptz NOT NULL,
  consumed_at                 timestamptz,
  ip                          text,
  user_agent                  text,
  created_at                  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE otp_challenges (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_challenge_id  uuid NOT NULL REFERENCES auth_challenges(id) ON DELETE CASCADE,
  code_hash          text NOT NULL,        -- HMAC-SHA256(server key, challenge id || code)
  attempts           integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts       integer NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 10),
  expires_at         timestamptz NOT NULL,
  consumed_at        timestamptz,
  invalidated_at     timestamptz,
  sent_at            timestamptz NOT NULL DEFAULT now(),
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX otp_challenges_by_auth ON otp_challenges (auth_challenge_id, created_at DESC);

CREATE TABLE recovery_codes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id    uuid NOT NULL REFERENCES owner_account(id) ON DELETE CASCADE,
  code_hash   text NOT NULL UNIQUE,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- sessions (SEC-07)
CREATE TABLE admin_sessions (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash        text NOT NULL UNIQUE,     -- SHA-256 of the cookie value; raw token never stored
  csrf_token_hash   text NOT NULL,
  owner_id          uuid NOT NULL REFERENCES owner_account(id) ON DELETE CASCADE,
  created_at        timestamptz NOT NULL DEFAULT now(),
  last_seen_at      timestamptz NOT NULL DEFAULT now(),
  idle_timeout_sec  integer NOT NULL DEFAULT 900 CHECK (idle_timeout_sec BETWEEN 60 AND 3600),
  absolute_expires_at timestamptz NOT NULL,
  mfa_verified_at   timestamptz NOT NULL,     -- drives step-up freshness (SEC-09)
  revoked_at        timestamptz,
  revoke_reason     text,
  rotated_from      uuid REFERENCES admin_sessions(id),
  ip                text,
  user_agent        text
);
CREATE INDEX admin_sessions_active ON admin_sessions (owner_id) WHERE revoked_at IS NULL;

-- ---------------------------------------------------------------- throttling (SEC-13)
CREATE TABLE login_throttle (
  bucket        text PRIMARY KEY,          -- e.g. 'ip:203.0.113.5' or 'owner'
  failures      integer NOT NULL DEFAULT 0,
  window_start  timestamptz NOT NULL DEFAULT now(),
  locked_until  timestamptz
);

-- ---------------------------------------------------------------- audit log (SEC-12)
-- Append-only and hash-chained: each row stores the SHA-256 of (prev_hash || canonical row).
-- UPDATE and DELETE are rejected by trigger; retention pruning is a separate, audited job.
CREATE TABLE audit_logs (
  id           bigserial PRIMARY KEY,
  occurred_at  timestamptz NOT NULL DEFAULT now(),
  actor_type   text NOT NULL CHECK (actor_type IN ('owner', 'system', 'agent', 'application', 'anonymous')),
  actor_id     text,
  action       text NOT NULL CHECK (action ~ '^[a-z][a-z0-9_.]{2,99}$'),
  target_type  text,
  target_id    text,
  result       text NOT NULL CHECK (result IN ('success', 'failure', 'denied')),
  ip           text,
  request_id   text,
  details      jsonb NOT NULL DEFAULT '{}'::jsonb,
  prev_hash    text NOT NULL,
  hash         text NOT NULL UNIQUE
);
CREATE INDEX audit_logs_time ON audit_logs (occurred_at DESC);
CREATE INDEX audit_logs_action ON audit_logs (action, occurred_at DESC);

CREATE FUNCTION audit_logs_block_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only (% blocked)', TG_OP;
END;
$$;

CREATE TRIGGER audit_logs_no_update BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION audit_logs_block_mutation();
