ALTER TABLE auth_accounts ADD COLUMN IF NOT EXISTS phone_masked text;
ALTER TABLE auth_accounts ADD COLUMN IF NOT EXISTS last_login timestamptz;
CREATE TABLE IF NOT EXISTS admin_sessions (
  token_hash text PRIMARY KEY,
  username text NOT NULL,
  expires timestamptz NOT NULL,
  created timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS admin_sessions_expire ON admin_sessions(expires);
CREATE TABLE IF NOT EXISTS admin_credentials (
  username text PRIMARY KEY,
  password_hash text NOT NULL,
  updated timestamptz NOT NULL DEFAULT now()
);
