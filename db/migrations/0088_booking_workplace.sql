ALTER TABLE bookable_resources ADD COLUMN building text NOT NULL DEFAULT '';
ALTER TABLE bookable_resources ADD COLUMN floor text NOT NULL DEFAULT '';
ALTER TABLE bookable_resources ADD COLUMN kind text NOT NULL DEFAULT 'room' CHECK(kind IN ('room','desk','parking','equipment'));
ALTER TABLE bookable_resources ADD COLUMN inherit_policy boolean NOT NULL DEFAULT true;
-- Existing explicit room policies keep their behavior; empty policies inherit defaults.
UPDATE bookable_resources SET inherit_policy=false WHERE policy <> '{}'::jsonb;
CREATE TABLE booking_policy_scopes (
 organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
 building text NOT NULL DEFAULT '',
 policy jsonb NOT NULL DEFAULT '{}',
 PRIMARY KEY(organization_id,building)
);
CREATE TRIGGER booking_policy_scopes_notify AFTER INSERT OR UPDATE OR DELETE ON booking_policy_scopes FOR EACH ROW EXECUTE FUNCTION booking_changed_notify();
ALTER TABLE booking_room_transfers ADD COLUMN disposition text NOT NULL DEFAULT 'complete' CHECK(disposition IN ('complete','rollback','cancel'));
ALTER TABLE booking_room_transfers ADD COLUMN original_booking jsonb;
CREATE INDEX booking_report_window_idx ON room_bookings(organization_id,starts_at,ends_at);
CREATE FUNCTION booking_resource_notify() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM bookable_resources WHERE organization_id=NEW.organization_id AND resource_id=NEW.id) THEN
  PERFORM pg_notify('inventory_booking_changed',NEW.organization_id::text);
 END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER booking_resource_status_notify AFTER UPDATE OF status,name,location ON resources FOR EACH ROW EXECUTE FUNCTION booking_resource_notify();
