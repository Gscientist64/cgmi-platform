-- Named lists of a branch's members, for choosing who receives a message. Names and numbers stay in ChurchApps, so a list never goes out of date.
CREATE TABLE phonebooks (
  id uuid PRIMARY KEY,
  branch_id uuid NOT NULL REFERENCES units(id),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  kind text NOT NULL CHECK (kind IN ('DEPARTMENT','WORKERS','PASTORS','OTHER')),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz,
  UNIQUE (id, branch_id)
);
CREATE UNIQUE INDEX one_phonebook_per_name ON phonebooks (branch_id, lower(name)) WHERE removed_at IS NULL;
CREATE TABLE phonebook_people (
  phonebook_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  churchapps_person_id text NOT NULL CHECK (length(churchapps_person_id) BETWEEN 1 AND 64),
  added_by uuid NOT NULL REFERENCES users(id),
  added_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (phonebook_id, churchapps_person_id),
  FOREIGN KEY (phonebook_id, branch_id) REFERENCES phonebooks (id, branch_id)
);
GRANT SELECT, INSERT, UPDATE ON phonebooks TO cgmi_app;
GRANT SELECT, INSERT, DELETE ON phonebook_people TO cgmi_app; -- leaving a list is not a change to a record about the person
