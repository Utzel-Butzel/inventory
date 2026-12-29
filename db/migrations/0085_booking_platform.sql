ALTER TABLE bookable_resources ADD COLUMN policy jsonb NOT NULL DEFAULT '{}';
ALTER TABLE bookable_resources ADD COLUMN capacity integer;
ALTER TABLE bookable_resources ADD COLUMN features text NOT NULL DEFAULT '';

CREATE TABLE booking_preferences (
  organization_id uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  public_booking_enabled boolean NOT NULL DEFAULT false
);
CREATE TABLE booking_displays (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name varchar(160) NOT NULL,
  secret text NOT NULL,
  options jsonb NOT NULL DEFAULT '{}',
  UNIQUE(organization_id,id)
);
CREATE TABLE booking_display_resources (
  organization_id uuid NOT NULL,
  display_id uuid NOT NULL,
  resource_id uuid NOT NULL,
  PRIMARY KEY(display_id,resource_id),
  FOREIGN KEY(organization_id,display_id) REFERENCES booking_displays(organization_id,id) ON DELETE CASCADE,
  FOREIGN KEY(organization_id,resource_id) REFERENCES bookable_resources(organization_id,resource_id) ON DELETE CASCADE
);
CREATE TABLE booking_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name varchar(160) NOT NULL,
  provider varchar(16) NOT NULL CHECK(provider IN ('google','microsoft','ical')),
  workspace boolean NOT NULL DEFAULT false,
  encrypted_credentials text NOT NULL,
  UNIQUE(organization_id,id)
);
CREATE TABLE booking_calendars (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  resource_id uuid NOT NULL,
  remote_id text NOT NULL,
  mode varchar(16) NOT NULL CHECK(mode IN ('direct','room','read-only')),
  time_zone text NOT NULL DEFAULT 'Europe/Berlin',
  last_synced_at timestamptz,
  last_error text,
  synced_from timestamptz,
  synced_to timestamptz,
  UNIQUE(organization_id,id),
  UNIQUE(organization_id,resource_id),
  UNIQUE(connection_id,remote_id),
  FOREIGN KEY(organization_id,connection_id) REFERENCES booking_connections(organization_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(organization_id,resource_id) REFERENCES bookable_resources(organization_id,resource_id) ON DELETE CASCADE
);
CREATE TABLE booking_oauth_states (
  hash varchar(64) PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  actor text NOT NULL,
  provider varchar(16) NOT NULL,
  workspace boolean NOT NULL,
  encrypted_verifier text NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE TABLE booking_rate_limits (
  key varchar(64) PRIMARY KEY,
  count integer NOT NULL DEFAULT 1,
  resets_at timestamptz NOT NULL
);
ALTER TABLE room_bookings ADD COLUMN series_id uuid;
ALTER TABLE room_bookings ADD COLUMN source varchar(16) NOT NULL DEFAULT 'local' CHECK(source IN ('local','provider'));
ALTER TABLE room_bookings ADD COLUMN calendar_id uuid;
ALTER TABLE room_bookings ADD COLUMN remote_id text;
ALTER TABLE room_bookings ADD COLUMN remote_uid text;
ALTER TABLE room_bookings ADD COLUMN sync_state varchar(16) NOT NULL DEFAULT 'local' CHECK(sync_state IN ('local','pending','synced','error'));
ALTER TABLE room_bookings ADD COLUMN sync_error text;
ALTER TABLE room_bookings ADD COLUMN sync_attempts integer NOT NULL DEFAULT 0;
ALTER TABLE room_bookings ADD COLUMN sync_after timestamptz;
ALTER TABLE room_bookings ADD COLUMN check_in_deadline timestamptz;
ALTER TABLE room_bookings ADD COLUMN attendee_count integer NOT NULL DEFAULT 0;
ALTER TABLE room_bookings ADD COLUMN released_at timestamptz;
ALTER TABLE room_bookings ADD CONSTRAINT room_bookings_calendar_fk FOREIGN KEY(organization_id,calendar_id) REFERENCES booking_calendars(organization_id,id) ON DELETE RESTRICT;
ALTER TABLE room_bookings DROP CONSTRAINT room_bookings_check;
ALTER TABLE room_bookings ADD CONSTRAINT room_bookings_window_check CHECK(ends_at > starts_at AND (source='provider' OR calendar_id IS NOT NULL OR ends_at <= starts_at + interval '24 hours'));
CREATE UNIQUE INDEX room_bookings_remote_unique ON room_bookings(calendar_id,remote_id) WHERE remote_id IS NOT NULL;
CREATE INDEX room_bookings_series_idx ON room_bookings(organization_id,series_id);
CREATE INDEX room_bookings_sync_idx ON room_bookings(sync_after) WHERE sync_state IN ('pending','error');

ALTER TABLE room_bookings ADD COLUMN pending_action varchar(16) CHECK(pending_action IN ('create','extend','cancel','end'));
ALTER TABLE room_bookings ADD COLUMN pending_ends_at timestamptz;
