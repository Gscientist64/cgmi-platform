-- How far a chat has reached each person's app, for the two ticks. Reading is kept in chats.
CREATE TABLE chat_deliveries (
  chat_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id),
  seq bigint NOT NULL,
  PRIMARY KEY (chat_id, user_id),
  FOREIGN KEY (chat_id, branch_id) REFERENCES chats (id, branch_id)
);
GRANT SELECT, INSERT, UPDATE ON chat_deliveries TO cgmi_app;
