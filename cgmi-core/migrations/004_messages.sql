CREATE TABLE sms_settings (
  branch_id uuid PRIMARY KEY REFERENCES units(id),
  contact_phone text NOT NULL CHECK (contact_phone ~ '^\+[1-9][0-9]{6,14}$'), -- people call this to stop messages
  updated_by uuid NOT NULL REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Covers every branch. Never erased, or the person would start getting messages again.
CREATE TABLE opt_outs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id uuid NOT NULL REFERENCES units(id),
  phone text NOT NULL CHECK (phone ~ '^\+[1-9][0-9]{6,14}$'),
  recorded_by uuid NOT NULL REFERENCES users(id),
  recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX opt_outs_by_phone ON opt_outs (phone, recorded_at DESC);

CREATE TABLE messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id uuid NOT NULL REFERENCES units(id),
  kind text NOT NULL CHECK (kind IN ('BULK','BIRTHDAY','WELCOME')),
  audience text NOT NULL,
  body text NOT NULL,
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','QUEUED','DONE','STOPPED','EXPIRED')),
  people int NOT NULL,
  parts int NOT NULL,
  price_kobo int NOT NULL CHECK (price_kobo >= 0), -- for one part, before VAT
  estimated_kobo bigint NOT NULL CHECK (estimated_kobo >= 0),
  currency text NOT NULL DEFAULT 'NGN',
  left_out jsonb NOT NULL,
  provider text NOT NULL,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  confirmed_by uuid REFERENCES users(id),
  confirmed_at timestamptz,
  finished_at timestamptz,
  UNIQUE (id, branch_id),
  CHECK (status IN ('DRAFT','EXPIRED') OR confirmed_by IS NOT NULL AND confirmed_at IS NOT NULL)
);
CREATE INDEX messages_by_branch ON messages (branch_id, created_at DESC);
CREATE INDEX messages_waiting ON messages (confirmed_at) WHERE status = 'QUEUED';

CREATE TABLE message_recipients (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  message_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  churchapps_person_id text,
  first_timer_id uuid,
  first_name text,
  phone text,
  parts int NOT NULL,
  -- SENDING is set before the provider is called. A row found in it later may or may not have gone, so it becomes UNKNOWN.
  status text NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED','SENDING','SENT','DELIVERED','FAILED','UNKNOWN','SKIPPED')),
  reason text,
  provider_id text,
  cost_kobo bigint,
  sent_at timestamptz,
  checks int NOT NULL DEFAULT 0,
  check_after timestamptz,
  FOREIGN KEY (message_id, branch_id) REFERENCES messages (id, branch_id),
  FOREIGN KEY (first_timer_id, branch_id) REFERENCES first_timers (id, branch_id),
  CHECK (num_nonnulls(churchapps_person_id, first_timer_id) = 1),
  UNIQUE (message_id, phone)
);
CREATE INDEX recipients_by_message ON message_recipients (message_id, status);
CREATE INDEX recipients_to_check ON message_recipients (check_after) WHERE status = 'SENT';
CREATE INDEX recipients_by_first_timer ON message_recipients (first_timer_id) WHERE first_timer_id IS NOT NULL;

GRANT SELECT, INSERT, UPDATE ON sms_settings, messages, message_recipients TO cgmi_app;
GRANT SELECT, INSERT ON opt_outs TO cgmi_app;
