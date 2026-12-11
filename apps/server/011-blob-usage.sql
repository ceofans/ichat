CREATE INDEX IF NOT EXISTS chat_blobs_sender_created ON chat_blobs(sender,created);
CREATE TABLE IF NOT EXISTS blob_upload_usage (
  id uuid PRIMARY KEY, sender text NOT NULL REFERENCES auth_accounts(account),
  created timestamptz NOT NULL DEFAULT now(), bytes integer NOT NULL CHECK(bytes > 0)
);
CREATE INDEX IF NOT EXISTS blob_usage_sender_time ON blob_upload_usage(sender,created);
INSERT INTO blob_upload_usage(id,sender,created,bytes)
SELECT id,sender,created,octet_length(data) FROM chat_blobs WHERE created>now()-interval '1 hour'
ON CONFLICT DO NOTHING;
