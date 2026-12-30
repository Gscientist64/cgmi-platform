-- Everyone sees what their own units publish, and what is published above them: a member in Benin sees Benin, the region, Nigeria and HQ.
CREATE FUNCTION units_in_view(p_user uuid) RETURNS SETOF uuid LANGUAGE sql STABLE AS $$
  WITH RECURSIVE held(id) AS (
    SELECT ra.unit_id FROM role_assignments ra JOIN users u ON u.id = ra.user_id WHERE ra.user_id = p_user AND ra.revoked_at IS NULL AND NOT u.disabled
  ), above(id) AS (
    SELECT id FROM held UNION SELECT u.parent_id FROM units u JOIN above a ON u.id = a.id WHERE u.parent_id IS NOT NULL
  ), below(id) AS (
    SELECT id FROM held UNION SELECT u.id FROM units u JOIN below b ON u.parent_id = b.id
  ) SELECT id FROM above UNION SELECT id FROM below
$$;

-- unit_id is a branch, or a region, country or HQ speaking to every branch below it.
CREATE TABLE posts (
  id uuid PRIMARY KEY,
  unit_id uuid NOT NULL REFERENCES units(id),
  kind text NOT NULL CHECK (kind IN ('ANNOUNCEMENT','EVENT')),
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 120),
  body text NOT NULL CHECK (length(body) <= 4000),
  starts_at timestamptz,
  ends_at timestamptz,
  place text CHECK (length(place) <= 200),
  version int NOT NULL DEFAULT 1,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  removed_by uuid REFERENCES users(id),
  removed_at timestamptz,
  CHECK ((kind = 'EVENT') = (starts_at IS NOT NULL)),
  CHECK (ends_at IS NULL OR ends_at > starts_at),
  CHECK (kind = 'EVENT' OR (ends_at IS NULL AND place IS NULL)),
  CHECK ((removed_at IS NULL) = (removed_by IS NULL))
);
CREATE INDEX posts_by_unit ON posts (unit_id, created_at DESC);

CREATE TABLE event_replies (
  post_id uuid NOT NULL REFERENCES posts(id),
  user_id uuid NOT NULL REFERENCES users(id),
  coming boolean NOT NULL,
  replied_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, user_id)
);

CREATE TABLE sermons (
  id uuid PRIMARY KEY,
  unit_id uuid NOT NULL REFERENCES units(id),
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 160),
  preacher text NOT NULL CHECK (length(trim(preacher)) BETWEEN 1 AND 120),
  preached_on date NOT NULL,
  scripture text CHECK (length(scripture) <= 200),
  notes text NOT NULL DEFAULT '' CHECK (length(notes) <= 20000),
  video_url text CHECK (video_url ~ '^https://'),
  audio_url text CHECK (audio_url ~ '^https://'),
  version int NOT NULL DEFAULT 1,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  removed_by uuid REFERENCES users(id),
  removed_at timestamptz,
  CHECK ((removed_at IS NULL) = (removed_by IS NULL))
);
CREATE INDEX sermons_by_unit ON sermons (unit_id, preached_on DESC);

-- Read only by the roles named in visible_to, held at this very branch, and by the person who asked. HQ is not included.
CREATE TABLE prayer_requests (
  id uuid PRIMARY KEY,
  branch_id uuid NOT NULL REFERENCES units(id),
  user_id uuid NOT NULL REFERENCES users(id),
  body text CHECK (length(trim(body)) BETWEEN 1 AND 2000),
  visible_to text[] NOT NULL CHECK (visible_to <@ ARRAY['BRANCH_PASTOR','BRANCH_ADMIN','FOLLOW_UP_WORKER','FINANCE_OFFICER','MEMBER'] AND 'BRANCH_PASTOR' = ANY (visible_to)),
  answered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  withdrawn_at timestamptz,
  UNIQUE (id, branch_id),
  CHECK ((body IS NULL) = (withdrawn_at IS NOT NULL)) -- taking a request back erases its words
);
CREATE INDEX prayers_by_branch ON prayer_requests (branch_id, created_at DESC);
CREATE TABLE prayer_support (
  request_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id),
  prayed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (request_id, user_id),
  FOREIGN KEY (request_id, branch_id) REFERENCES prayer_requests (id, branch_id)
);

CREATE TABLE testimonies (
  id uuid PRIMARY KEY,
  branch_id uuid NOT NULL REFERENCES units(id),
  user_id uuid NOT NULL REFERENCES users(id),
  title text CHECK (length(trim(title)) BETWEEN 1 AND 120),
  body text CHECK (length(trim(body)) BETWEEN 1 AND 4000),
  show_name boolean NOT NULL,
  consent_wording text NOT NULL,
  status text NOT NULL DEFAULT 'WAITING' CHECK (status IN ('WAITING','PUBLISHED','DECLINED','WITHDRAWN')),
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_by uuid REFERENCES users(id),
  decided_at timestamptz,
  CHECK ((title IS NULL AND body IS NULL) = (status = 'WITHDRAWN')),
  CHECK (title IS NOT NULL OR body IS NULL),
  CHECK (status NOT IN ('PUBLISHED','DECLINED') OR (decided_by IS NOT NULL AND decided_at IS NOT NULL))
);
CREATE INDEX testimonies_by_branch ON testimonies (branch_id, status, created_at DESC);

-- Shown to every signed-in person in every branch, so it holds the branch's public details only.
CREATE TABLE branch_places (
  branch_id uuid PRIMARY KEY REFERENCES units(id),
  listed boolean NOT NULL,
  address text NOT NULL CHECK (length(trim(address)) BETWEEN 1 AND 200),
  city text NOT NULL CHECK (length(trim(city)) BETWEEN 1 AND 80),
  state text NOT NULL CHECK (length(trim(state)) BETWEEN 1 AND 80),
  phone text CHECK (phone ~ '^\+[1-9][0-9]{6,14}$'),
  services text NOT NULL CHECK (length(services) <= 500),
  latitude numeric(8,5) CHECK (latitude BETWEEN -90 AND 90),
  longitude numeric(8,5) CHECK (longitude BETWEEN -180 AND 180),
  updated_by uuid NOT NULL REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((latitude IS NULL) = (longitude IS NULL))
);

GRANT SELECT, INSERT, UPDATE ON posts, event_replies, sermons, prayer_requests, testimonies, branch_places TO cgmi_app;
GRANT SELECT, INSERT ON prayer_support TO cgmi_app;
