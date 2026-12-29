CREATE TABLE units (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_id uuid REFERENCES units(id),
  level text NOT NULL CHECK (level IN ('HQ','NATIONAL','REGION','BRANCH')),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
  churchapps_church_id text UNIQUE,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((level = 'HQ') = (parent_id IS NULL)),
  CHECK (churchapps_church_id IS NULL OR level = 'BRANCH')
);
CREATE UNIQUE INDEX one_hq ON units (level) WHERE level = 'HQ';
CREATE UNIQUE INDEX unique_name_under_parent ON units (parent_id, lower(name));

CREATE FUNCTION unit_rank(l text) RETURNS int LANGUAGE sql IMMUTABLE AS
  $$ SELECT array_position(ARRAY['HQ','NATIONAL','REGION','BRANCH'], l) $$;

-- A parent must sit higher in the tree, so loops are impossible. Moving a unit is not supported yet.
CREATE FUNCTION check_unit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.parent_id IS DISTINCT FROM OLD.parent_id OR NEW.level <> OLD.level) THEN
    RAISE EXCEPTION 'a unit cannot be moved or change level' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.parent_id IS NOT NULL AND (SELECT unit_rank(level) FROM units WHERE id = NEW.parent_id) >= unit_rank(NEW.level) THEN
    RAISE EXCEPTION 'the parent must be at a higher level' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER units_check BEFORE INSERT OR UPDATE ON units FOR EACH ROW EXECUTE FUNCTION check_unit();

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  churchapps_user_id text NOT NULL UNIQUE,
  display_name text NOT NULL,
  disabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE role_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  unit_id uuid NOT NULL REFERENCES units(id),
  role text NOT NULL CHECK (role IN ('HQ_ADMIN','REGIONAL_OVERSEER','BRANCH_PASTOR','BRANCH_ADMIN','FINANCE_OFFICER','FOLLOW_UP_WORKER','MEMBER')),
  granted_by uuid REFERENCES users(id),
  granted_at timestamptz NOT NULL DEFAULT now(),
  revoked_by uuid REFERENCES users(id),
  revoked_at timestamptz
);
CREATE UNIQUE INDEX one_active_assignment ON role_assignments (user_id, unit_id, role) WHERE revoked_at IS NULL;

CREATE FUNCTION check_role_level() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE l text := (SELECT level FROM units WHERE id = NEW.unit_id);
BEGIN
  IF NOT (CASE NEW.role WHEN 'HQ_ADMIN' THEN l = 'HQ' WHEN 'REGIONAL_OVERSEER' THEN l IN ('NATIONAL','REGION') ELSE l = 'BRANCH' END) THEN
    RAISE EXCEPTION 'role % cannot be given at level %', NEW.role, l USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER role_level_check BEFORE INSERT OR UPDATE ON role_assignments FOR EACH ROW EXECUTE FUNCTION check_role_level();

-- Every unit a user may reach through the given roles: where the role is held, and everything below it.
CREATE FUNCTION allowed_units(p_user uuid, p_roles text[]) RETURNS SETOF uuid LANGUAGE sql STABLE AS $$
  WITH RECURSIVE allowed(id) AS (
    SELECT ra.unit_id FROM role_assignments ra JOIN users u ON u.id = ra.user_id
    WHERE ra.user_id = p_user AND ra.role = ANY(p_roles) AND ra.revoked_at IS NULL AND NOT u.disabled
    UNION
    SELECT c.id FROM units c JOIN allowed a ON c.parent_id = a.id
  ) SELECT id FROM allowed
$$;

CREATE TABLE audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  actor_user_id uuid REFERENCES users(id),
  action text NOT NULL,
  entity text NOT NULL,
  entity_id uuid NOT NULL,
  branch_id uuid REFERENCES units(id),
  before jsonb,
  after jsonb
);
CREATE INDEX audit_by_branch ON audit_log (branch_id, id DESC);

CREATE FUNCTION audit_is_append_only() RETURNS trigger LANGUAGE plpgsql AS
  $$ BEGIN RAISE EXCEPTION 'the audit log cannot be changed'; END $$;
CREATE TRIGGER audit_no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON audit_log FOR EACH STATEMENT EXECUTE FUNCTION audit_is_append_only();

-- The running service cannot delete anything, or alter the audit log.
GRANT USAGE ON SCHEMA public TO cgmi_app;
GRANT SELECT, INSERT, UPDATE ON units, users, role_assignments TO cgmi_app;
GRANT SELECT, INSERT ON audit_log TO cgmi_app;
