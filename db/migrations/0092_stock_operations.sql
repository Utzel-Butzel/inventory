-- Physical lots are a subset of bulk stock. Non-lot stock can coexist in each bin.
CREATE TABLE stock_lots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations ON DELETE CASCADE,
  resource_id uuid NOT NULL,
  number varchar(120) NOT NULL,
  expires_on date, supplier text NOT NULL DEFAULT '',
  unit_price_cents integer CHECK (unit_price_cents >= 0),
  currency varchar(3) NOT NULL,
  minimum integer NOT NULL DEFAULT 0 CHECK (minimum >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, resource_id, number),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id,resource_id) REFERENCES resources(organization_id,id)
);

CREATE TABLE stock_lot_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations ON DELETE CASCADE,
  lot_id uuid NOT NULL,
  location_resource_id uuid,
  movement_id uuid REFERENCES stock_movements(id),
  kind text NOT NULL CHECK (kind IN ('allocate','receipt','issue','transfer','count','waste','release')),
  delta integer NOT NULL CHECK (delta <> 0),
  recipient text NOT NULL DEFAULT '',
  note text NOT NULL DEFAULT '',
  actor text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, lot_id) REFERENCES stock_lots(organization_id,id),
  FOREIGN KEY (organization_id, location_resource_id) REFERENCES resources(organization_id,id)
);
CREATE INDEX lot_entries_by_lot ON stock_lot_entries(organization_id,lot_id,location_resource_id);
CREATE INDEX lot_entries_by_movement ON stock_lot_entries(movement_id);
CREATE VIEW stock_lot_positions AS
  SELECT organization_id,lot_id,location_resource_id,sum(delta)::int quantity
  FROM stock_lot_entries GROUP BY organization_id,lot_id,location_resource_id HAVING sum(delta) <> 0;

-- Other writers (orders, scanners, imports, loans, etc.) may only consume the
-- untracked remainder. Check at commit so both ledgers can change atomically.
CREATE FUNCTION check_lot_coverage() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE org uuid; item uuid; total integer;
BEGIN
  org := COALESCE(NEW.organization_id,OLD.organization_id);
  IF TG_TABLE_NAME = 'resources' THEN item := NEW.id;
  ELSIF TG_TABLE_NAME = 'stock_lot_entries' THEN
    SELECT resource_id INTO item FROM stock_lots WHERE id = NEW.lot_id;
  ELSE item := COALESCE(NEW.resource_id,OLD.resource_id); END IF;
  IF NOT EXISTS (SELECT FROM stock_lots WHERE organization_id=org AND resource_id=item) THEN RETURN NULL; END IF;
  SELECT quantity INTO total FROM resources WHERE id=item AND organization_id=org FOR UPDATE;
  IF total IS NULL THEN RETURN NULL; END IF;
  IF EXISTS (
    SELECT FROM stock_lots l JOIN stock_lot_positions p ON p.lot_id=l.id AND p.organization_id=l.organization_id
    LEFT JOIN stock_location_balances b ON b.organization_id=org AND b.resource_id=item AND b.location_resource_id=p.location_resource_id
    WHERE l.organization_id=org AND l.resource_id=item
    GROUP BY p.location_resource_id,b.quantity
    HAVING min(p.quantity)<0 OR sum(p.quantity) > CASE WHEN p.location_resource_id IS NULL
      THEN total - (SELECT coalesce(sum(quantity),0) FROM stock_location_balances WHERE organization_id=org AND resource_id=item)
      ELSE coalesce(b.quantity,0) END
    OR EXISTS (SELECT FROM stock_settings WHERE resource_id=item AND tracking_mode='serialized')
  ) THEN RAISE EXCEPTION 'LOT_STOCK_CONFLICT' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER lot_item_guard AFTER UPDATE OF quantity ON resources
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_lot_coverage();
CREATE CONSTRAINT TRIGGER lot_location_guard AFTER INSERT OR UPDATE OR DELETE ON stock_location_balances
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_lot_coverage();
CREATE CONSTRAINT TRIGGER lot_setting_guard AFTER UPDATE OF tracking_mode OR INSERT ON stock_settings
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_lot_coverage();
CREATE CONSTRAINT TRIGGER lot_entry_guard AFTER INSERT ON stock_lot_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_lot_coverage();

CREATE TABLE count_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations ON DELETE CASCADE,
  title text NOT NULL, kind text NOT NULL CHECK(kind IN ('full','cycle','spot')),
  blind boolean NOT NULL, tolerance_units integer NOT NULL CHECK(tolerance_units>=0),
  tolerance_percent numeric NOT NULL CHECK(tolerance_percent BETWEEN 0 AND 100),
  state text NOT NULL DEFAULT 'open' CHECK(state IN ('open','paused','closed','cancelled')),
  lead text NOT NULL, participants text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(), closed_at timestamptz,
  UNIQUE (organization_id,id)
);
CREATE TABLE count_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations ON DELETE CASCADE,
  session_id uuid NOT NULL, resource_id uuid NOT NULL, location_resource_id uuid, lot_id uuid,
  label text NOT NULL, code text NOT NULL, location_name text, lot_number text,
  serialized boolean NOT NULL, expected integer NOT NULL, counted integer CHECK (counted>=0),
  version integer NOT NULL DEFAULT 0, counted_by text, counted_at timestamptz, approved_by text, approved_at timestamptz,
  CHECK ((approved_by IS NULL) = (approved_at IS NULL)),
  note text NOT NULL DEFAULT '',
  FOREIGN KEY (organization_id,session_id) REFERENCES count_sessions(organization_id,id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id,resource_id) REFERENCES resources(organization_id,id),
  FOREIGN KEY (organization_id,location_resource_id) REFERENCES resources(organization_id,id),
  FOREIGN KEY (organization_id,lot_id) REFERENCES stock_lots(organization_id,id)
);
CREATE INDEX session_lines ON count_lines(organization_id,session_id,resource_id);

CREATE TABLE inspection_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations ON DELETE CASCADE,
  title text NOT NULL, checklist text[] NOT NULL, interval_days integer NOT NULL CHECK(interval_days>0),
  meter_interval integer CHECK(meter_interval>0), meter_unit text NOT NULL,
  UNIQUE (organization_id,id)
);
CREATE TABLE inspection_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations ON DELETE CASCADE,
  template_id uuid NOT NULL, resource_id uuid NOT NULL, unit_id uuid,
  assignee text NOT NULL, due_on date NOT NULL,
  meter integer NOT NULL CHECK (meter>=0), next_meter bigint,
  state text NOT NULL DEFAULT 'scheduled' CHECK(state IN ('scheduled','repair','retest','archived')),
  version integer NOT NULL DEFAULT 0,
  FOREIGN KEY (organization_id,template_id) REFERENCES inspection_templates(organization_id,id),
  FOREIGN KEY (organization_id,resource_id) REFERENCES resources(organization_id,id),
  FOREIGN KEY (organization_id,unit_id) REFERENCES stock_units(organization_id,id),
  UNIQUE (organization_id,id)
);
CREATE INDEX inspection_holds ON inspection_plans(organization_id,resource_id,unit_id) WHERE state IN ('repair','retest');
CREATE UNIQUE INDEX inspection_active_plan ON inspection_plans(organization_id,resource_id,template_id,coalesce(unit_id,resource_id)) WHERE state <> 'archived';
CREATE TABLE inspection_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations ON DELETE CASCADE,
  plan_id uuid NOT NULL, kind text NOT NULL CHECK(kind IN ('pass','fail','repair','meter','import','assign')),
  actor text NOT NULL, assignee text NOT NULL, meter integer NOT NULL,
  note text NOT NULL DEFAULT '', results jsonb NOT NULL DEFAULT '[]',
  cost_cents integer NOT NULL DEFAULT 0 CHECK(cost_cents>=0), currency varchar(3) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  performed_on date NOT NULL,
  FOREIGN KEY (organization_id,plan_id) REFERENCES inspection_plans(organization_id,id)
);
CREATE INDEX inspection_history ON inspection_records(organization_id,plan_id,created_at);

-- A failed inspection puts the affected device on hold until a successful retest.
CREATE FUNCTION check_inspection_hold() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE item uuid; device uuid;
BEGIN
  IF TG_TABLE_NAME='inventory_assignments' THEN
    IF NEW.status <> 'active' OR NEW.kind='reservation' THEN RETURN NEW; END IF;
    item := NEW.resource_id; device := NEW.stock_unit_id;
  ELSIF TG_TABLE_NAME='stock_units' THEN
    IF NEW.status = OLD.status OR NEW.status NOT IN ('in-use','consumed','reserved') THEN RETURN NEW; END IF;
    item := NEW.resource_id; device := NEW.id;
  ELSE
    IF NEW.delta >= 0 OR NEW.type IN ('inventory-count','adjustment','waste') THEN RETURN NEW; END IF;
    item := NEW.resource_id; device := NEW.unit_id;
  END IF;
  IF EXISTS (SELECT FROM inspection_plans WHERE organization_id=NEW.organization_id
    AND resource_id=item AND (unit_id IS NULL OR unit_id=device) AND state IN ('repair','retest'))
  THEN RAISE EXCEPTION 'INSPECTION_HOLD' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER inspection_checkout BEFORE INSERT OR UPDATE OF kind,status ON inventory_assignments
  FOR EACH ROW EXECUTE FUNCTION check_inspection_hold();
CREATE TRIGGER inspection_unit BEFORE UPDATE OF status ON stock_units
  FOR EACH ROW EXECUTE FUNCTION check_inspection_hold();
CREATE TRIGGER inspection_issue BEFORE INSERT ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION check_inspection_hold();

CREATE TABLE stock_operation_requests (
  organization_id uuid NOT NULL REFERENCES organizations ON DELETE CASCADE,
  id uuid NOT NULL, request_hash text NOT NULL, result_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id,id)
);
