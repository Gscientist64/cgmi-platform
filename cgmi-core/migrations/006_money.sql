-- One list of accounts for the whole church, so branches can be added together. Every amount is in kobo.
CREATE TABLE accounts (
  code text PRIMARY KEY CHECK (code ~ '^[1-5][0-9]{3}$'),
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('ASSET','LIABILITY','EQUITY','INCOME','EXPENSE')),
  is_money boolean NOT NULL DEFAULT false, -- cash and bank accounts
  active boolean NOT NULL DEFAULT true,
  CHECK (left(code, 1) = CASE kind WHEN 'ASSET' THEN '1' WHEN 'LIABILITY' THEN '2' WHEN 'EQUITY' THEN '3' WHEN 'INCOME' THEN '4' ELSE '5' END),
  CHECK (NOT is_money OR kind = 'ASSET')
);
CREATE UNIQUE INDEX account_name ON accounts (lower(name));
INSERT INTO accounts (code, name, kind, is_money) VALUES
  ('1000','Cash in hand','ASSET',true), ('1010','Main bank account','ASSET',true), ('1020','Second bank account','ASSET',true),
  ('1200','Money owed to the church','ASSET',false), ('1500','Land and buildings','ASSET',false), ('1510','Vehicles and equipment','ASSET',false),
  ('2000','Bills not yet paid','LIABILITY',false), ('2100','Loans','LIABILITY',false),
  ('3000','Opening balances','EQUITY',false),
  ('4000','Tithes','INCOME',false), ('4010','Offerings','INCOME',false), ('4020','Thanksgiving','INCOME',false), ('4030','Building gifts','INCOME',false), ('4040','Missions gifts','INCOME',false), ('4050','Welfare gifts','INCOME',false), ('4900','Other income','INCOME',false),
  ('5000','Salaries and allowances','EXPENSE',false), ('5010','Rent','EXPENSE',false), ('5020','Power, fuel and water','EXPENSE',false), ('5030','Welfare and support','EXPENSE',false), ('5040','Evangelism and missions','EXPENSE',false), ('5050','Music, sound and media','EXPENSE',false), ('5060','Repairs and cleaning','EXPENSE',false), ('5070','Transport','EXPENSE',false), ('5080','Printing and office','EXPENSE',false), ('5090','Guest ministers and events','EXPENSE',false), ('5100','Sent to headquarters','EXPENSE',false), ('5900','Other expenses','EXPENSE',false);

-- Money given for one purpose is kept apart from the rest.
CREATE TABLE funds (id text PRIMARY KEY CHECK (id ~ '^[A-Z]{3,20}$'), name text NOT NULL UNIQUE);
INSERT INTO funds VALUES ('GENERAL','General'), ('BUILDING','Building'), ('MISSIONS','Missions'), ('WELFARE','Welfare');

CREATE FUNCTION books_are_append_only() RETURNS trigger LANGUAGE plpgsql AS
  $$ BEGIN RAISE EXCEPTION 'posted entries cannot be changed; post a reversing entry'; END $$;

CREATE TABLE journal_entries (
  id uuid PRIMARY KEY, -- made on the phone, so sending the same entry twice posts it once
  branch_id uuid NOT NULL REFERENCES units(id),
  number int NOT NULL CHECK (number > 0),
  held_on date NOT NULL,
  kind text NOT NULL CHECK (kind IN ('INCOME','EXPENSE','TRANSFER','JOURNAL','REVERSAL')),
  fund text NOT NULL REFERENCES funds(id),
  description text NOT NULL CHECK (length(trim(description)) BETWEEN 1 AND 300),
  reverses uuid UNIQUE, -- an entry can be reversed once
  currency text NOT NULL DEFAULT 'NGN' CHECK (currency = 'NGN'),
  posted_by uuid NOT NULL REFERENCES users(id),
  posted_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (branch_id, number),
  UNIQUE (id, branch_id),
  FOREIGN KEY (reverses, branch_id) REFERENCES journal_entries (id, branch_id),
  CHECK ((kind = 'REVERSAL') = (reverses IS NOT NULL))
);
CREATE INDEX entries_by_day ON journal_entries (branch_id, held_on DESC, number DESC);

-- Above zero is a debit, below zero a credit. The lines of an entry always add up to zero.
CREATE TABLE journal_lines (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  entry_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  account text NOT NULL REFERENCES accounts(code),
  amount_kobo bigint NOT NULL CHECK (amount_kobo <> 0 AND abs(amount_kobo) <= 100000000000000),
  FOREIGN KEY (entry_id, branch_id) REFERENCES journal_entries (id, branch_id)
);
CREATE INDEX lines_by_entry ON journal_lines (entry_id);
CREATE INDEX lines_by_account ON journal_lines (branch_id, account);

CREATE FUNCTION line_joins_new_entry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT posted_at FROM journal_entries WHERE id = NEW.entry_id) IS DISTINCT FROM now() THEN
    RAISE EXCEPTION 'lines cannot be added to an entry that is already posted' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER new_entries_only BEFORE INSERT ON journal_lines FOR EACH ROW EXECUTE FUNCTION line_joins_new_entry();

CREATE FUNCTION entry_balances() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE n int; total numeric;
BEGIN
  SELECT count(*), coalesce(sum(amount_kobo), 0) INTO n, total FROM journal_lines WHERE entry_id = NEW.id;
  IF n < 2 OR total <> 0 THEN RAISE EXCEPTION 'the two sides of an entry must be equal' USING ERRCODE = 'check_violation'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER balanced AFTER INSERT ON journal_entries DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION entry_balances();
CREATE TRIGGER entries_no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON journal_entries FOR EACH STATEMENT EXECUTE FUNCTION books_are_append_only();
CREATE TRIGGER lines_no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON journal_lines FOR EACH STATEMENT EXECUTE FUNCTION books_are_append_only();

-- Money out is asked for by one person and approved by another. Approval posts the entry.
CREATE TABLE expenses (
  id uuid PRIMARY KEY,
  branch_id uuid NOT NULL REFERENCES units(id),
  spent_on date NOT NULL,
  account text NOT NULL REFERENCES accounts(code),
  paid_from text NOT NULL REFERENCES accounts(code),
  fund text NOT NULL REFERENCES funds(id),
  amount_kobo bigint NOT NULL CHECK (amount_kobo BETWEEN 1 AND 100000000000000),
  currency text NOT NULL DEFAULT 'NGN' CHECK (currency = 'NGN'),
  payee text NOT NULL CHECK (length(trim(payee)) BETWEEN 1 AND 120),
  description text NOT NULL CHECK (length(trim(description)) BETWEEN 1 AND 300),
  receipt_no text CHECK (length(receipt_no) <= 60),
  status text NOT NULL DEFAULT 'WAITING' CHECK (status IN ('WAITING','APPROVED','DECLINED')),
  requested_by uuid NOT NULL REFERENCES users(id),
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_by uuid REFERENCES users(id),
  decided_at timestamptz,
  reason text CHECK (length(reason) <= 300),
  entry_id uuid UNIQUE,
  FOREIGN KEY (entry_id, branch_id) REFERENCES journal_entries (id, branch_id),
  CHECK (decided_by <> requested_by), -- nobody approves their own spending
  CHECK ((status = 'WAITING') = (decided_by IS NULL) AND (status = 'WAITING') = (decided_at IS NULL)),
  CHECK ((status = 'APPROVED') = (entry_id IS NOT NULL)),
  CHECK (status <> 'DECLINED' OR reason IS NOT NULL)
);
CREATE INDEX expenses_by_branch ON expenses (branch_id, status, spent_on DESC);
CREATE FUNCTION decided_expense_stays() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'WAITING' OR (NEW.id, NEW.branch_id, NEW.spent_on, NEW.account, NEW.paid_from, NEW.fund, NEW.amount_kobo, NEW.payee, NEW.description, NEW.requested_by, NEW.requested_at)
     IS DISTINCT FROM (OLD.id, OLD.branch_id, OLD.spent_on, OLD.account, OLD.paid_from, OLD.fund, OLD.amount_kobo, OLD.payee, OLD.description, OLD.requested_by, OLD.requested_at) THEN
    RAISE EXCEPTION 'an expense cannot be changed, only decided once' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER expense_decided_once BEFORE UPDATE ON expenses FOR EACH ROW EXECUTE FUNCTION decided_expense_stays();

CREATE TABLE budgets (
  branch_id uuid NOT NULL REFERENCES units(id),
  year int NOT NULL CHECK (year BETWEEN 2020 AND 2100),
  account text NOT NULL REFERENCES accounts(code),
  amount_kobo bigint NOT NULL CHECK (amount_kobo BETWEEN 0 AND 100000000000000),
  currency text NOT NULL DEFAULT 'NGN' CHECK (currency = 'NGN'),
  updated_by uuid NOT NULL REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (branch_id, year, account)
);

-- The latest row counts. Nothing can be posted on or before that day.
CREATE TABLE book_closings (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  branch_id uuid NOT NULL REFERENCES units(id),
  closed_to date NOT NULL,
  closed_by uuid NOT NULL REFERENCES users(id),
  closed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX closings_by_branch ON book_closings (branch_id, id DESC);

GRANT SELECT ON accounts, funds TO cgmi_app;
GRANT SELECT, INSERT ON journal_entries, journal_lines, book_closings TO cgmi_app;
GRANT SELECT, INSERT, UPDATE ON expenses, budgets TO cgmi_app;
