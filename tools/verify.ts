import { strict as assert } from "node:assert";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import "./connection.integration.ts";
import { login, verifyAuth } from "./auth.integration.ts";
import { verifyJobRequest } from "./backfill.integration.ts";
import { environment, sessionId } from "./environment.ts";
import { verifyGaps } from "./gaps.integration.ts";
import { verifyHistory } from "./history.integration.ts";
import { verifyResume } from "./resume.integration.ts";
import { verifySearch } from "./search-recovery.integration.ts";

export async function verify() {
  const first = environment(sessionId("verify"));
  const second = environment(sessionId("verify"));
  const query = (s: typeof first, sql: string) =>
    s.compose(
      "exec",
      "-T",
      "db",
      "psql",
      "-U",
      "archive",
      "-d",
      "archive",
      "-At",
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      sql,
    );
  const attachment = (s: typeof first, script: string) =>
    s.compose("exec", "-T", "api", "node", "-e", script);
  const search = (s: typeof first, ...args: string[]) =>
    s.compose("exec", "-T", "search", "curl", "-fsS", ...args);
  const index = "http://localhost:9200/probe/_doc/1";
  try {
    first.build();
    const preview = environment(sessionId("pr"));
    try {
      mkdirSync(preview.dir, { recursive: true, mode: 0o700 });
      writeFileSync(preview.adminSecret, "previous-local-password", { mode: 0o444, flag: "wx" });
      const url = await preview.up(first.image, ["web"]);
      assert.ok(readFileSync(preview.adminSecret, "utf8").trim() === "0000");
      assert.equal((await login(url, "0000")).status, 200);
    } finally {
      preview.dispose();
    }
    const firstUrl = await first.up();
    assert.match(
      search(first, "http://localhost:9200/_cat/plugins?h=component"),
      /analysis-kuromoji/,
    );
    assert.match(search(first, "http://localhost:9200/_cat/plugins?h=component"), /opensearch-knn/);
    const migrations = query(first, "SELECT count(*) FROM drizzle.__drizzle_migrations");
    assert.ok(Number(migrations) > 0);
    first.compose("stop", "bot");
    for (const suite of [
      "opensearch",
      "indexing",
      "storage",
      "files",
      "erasure",
      "vectors",
      "vector-jobs",
      "vector-updates",
      "search",
      "export",
    ])
      first.compose(
        "exec",
        "-T",
        "-e",
        "APP_ENV=verify",
        "api",
        "node",
        `tools/${suite}.integration.ts`,
      );
    first.compose("start", "bot");
    await verifyAuth(firstUrl, first.adminSecret, () =>
      query(first, "UPDATE admin_sessions SET expires_at = now() - interval '1 minute'"),
    );
    // Keep the consumer stopped while comparing the untouched queue across an API restart.
    first.compose("stop", "bot");
    const checkJobs = await verifyJobRequest(
      firstUrl,
      readFileSync(first.adminSecret, "utf8").trim(),
      (sql) => query(first, sql),
    );
    first.compose("restart", "--no-deps", "api");
    first.compose("up", "--wait", "--no-deps", "api");
    checkJobs();
    query(first, "CREATE TABLE test_probe(id int); INSERT INTO test_probe VALUES(1)");
    attachment(first, "require('node:fs').writeFileSync('/attachments/probe','synthetic')");
    search(first, "-X", "PUT", "http://localhost:9200/probe");
    search(
      first,
      "-H",
      "Content-Type: application/json",
      "-X",
      "PUT",
      `${index}?refresh=true`,
      "-d",
      '{"value":"synthetic"}',
    );
    const secondUrl = await second.up(first.image);
    assert.notEqual(firstUrl, secondUrl);
    await verifySearch(second, secondUrl, (sql) => query(second, sql));
    second.compose(
      "exec",
      "-T",
      "-e",
      "APP_ENV=verify",
      "bot",
      "node",
      "tools/rebuild.integration.ts",
    );
    await verifyHistory(secondUrl, readFileSync(second.adminSecret, "utf8").trim(), (sql) =>
      query(second, sql),
    );
    await verifyResume(second, secondUrl, (sql) => query(second, sql));
    await verifyGaps(second, secondUrl, (sql) => query(second, sql));
    const password = readFileSync(first.adminSecret, "utf8").trim();
    const other = readFileSync(second.adminSecret, "utf8").trim();
    assert.ok(password.length >= 16 && other.length >= 16 && password !== other);
    const session = await login(firstUrl, password);
    assert.equal(session.status, 200);
    const cookie = session.headers.get("set-cookie")?.split(";")[0]?.split("=")[1];
    assert.ok(cookie);
    for (const url of [firstUrl, secondUrl]) {
      const headers: { cookie: string } = {
        cookie: `casru_session_${new URL(url).port}=${cookie}`,
      };
      const response = await fetch(`${url}/api/guilds`, { headers });
      assert.equal(response.status, url === firstUrl ? 200 : 401);
    }
    assert.notEqual(readFileSync(first.secret, "utf8"), readFileSync(second.secret, "utf8"));
    assert.equal(query(second, "SELECT to_regclass('public.test_probe')"), "");
    attachment(second, "process.exit(Number(require('node:fs').existsSync('/attachments/probe')))");
    assert.equal(
      JSON.parse(search(second, "http://localhost:9200/_cat/indices/probe*?format=json")).length,
      0,
    );
    first.down();
    assert.ok((await fetch(`${secondUrl}/api/health`)).ok);
    await first.up();
    assert.equal(query(first, "SELECT count(*) FROM drizzle.__drizzle_migrations"), migrations);
    assert.equal(query(first, "SELECT id FROM test_probe"), "1");
    assert.equal(
      attachment(
        first,
        "console.log(require('node:fs').readFileSync('/attachments/probe','utf8'))",
      ),
      "synthetic",
    );
    assert.equal(JSON.parse(search(first, index))._source.value, "synthetic");
    console.log("OK: migrations, isolation, PostgreSQL, OpenSearch, attachments, restart");
  } finally {
    try {
      second.dispose();
    } finally {
      first.dispose();
    }
  }
}
