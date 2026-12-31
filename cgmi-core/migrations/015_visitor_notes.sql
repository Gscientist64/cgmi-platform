-- Prayer requests and testimonies from people without an account. Rules are in src/care/visitors.ts.
CREATE TABLE visitor_notes (
  id uuid PRIMARY KEY, -- made on their phone, and what lets them take it back
  branch_id uuid NOT NULL REFERENCES units(id),
  kind text NOT NULL CHECK (kind IN ('PRAYER','TESTIMONY')),
  name text CHECK (length(name) BETWEEN 1 AND 120),
  phone text CHECK (phone ~ '^\+[1-9][0-9]{6,14}$'),
  title text CHECK (length(title) BETWEEN 1 AND 120),
  body text CHECK (length(trim(body)) BETWEEN 1 AND 4000),
  show_name boolean NOT NULL,
  wording text NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'WAITING' CHECK (status IN ('WAITING','PUBLISHED','CLOSED')),
  decided_by uuid REFERENCES users(id),
  decided_at timestamptz,
  CHECK (status = 'CLOSED' OR (body IS NOT NULL AND (kind = 'TESTIMONY') = (title IS NOT NULL))),
  CHECK (status <> 'CLOSED' OR num_nonnulls(name, phone, title, body) = 0), -- prayed for, declined or taken back: the words are erased
  CHECK (kind = 'TESTIMONY' OR status <> 'PUBLISHED'),
  CHECK (NOT show_name OR status = 'CLOSED' OR name IS NOT NULL)
);
CREATE INDEX visitor_notes_open ON visitor_notes (branch_id, kind, sent_at DESC) WHERE status <> 'CLOSED';
GRANT SELECT, INSERT, UPDATE ON visitor_notes TO cgmi_app;
