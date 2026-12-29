ALTER TABLE room_bookings ADD COLUMN provider_writable boolean NOT NULL DEFAULT false;
ALTER TABLE room_bookings ADD COLUMN attendee_responses jsonb NOT NULL DEFAULT '{}';
ALTER TABLE room_bookings ADD COLUMN rsvp_secret uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE room_bookings DROP CONSTRAINT room_bookings_pending_action_check;
ALTER TABLE room_bookings ADD CONSTRAINT room_bookings_pending_action_check CHECK(pending_action IN ('create','extend','cancel','end','edit','move'));
CREATE TABLE booking_room_transfers (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
 booking_id uuid NOT NULL UNIQUE REFERENCES room_bookings(id) ON DELETE CASCADE,
 resource_id uuid NOT NULL,
 starts_at timestamptz NOT NULL,
 ends_at timestamptz NOT NULL,
 old_calendar_id uuid REFERENCES booking_calendars(id) ON DELETE RESTRICT,
 old_remote_id text,
 old_remote_uid text,
 old_local_invitation jsonb,
 destination_remote_id text,
 destination_remote_uid text,
 destination_applied boolean NOT NULL DEFAULT false,
 destination_accepted boolean NOT NULL DEFAULT false,
 FOREIGN KEY (organization_id,resource_id) REFERENCES bookable_resources(organization_id,resource_id) ON DELETE RESTRICT
);
CREATE INDEX booking_transfers_room_idx ON booking_room_transfers(organization_id,resource_id,starts_at,ends_at);
CREATE TRIGGER booking_transfers_notify AFTER INSERT OR UPDATE OR DELETE ON booking_room_transfers FOR EACH ROW EXECUTE FUNCTION booking_changed_notify();
-- Room changes also revise calendar invitations. Timing changes require a new RSVP;
-- retain existing responses when only the title or reminder is adjusted.
CREATE OR REPLACE FUNCTION booking_mail_revision() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF ROW(NEW.title,NEW.resource_id,NEW.starts_at,NEW.ends_at,NEW.status,NEW.attendee_emails,NEW.reminder_minutes,NEW.pending_action) IS DISTINCT FROM ROW(OLD.title,OLD.resource_id,OLD.starts_at,OLD.ends_at,OLD.status,OLD.attendee_emails,OLD.reminder_minutes,OLD.pending_action) THEN NEW.mail_revision=OLD.mail_revision+1; END IF;
 IF NEW.calendar_id IS NULL THEN
  IF ROW(NEW.resource_id,NEW.starts_at,NEW.ends_at) IS DISTINCT FROM ROW(OLD.resource_id,OLD.starts_at,OLD.ends_at) THEN NEW.attendee_responses='{}'::jsonb; NEW.rsvp_secret=gen_random_uuid();
  ELSE SELECT coalesce(jsonb_object_agg(key,value),'{}'::jsonb) INTO NEW.attendee_responses FROM jsonb_each(NEW.attendee_responses) WHERE NEW.attendee_emails ? key; END IF;
 END IF;
 RETURN NEW;
END $$;
