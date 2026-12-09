CREATE TABLE IF NOT EXISTS chat_blobs (
  id uuid PRIMARY KEY,
  room uuid NOT NULL REFERENCES chat_rooms(id) ON DELETE CASCADE,
  sender text NOT NULL REFERENCES auth_accounts(account),
  data bytea NOT NULL,
  pending text[] NOT NULL,
  created timestamptz NOT NULL DEFAULT now(),
  expires timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_blobs_expire ON chat_blobs(expires);
