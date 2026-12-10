CREATE TABLE bookable_resources (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  resource_id uuid NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  PRIMARY KEY (organization_id, resource_id),
  FOREIGN KEY (organization_id, resource_id) REFERENCES resources(organization_id, id) ON DELETE CASCADE
);

CREATE TABLE room_bookings (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  resource_id uuid NOT NULL,
  title varchar(160) NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'confirmed',
  checked_in_at timestamptz,
  organizer varchar(240) NOT NULL,
  created_by varchar(320) NOT NULL,
  request_hash varchar(64) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, resource_id) REFERENCES bookable_resources(organization_id, resource_id) ON DELETE CASCADE,
  CHECK (ends_at > starts_at AND ends_at <= starts_at + interval '24 hours'),
  CHECK (status IN ('confirmed', 'cancelled', 'ended'))
);
CREATE INDEX room_bookings_schedule_idx ON room_bookings (organization_id, resource_id, starts_at, ends_at) WHERE status = 'confirmed';
