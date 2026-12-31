-- Someone without an account asks a branch to take them in as a member. Rules are in src/joining/routes.ts.
CREATE TABLE join_requests (
  id uuid PRIMARY KEY, -- made on their phone, and known only to it and the branch: it is how they look up the answer
  branch_id uuid NOT NULL REFERENCES units(id),
  first_name text CHECK (length(first_name) BETWEEN 1 AND 60),
  last_name text CHECK (length(last_name) BETWEEN 1 AND 60),
  phone text CHECK (phone ~ '^\+[1-9][0-9]{6,14}$'),
  note text CHECK (length(note) <= 300),
  pin_hash text,
  sms boolean NOT NULL,
  whatsapp boolean NOT NULL,
  wording_version text NOT NULL,
  asked_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'WAITING' CHECK (status IN ('WAITING','APPROVED','DECLINED','WITHDRAWN')),
  decided_by uuid REFERENCES users(id),
  decided_at timestamptz,
  -- Once it is decided, the details live in the member record or nowhere.
  CHECK ((status = 'WAITING') = (first_name IS NOT NULL AND last_name IS NOT NULL AND phone IS NOT NULL AND pin_hash IS NOT NULL)),
  CHECK (status = 'WAITING' OR num_nonnulls(first_name, last_name, phone, note, pin_hash) = 0),
  CHECK ((status IN ('APPROVED','DECLINED')) = (decided_by IS NOT NULL))
);
CREATE INDEX joining_by_branch ON join_requests (branch_id, asked_at) WHERE status = 'WAITING';
GRANT SELECT, INSERT, UPDATE ON join_requests TO cgmi_app;
