CREATE TABLE IF NOT EXISTS relay_nodes (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  region text NOT NULL,
  url text UNIQUE NOT NULL,
  token_hash text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'disabled')),
  version text NOT NULL DEFAULT '',
  last_seen timestamptz,
  created timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS relay_nodes_status ON relay_nodes(status, last_seen);
