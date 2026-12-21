import { defineConfig } from "drizzle-kit";
export default defineConfig({
  dialect: "postgresql",
  schema: ["./packages/*/src/adapters/postgres/schema.ts", "./apps/api/src/auth/schema.ts"],
  out: "./infra/migrations",
});
