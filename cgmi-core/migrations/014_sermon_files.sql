-- Recordings uploaded to the app, and which sermons anyone may find. Rules are in src/feed/sermon-files.ts.
CREATE TABLE sermon_files (
  id uuid PRIMARY KEY, -- also the name on disk
  unit_id uuid NOT NULL REFERENCES units(id),
  sermon_id uuid REFERENCES sermons(id),
  kind text NOT NULL CHECK (kind IN ('AUDIO','VIDEO')),
  bytes bigint NOT NULL CHECK (bytes > 0),
  received bigint NOT NULL DEFAULT 0 CHECK (received BETWEEN 0 AND bytes),
  type text, -- worked out from the content, never taken from the sender
  uploaded_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz,
  CHECK (type IS NULL OR received = bytes),
  CHECK (sermon_id IS NULL OR type IS NOT NULL)
);
CREATE UNIQUE INDEX one_file_of_each_kind ON sermon_files (sermon_id, kind) WHERE removed_at IS NULL;
CREATE INDEX unused_sermon_files ON sermon_files (created_at) WHERE sermon_id IS NULL AND removed_at IS NULL;
-- A row here means people from other branches, and visitors without an account, may find the sermon. Sermons from before this have none.
CREATE TABLE sermon_reach (
  sermon_id uuid PRIMARY KEY REFERENCES sermons(id),
  everyone boolean NOT NULL
);
GRANT SELECT, INSERT, UPDATE ON sermon_files, sermon_reach TO cgmi_app;
