CREATE TABLE IF NOT EXISTS relay_tickets (
  digest text PRIMARY KEY, session_hash text NOT NULL REFERENCES demo_sessions(token_hash) ON DELETE CASCADE,
  node uuid NOT NULL REFERENCES relay_nodes(id) ON DELETE CASCADE, channel text NOT NULL CHECK(channel IN ('/ws','/live')),
  expires timestamptz NOT NULL, UNIQUE(session_hash,channel)
);
