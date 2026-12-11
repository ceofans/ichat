CREATE TABLE IF NOT EXISTS friend_requests (
  id uuid PRIMARY KEY, sender text NOT NULL REFERENCES auth_accounts(account),
  target text NOT NULL REFERENCES auth_accounts(account), created timestamptz NOT NULL DEFAULT now(),
  responded timestamptz, status text NOT NULL CHECK (status IN ('pending','accepted','declined')),
  UNIQUE(sender,target), CHECK (sender <> target)
);
CREATE INDEX IF NOT EXISTS friend_requests_inbox ON friend_requests(target,status,created);
CREATE TABLE IF NOT EXISTS friend_attempts (
  sender text NOT NULL REFERENCES auth_accounts(account), created timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS friend_attempts_sender ON friend_attempts(sender,created);
