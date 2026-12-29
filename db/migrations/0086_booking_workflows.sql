ALTER TABLE room_bookings ADD COLUMN remote_write_applied boolean NOT NULL DEFAULT false;
ALTER TABLE room_bookings DROP CONSTRAINT room_bookings_pending_action_check;
ALTER TABLE room_bookings ADD CONSTRAINT room_bookings_pending_action_check CHECK(pending_action IN ('create','extend','cancel','end','edit'));
ALTER TABLE room_bookings ADD COLUMN attendee_emails jsonb NOT NULL DEFAULT '[]';
ALTER TABLE room_bookings ADD COLUMN reminder_minutes integer CHECK(reminder_minutes BETWEEN 1 AND 10080);
ALTER TABLE room_bookings ADD COLUMN pending_edit jsonb;
ALTER TABLE room_bookings ADD COLUMN recurrence jsonb;
ALTER TABLE room_bookings ADD COLUMN mail_revision integer NOT NULL DEFAULT 0;
CREATE TABLE booking_commands(id uuid PRIMARY KEY, organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE, request_hash text NOT NULL, result jsonb NOT NULL);
CREATE TABLE booking_mail_jobs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,booking_id uuid NOT NULL REFERENCES room_bookings(id) ON DELETE CASCADE,revision integer NOT NULL,kind text NOT NULL,recipient text NOT NULL,due_at timestamptz NOT NULL,payload jsonb NOT NULL,attempts integer NOT NULL DEFAULT 0,last_error text,completed_at timestamptz,UNIQUE(booking_id,revision,kind,recipient));
CREATE INDEX booking_mail_due_idx ON booking_mail_jobs(due_at) WHERE completed_at IS NULL;
CREATE TABLE booking_calendar_watches(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),calendar_id uuid NOT NULL REFERENCES booking_calendars(id) ON DELETE CASCADE,provider text NOT NULL,secret text NOT NULL,remote_id text,resource_id text,expires_at timestamptz NOT NULL,last_error text,UNIQUE(calendar_id));
CREATE TABLE booking_push_pairings(hash text PRIMARY KEY,organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,display_id uuid NOT NULL REFERENCES booking_displays(id) ON DELETE CASCADE,expires_at timestamptz NOT NULL);
CREATE TABLE booking_paper_connections(id text PRIMARY KEY,organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,display_id uuid NOT NULL REFERENCES booking_displays(id) ON DELETE CASCADE,paper_id text NOT NULL,name text NOT NULL,encrypted_credentials text NOT NULL,last_fingerprint text,pending_fingerprint text,last_message_id text,last_request_id text,last_state text,last_error text,retry_at timestamptz,last_pushed_at timestamptz);
CREATE TABLE booking_paper_events(id text PRIMARY KEY,connection_id text NOT NULL REFERENCES booking_paper_connections(id) ON DELETE CASCADE,payload jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
CREATE FUNCTION booking_mail_revision() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF TG_OP='UPDATE' AND ROW(NEW.title,NEW.starts_at,NEW.ends_at,NEW.status,NEW.attendee_emails,NEW.reminder_minutes,NEW.pending_action) IS DISTINCT FROM ROW(OLD.title,OLD.starts_at,OLD.ends_at,OLD.status,OLD.attendee_emails,OLD.reminder_minutes,OLD.pending_action) THEN NEW.mail_revision=OLD.mail_revision+1; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER booking_mail_revision_trigger BEFORE UPDATE ON room_bookings FOR EACH ROW EXECUTE FUNCTION booking_mail_revision();
CREATE FUNCTION booking_mail_enqueue() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE recipient text; previous_emails jsonb; payload jsonb; recipients jsonb;
BEGIN
 IF NEW.source<>'local' OR NEW.pending_action IS NOT NULL THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND OLD.mail_revision=NEW.mail_revision THEN RETURN NEW; END IF;
 previous_emails=CASE WHEN TG_OP='UPDATE' THEN OLD.attendee_emails ELSE '[]'::jsonb END;
 payload=jsonb_build_object('id',NEW.id,'title',NEW.title,'startsAt',NEW.starts_at,'endsAt',NEW.ends_at,'organizer',NEW.organizer,'room',(SELECT name FROM resources WHERE id=NEW.resource_id AND organization_id=NEW.organization_id),'revision',NEW.mail_revision);
 IF NEW.calendar_id IS NULL THEN
  recipients=NEW.attendee_emails || previous_emails;
  FOR recipient IN SELECT DISTINCT jsonb_array_elements_text(recipients) LOOP
   INSERT INTO booking_mail_jobs(organization_id,booking_id,revision,kind,recipient,due_at,payload) VALUES(NEW.organization_id,NEW.id,NEW.mail_revision,CASE WHEN NEW.status<>'confirmed' OR NOT (NEW.attendee_emails ? recipient) THEN 'cancel' ELSE 'invite' END,recipient,now(),payload) ON CONFLICT DO NOTHING;
  END LOOP;
 END IF;
 IF NEW.status='confirmed' AND NEW.reminder_minutes IS NOT NULL THEN
  FOR recipient IN SELECT jsonb_array_elements_text(NEW.attendee_emails) LOOP
   INSERT INTO booking_mail_jobs(organization_id,booking_id,revision,kind,recipient,due_at,payload) VALUES(NEW.organization_id,NEW.id,NEW.mail_revision,'reminder',recipient,NEW.starts_at-make_interval(mins=>NEW.reminder_minutes),payload) ON CONFLICT DO NOTHING;
  END LOOP;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER booking_mail_enqueue_trigger AFTER INSERT OR UPDATE ON room_bookings FOR EACH ROW EXECUTE FUNCTION booking_mail_enqueue();
CREATE FUNCTION booking_changed_notify() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE rowdata jsonb;
BEGIN
 IF TG_OP='UPDATE' AND (to_jsonb(NEW)-'updated_at'-'sync_after'-'sync_attempts') IS NOT DISTINCT FROM (to_jsonb(OLD)-'updated_at'-'sync_after'-'sync_attempts') THEN RETURN NULL; END IF;
 rowdata=CASE WHEN TG_OP='DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
 PERFORM pg_notify('inventory_booking_changed',rowdata->>'organization_id');
 RETURN NULL;
END $$;
CREATE TRIGGER room_bookings_notify AFTER INSERT OR UPDATE OR DELETE ON room_bookings FOR EACH ROW EXECUTE FUNCTION booking_changed_notify();
CREATE TRIGGER booking_displays_notify AFTER INSERT OR UPDATE OR DELETE ON booking_displays FOR EACH ROW EXECUTE FUNCTION booking_changed_notify();
CREATE TRIGGER bookable_resources_notify AFTER INSERT OR UPDATE OR DELETE ON bookable_resources FOR EACH ROW EXECUTE FUNCTION booking_changed_notify();
CREATE TRIGGER booking_preferences_notify AFTER INSERT OR UPDATE OR DELETE ON booking_preferences FOR EACH ROW EXECUTE FUNCTION booking_changed_notify();
