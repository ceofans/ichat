CREATE TABLE IF NOT EXISTS auth_accounts (
  account text PRIMARY KEY,
  phone_tag text UNIQUE,
  created timestamptz NOT NULL DEFAULT now(),
  CHECK ((account IN ('lin','yu')) = (phone_tag IS NULL))
);
INSERT INTO auth_accounts(account) VALUES ('lin'),('yu') ON CONFLICT DO NOTHING;
-- Existing sessions and cascading push subscriptions retain their device IDs.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='demo_sessions'::regclass
      AND conname='sessions_registered_account') THEN
    ALTER TABLE demo_sessions DROP CONSTRAINT IF EXISTS demo_sessions_account_check,
      ADD CONSTRAINT sessions_registered_account FOREIGN KEY(account) REFERENCES auth_accounts(account);
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS sms_challenges (
  id uuid PRIMARY KEY,
  phone_tag text NOT NULL,
  ip_tag text NOT NULL,
  code_tag text,
  accepted boolean NOT NULL DEFAULT false,
  attempts smallint NOT NULL DEFAULT 0,
  created timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sms_challenges_created ON sms_challenges(created);
