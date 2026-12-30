-- A notice shows in the app for everyone it is for. Email and pop-ups go only to people who turned them on themselves.
CREATE TABLE notices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  unit_id uuid NOT NULL REFERENCES units(id),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  body text NOT NULL CHECK (length(body) <= 4000),
  link text NOT NULL CHECK (link ~ '^cgmi(/[a-z-]+)?$'),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE notice_readers (
  notice_id uuid NOT NULL REFERENCES notices(id),
  user_id uuid NOT NULL REFERENCES users(id),
  read_at timestamptz,
  PRIMARY KEY (notice_id, user_id)
);
CREATE INDEX notices_by_reader ON notice_readers (user_id) WHERE read_at IS NULL;

CREATE TABLE email_settings (
  user_id uuid PRIMARY KEY REFERENCES users(id),
  wanted boolean NOT NULL,
  email text CHECK (length(email) <= 254),
  consent_wording text,
  changed_at timestamptz NOT NULL DEFAULT now(),
  CHECK (wanted = (email IS NOT NULL) AND wanted = (consent_wording IS NOT NULL)) -- turning it off erases the address
);
CREATE TABLE push_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  endpoint text UNIQUE,
  p256dh text,
  auth text,
  consent_wording text NOT NULL,
  added_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz,
  CHECK ((endpoint IS NULL) = (removed_at IS NOT NULL) AND (endpoint IS NULL) = (p256dh IS NULL) AND (endpoint IS NULL) = (auth IS NULL))
);
CREATE INDEX devices_by_user ON push_devices (user_id) WHERE removed_at IS NULL;

CREATE TABLE notice_sends (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  notice_id uuid NOT NULL REFERENCES notices(id),
  user_id uuid NOT NULL REFERENCES users(id),
  channel text NOT NULL CHECK (channel IN ('EMAIL','PUSH')),
  device_id uuid REFERENCES push_devices(id),
  status text NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED','SENDING','SENT','PRETEND','FAILED','UNKNOWN','SKIPPED')),
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  done_at timestamptz,
  CHECK ((channel = 'PUSH') = (device_id IS NOT NULL)),
  UNIQUE NULLS NOT DISTINCT (notice_id, user_id, channel, device_id)
);
CREATE INDEX sends_waiting ON notice_sends (id) WHERE status = 'QUEUED';

GRANT SELECT, INSERT ON notices TO cgmi_app;
GRANT SELECT, INSERT, UPDATE ON notice_readers, email_settings, push_devices, notice_sends TO cgmi_app;
