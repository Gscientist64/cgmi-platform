-- One-to-one chats inside a branch: members with a church admin, and with the pastor once he or she agrees.
-- Who may write is worked out from today's roles in src/chat/routes.ts. These tables hold only what happened.

-- Nobody chats before saying they are an adult and agreeing to the wording.
CREATE TABLE chat_people (
  user_id uuid PRIMARY KEY REFERENCES users(id),
  agreed_at timestamptz,
  wording text,
  under18_at timestamptz, -- their record says they are a child
  CHECK ((agreed_at IS NULL) = (wording IS NULL) AND NOT (agreed_at IS NOT NULL AND under18_at IS NOT NULL))
);
CREATE TABLE chats (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id uuid NOT NULL REFERENCES units(id),
  low_id uuid NOT NULL REFERENCES users(id),
  high_id uuid NOT NULL REFERENCES users(id),
  -- Matters only between a pastor and a member. Others need no permission.
  status text NOT NULL DEFAULT 'NONE' CHECK (status IN ('NONE','REQUESTED','OPEN','DECLINED','CLOSED')),
  low_seen bigint NOT NULL DEFAULT 0,
  high_seen bigint NOT NULL DEFAULT 0,
  CHECK (low_id < high_id),
  UNIQUE (branch_id, low_id, high_id),
  UNIQUE (id, branch_id)
);
CREATE INDEX chats_by_low ON chats (low_id);
CREATE INDEX chats_by_high ON chats (high_id);
CREATE TABLE chat_requests (
  id uuid PRIMARY KEY,
  chat_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  asked_by uuid NOT NULL REFERENCES users(id),
  note text NOT NULL CHECK (length(note) <= 300),
  asked_at timestamptz NOT NULL DEFAULT now(),
  decided_by uuid REFERENCES users(id),
  decided_at timestamptz,
  approved boolean,
  CHECK ((decided_at IS NULL) = (approved IS NULL) AND (decided_at IS NULL) = (decided_by IS NULL)),
  FOREIGN KEY (chat_id, branch_id) REFERENCES chats (id, branch_id)
);
CREATE UNIQUE INDEX one_waiting_request ON chat_requests (chat_id) WHERE decided_at IS NULL;
CREATE TABLE chat_messages (
  seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  id uuid PRIMARY KEY,
  chat_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  sender_id uuid NOT NULL REFERENCES users(id),
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
  sent_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (chat_id, branch_id) REFERENCES chats (id, branch_id)
);
CREATE INDEX messages_in_chat ON chat_messages (chat_id, seq);
GRANT SELECT, INSERT, UPDATE ON chat_people, chats, chat_requests TO cgmi_app;
GRANT SELECT, INSERT ON chat_messages TO cgmi_app; -- nobody rewrites what was said
