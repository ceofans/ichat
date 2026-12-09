ALTER TABLE auth_accounts ADD COLUMN IF NOT EXISTS email text;
ALTER TABLE auth_accounts ADD COLUMN IF NOT EXISTS password_hash text;
CREATE UNIQUE INDEX IF NOT EXISTS auth_accounts_email_lower
  ON auth_accounts (lower(email))
  WHERE email IS NOT NULL;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'auth_accounts'::regclass
      AND conname = 'auth_accounts_check'
  ) THEN
    ALTER TABLE auth_accounts DROP CONSTRAINT auth_accounts_check;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'auth_accounts'::regclass
      AND conname = 'auth_accounts_identity_check'
  ) THEN
    ALTER TABLE auth_accounts
      ADD CONSTRAINT auth_accounts_identity_check
      CHECK (
        (account IN ('lin', 'yu'))
        OR (phone_tag IS NOT NULL)
        OR (email IS NOT NULL)
      );
  END IF;
END $$;
