CREATE SEQUENCE IF NOT EXISTS auth_account_uid_seq START WITH 10001 INCREMENT BY 1;
ALTER TABLE auth_accounts ADD COLUMN IF NOT EXISTS uid integer UNIQUE;

DO $$
DECLARE
  rec record;
  next_id integer;
BEGIN
  SELECT GREATEST(10000, COALESCE(MAX(uid), 10000)) INTO next_id FROM auth_accounts;
  FOR rec IN
    SELECT account FROM auth_accounts
    WHERE account NOT IN ('lin', 'yu') AND uid IS NULL
    ORDER BY created ASC, account ASC
  LOOP
    next_id := next_id + 1;
    UPDATE auth_accounts SET uid = next_id WHERE account = rec.account;
  END LOOP;
  PERFORM setval('auth_account_uid_seq', GREATEST(10000, COALESCE((SELECT MAX(uid) FROM auth_accounts), 10000)), true);
END $$;
