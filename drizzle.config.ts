import { defineConfig } from "drizzle-kit";
export default defineConfig({
  dialect: "postgresql",
  schema: ["./packages/*/src/adapters/postgres/schema.ts"],
  out: "./infra/migrations",
});
