CREATE TABLE IF NOT EXISTS chat_profiles (
  account text PRIMARY KEY REFERENCES auth_accounts(account), alias text NOT NULL,
  public_key text NOT NULL, fingerprint text NOT NULL, device uuid NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_rooms (
  id uuid PRIMARY KEY, owner text NOT NULL REFERENCES auth_accounts(account), title text NOT NULL,
  direct boolean NOT NULL, pair text UNIQUE
);
CREATE TABLE IF NOT EXISTS chat_members (
  room uuid REFERENCES chat_rooms(id) ON DELETE CASCADE, account text REFERENCES auth_accounts(account),
  PRIMARY KEY(room,account)
);
CREATE INDEX IF NOT EXISTS chat_member_lookup ON chat_members(account);
INSERT INTO chat_rooms VALUES ('1c1a7000-0000-4000-8000-000000000001','lin','内测会话',true,'lin/yu') ON CONFLICT DO NOTHING;
INSERT INTO chat_members SELECT id,unnest(ARRAY['lin','yu']) FROM chat_rooms WHERE pair='lin/yu' ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS chat_invites (
  token text PRIMARY KEY, owner text UNIQUE NOT NULL REFERENCES auth_accounts(account), expires timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_packets (
  id uuid PRIMARY KEY, room uuid NOT NULL REFERENCES chat_rooms(id) ON DELETE CASCADE,
  sender text NOT NULL REFERENCES auth_accounts(account), device uuid NOT NULL,
  content text, digest text NOT NULL, created timestamptz NOT NULL DEFAULT now(), expires timestamptz NOT NULL,
  seq bigserial UNIQUE, targets text[] NOT NULL, pending text[] NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_packets_room ON chat_packets(room,seq);
CREATE INDEX IF NOT EXISTS chat_packets_expire ON chat_packets(expires);
