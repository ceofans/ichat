CREATE TABLE IF NOT EXISTS demo_sessions (
  account text PRIMARY KEY CHECK (account IN ('lin','yu')), token_hash text NOT NULL UNIQUE,
  device uuid NOT NULL UNIQUE, expires timestamptz NOT NULL
);
CREATE SEQUENCE IF NOT EXISTS chat_changes;
CREATE TABLE IF NOT EXISTS demo_messages (
  id uuid PRIMARY KEY, conversation text NOT NULL DEFAULT 'demo-pair',
  sender text NOT NULL CHECK (sender IN ('lin','yu')), device uuid NOT NULL,
  code smallint CHECK(code BETWEEN 0 AND 5), seq bigint NOT NULL UNIQUE,
  created timestamptz NOT NULL DEFAULT now(), expires timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS push_subscriptions (
  device uuid PRIMARY KEY REFERENCES demo_sessions(device) ON DELETE CASCADE,
  data jsonb NOT NULL, domain text NOT NULL
);
CREATE TABLE IF NOT EXISTS push_trials (
  id uuid PRIMARY KEY, account text NOT NULL, device uuid NOT NULL,
  scene text NOT NULL, os text NOT NULL, browser text NOT NULL, domain text NOT NULL DEFAULT '',
  transport text NOT NULL, observation text, created timestamptz NOT NULL DEFAULT now(), due timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS push_trials_due ON push_trials(due) WHERE transport='queued';
CREATE INDEX IF NOT EXISTS push_trials_owner ON push_trials(account,created);
ALTER TABLE push_trials ADD COLUMN IF NOT EXISTS vendor text NOT NULL DEFAULT 'unknown';
