ALTER TABLE label_printers
  ADD COLUMN opengate boolean NOT NULL DEFAULT false,
  ADD COLUMN pairing_expires_at timestamptz,
  ADD CONSTRAINT opengate_printer_kind CHECK (NOT opengate OR kind = 'ptouch'),
  ADD CONSTRAINT opengate_pending CHECK (pairing_expires_at IS NULL OR opengate);
