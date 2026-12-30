import { defineConfig } from "drizzle-kit";

export default defineConfig({
  out: "./db/migrations",
  schema: ["./db/schema.ts", "./db/booking-schema.ts", "./db/stock-operations-schema.ts"],
  dialect: "postgresql",
  dbCredentials: {
    url:
      process.env.DATABASE_URL ??
      "postgresql://inventory:inventory@localhost:5432/inventory",
  },
});
