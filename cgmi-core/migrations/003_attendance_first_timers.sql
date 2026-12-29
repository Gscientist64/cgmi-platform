-- ChurchApps keeps one number per session, so the men, women and children split lives here.
CREATE TABLE headcounts (
  id uuid PRIMARY KEY, -- made on the phone, so sending the same entry twice saves it once
  branch_id uuid NOT NULL REFERENCES units(id),
  held_on date NOT NULL,
  service text NOT NULL CHECK (service IN ('SUNDAY_1','SUNDAY_2','SUNDAY_3','MIDWEEK','SPECIAL')),
  special_name text CHECK (length(trim(special_name)) BETWEEN 1 AND 80),
  men int NOT NULL CHECK (men BETWEEN 0 AND 100000),
  women int NOT NULL CHECK (women BETWEEN 0 AND 100000),
  children int NOT NULL CHECK (children BETWEEN 0 AND 100000),
  total int NOT NULL GENERATED ALWAYS AS (men + women + children) STORED,
  version int NOT NULL DEFAULT 1,
  recorded_by uuid NOT NULL REFERENCES users(id),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((service = 'SPECIAL') = (special_name IS NOT NULL))
);
CREATE UNIQUE INDEX one_headcount_per_service ON headcounts (branch_id, held_on, service, lower(coalesce(special_name, '')));

-- First-timers live here, not in ChurchApps, so a follow-up worker can be limited to their own list.
CREATE TABLE first_timers (
  id uuid PRIMARY KEY, -- made on the phone, as above
  branch_id uuid NOT NULL REFERENCES units(id),
  name text,
  phone text CHECK (phone ~ '^\+[1-9][0-9]{6,14}$'),
  visited_on date NOT NULL,
  invited_by text,
  is_child boolean NOT NULL,
  guardian_name text,
  guardian_phone text CHECK (guardian_phone ~ '^\+[1-9][0-9]{6,14}$'),
  status text NOT NULL DEFAULT 'NEW' CHECK (status IN ('NEW','CONTACTED','NO_ANSWER','VISITED','JOINED','NOT_INTERESTED')),
  assigned_to uuid REFERENCES users(id),
  recorded_by uuid NOT NULL REFERENCES users(id),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  removed_by uuid REFERENCES users(id),
  removed_at timestamptz,
  UNIQUE (id, branch_id),
  CHECK (CASE WHEN removed_at IS NULL THEN name IS NOT NULL ELSE num_nonnulls(name, phone, invited_by, guardian_name, guardian_phone) = 0 END),
  CHECK (removed_at IS NOT NULL OR CASE WHEN is_child THEN phone IS NULL AND num_nonnulls(guardian_name, guardian_phone) = 2 ELSE num_nonnulls(guardian_name, guardian_phone) = 0 END)
);
CREATE INDEX first_timers_by_branch ON first_timers (branch_id, visited_on DESC);

CREATE TABLE first_timer_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  first_timer_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  status text NOT NULL,
  changed_by uuid NOT NULL REFERENCES users(id),
  changed_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (first_timer_id, branch_id) REFERENCES first_timers (id, branch_id)
);
CREATE INDEX history_by_first_timer ON first_timer_history (first_timer_id, id DESC);

-- A consent now belongs to a member or to a first-timer. Existing rows stay as they are.
ALTER TABLE consents ALTER COLUMN churchapps_person_id DROP NOT NULL;
ALTER TABLE consents ADD COLUMN first_timer_id uuid;
ALTER TABLE consents ADD FOREIGN KEY (first_timer_id, branch_id) REFERENCES first_timers (id, branch_id);
ALTER TABLE consents ADD CHECK (num_nonnulls(churchapps_person_id, first_timer_id) = 1);
-- Consents can never be erased, so a first-timer's guardian is named only in first_timers, where they can be.
ALTER TABLE consents ADD CHECK (first_timer_id IS NULL OR guardian_name IS NULL);
CREATE INDEX consents_by_first_timer ON consents (first_timer_id, kind, id DESC) WHERE first_timer_id IS NOT NULL;

GRANT SELECT, INSERT, UPDATE ON headcounts, first_timers TO cgmi_app;
GRANT SELECT, INSERT ON first_timer_history TO cgmi_app;
