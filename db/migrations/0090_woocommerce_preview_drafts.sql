-- Isolated configuration only. No order, stock or webhook state is migrated.
CREATE TABLE "woocommerce_preview_drafts" (
  "organization_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "connection_id" uuid PRIMARY KEY,
  "store_url" varchar(2048) NOT NULL,
  "revision" integer NOT NULL CHECK ("revision" > 0),
  "draft" jsonb NOT NULL CHECK (jsonb_typeof("draft") = 'object'),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_by" varchar(320) NOT NULL,
  CONSTRAINT "woocommerce_preview_connection_fk"
    FOREIGN KEY ("organization_id", "connection_id")
    REFERENCES "woocommerce_connections" ("organization_id", "id") ON DELETE CASCADE
);
