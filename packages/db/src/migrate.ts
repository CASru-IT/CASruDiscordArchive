import { migrate } from "drizzle-orm/postgres-js/migrator";
import { connect } from "./index.js";

const { sql, db } = connect();
try {
  await migrate(db, { migrationsFolder: "infra/migrations" });
} finally {
  await sql.end();
}
