-- Members and families live in ChurchApps. Here we keep only what it cannot: consent, and a record of each import.
CREATE TABLE member_imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id uuid NOT NULL REFERENCES units(id),
  file_sha256 text NOT NULL,
  churchapps_batch_id text,
  status text NOT NULL DEFAULT 'RUNNING' CHECK (status IN ('RUNNING','DONE','UNDONE','PARTLY_UNDONE')),
  total_rows int NOT NULL,
  ready_rows int NOT NULL,
  imported_rows int NOT NULL DEFAULT 0,
  started_by uuid NOT NULL REFERENCES users(id),
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  undone_by uuid REFERENCES users(id),
  undone_at timestamptz
);
-- The same file cannot be imported twice into a branch unless the first import was undone.
CREATE UNIQUE INDEX one_import_per_file ON member_imports (branch_id, file_sha256) WHERE status IN ('RUNNING','DONE');

CREATE TABLE consents (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  branch_id uuid NOT NULL REFERENCES units(id),
  churchapps_person_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('STORAGE','SMS','WHATSAPP')),
  granted boolean NOT NULL,
  wording_version text NOT NULL,
  obtained_on date NOT NULL,
  guardian_name text,
  import_id uuid REFERENCES member_imports(id),
  recorded_by uuid NOT NULL REFERENCES users(id),
  recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX consents_latest ON consents (branch_id, churchapps_person_id, kind, id DESC);
CREATE UNIQUE INDEX one_consent_per_import ON consents (import_id, churchapps_person_id, kind) WHERE import_id IS NOT NULL;

-- A changed mind is a new row. The newest row counts.
CREATE FUNCTION consents_are_append_only() RETURNS trigger LANGUAGE plpgsql AS
  $$ BEGIN RAISE EXCEPTION 'consent records cannot be changed'; END $$;
CREATE TRIGGER consents_no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON consents FOR EACH STATEMENT EXECUTE FUNCTION consents_are_append_only();

GRANT SELECT, INSERT, UPDATE ON member_imports TO cgmi_app;
GRANT SELECT, INSERT ON consents TO cgmi_app;
