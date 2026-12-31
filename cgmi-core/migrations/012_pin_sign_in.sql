-- Signing in with a phone number and a PIN. HQ and overseers keep email and password. Rules are in src/signin/routes.ts.
CREATE TABLE pin_sign_ins (
  user_id uuid PRIMARY KEY REFERENCES users(id),
  phone text UNIQUE CHECK (phone ~ '^\+[1-9][0-9]{6,14}$'), -- NULL once the number passes to someone else
  pin_hash text NOT NULL,
  digits smallint NOT NULL CHECK (digits IN (4, 6)),
  -- Set while this is a starting PIN, which someone else has seen: it only lets its owner choose their own, and only until then.
  start_until timestamptz,
  tries int NOT NULL DEFAULT 0 CHECK (tries >= 0),
  locked_until timestamptz,
  changed_at timestamptz NOT NULL DEFAULT now()
);
-- A phone that has signed in before needs only the PIN. It has its own count of wrong tries, so a stranger who guesses elsewhere cannot lock the owner out here.
CREATE TABLE remembered_phones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES pin_sign_ins(user_id),
  token_hash text NOT NULL UNIQUE,
  tries int NOT NULL DEFAULT 0 CHECK (tries >= 0),
  locked_until timestamptz,
  used_at timestamptz NOT NULL DEFAULT now(),
  forgotten_at timestamptz
);
CREATE INDEX remembered_by_user ON remembered_phones (user_id) WHERE forgotten_at IS NULL;
GRANT SELECT, INSERT, UPDATE ON pin_sign_ins, remembered_phones TO cgmi_app;
