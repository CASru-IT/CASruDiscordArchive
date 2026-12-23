import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import type { SearchCondition } from "@casru/search";
import { login } from "./auth.integration.ts";
import { environment, sessionId } from "./environment.ts";
import { until } from "./until.integration.ts";

const count = Number(process.argv[2] ?? 100000);
assert(
  Number.isSafeInteger(count) && count >= 1000 && count <= 10000000 && count % 1000 === 0,
  "投稿数は1,000〜10,000,000の1,000件単位で指定してください",
);
const rounds = 20;
const text = { type: "text", value: "学祭" } as const;
const cases = [
  { name: "keyword", condition: text, stride: 2 },
  {
    name: "combined",
    condition: { type: "and", clauses: [text, { type: "author", value: "担当0" }] },
    stride: 4,
  },
  { name: "history", condition: { type: "text", value: "花見" }, stride: 5 },
  { name: "regex", condition: { type: "regex", value: "番号[0-9]*0$" }, stride: 10 },
] as const;

function summary(samples: number[]) {
  const ordered = samples.toSorted((a, b) => a - b);
  const p95 = ordered[Math.ceil(ordered.length * 0.95) - 1];
  return { successes: ordered.length, p95Ms: p95 === undefined ? null : Number(p95.toFixed(2)) };
}

async function measure(url: string, password: string) {
  const session = await login(url, password);
  assert.equal(session.status, 200);
  const cookie = session.headers.get("set-cookie")?.split(";")[0];
  assert(cookie);
  const headers = { cookie, origin: url, "x-casru": "1" };
  const json = { ...headers, "content-type": "application/json" };
  const live = `${url}/api/guilds/4`;
  const enabled = await fetch(live, { method: "PUT", headers: json, body: '{"enabled":true}' });
  assert.equal(enabled.status, 200);
  await enabled.body?.cancel();

  async function search(guildId: string, condition: SearchCondition, includeHistory = false) {
    const scope = { selection: [{ guildId, nodeId: `${guildId}01` }] };
    const body = JSON.stringify({ scope, condition, includeHistory });
    const start = performance.now();
    const response = await fetch(`${url}/api/search`, { method: "POST", headers: json, body });
    const page = (await response.json()) as { hits: { id: string }[] };
    const ms = performance.now() - start;
    if (response.status === 504) {
      assert.deepEqual(page, { ok: false, code: "timeout" });
      return null;
    }
    assert.equal(response.status, 200);
    return { ms, ids: page.hits.map((hit) => hit.id) };
  }

  const visible = new Set<string>();
  async function save() {
    const response = await fetch(`${live}/channels/401/simulate`, { method: "POST", headers });
    assert.equal(response.status, 200);
    assert.equal(((await response.json()) as { saved: boolean }).saved, true);
  }
  if (process.argv[3] === "--browser") {
    const { display } = await import("./search-display.integration.ts");
    return { count, rounds, ...(await display(url, cookie, count, rounds, save)) };
  }
  async function saveAndFind() {
    await save();
    const saved = performance.now();
    // This channel starts empty. Each simulated post is edited once by the Bot.
    await until(async () => {
      const page = await search("4", { type: "edited", value: true });
      assert(page);
      if (page.ids.length === visible.size) return false;
      assert.equal(page.ids.length, visible.size + 1);
      for (const id of visible) assert(page.ids.includes(id));
      for (const id of page.ids) visible.add(id);
      assert.equal(visible.size, page.ids.length);
      return true;
    }, "新着の編集後の版が検索に現れる");
    return performance.now() - saved;
  }

  const lag: number[] = [];
  const results = [];
  for (const { name, condition, stride } of cases) {
    const expected = Array.from({ length: 100 }, (_, i) => String(count - i * stride));
    const run = async () => {
      const page = await search("1", condition, name === "history");
      if (page) assert.deepEqual(page.ids, expected, name);
      return page;
    };
    const warmup = await run();
    const samples: number[] = [];
    for (let i = 0; i < rounds; i++) {
      const [page, delay] = await Promise.all([run(), saveAndFind()]);
      if (page) samples.push(page.ms);
      lag.push(delay);
    }
    results.push({
      name,
      warmupTimeout: !warmup,
      ...summary(samples),
      timeouts: rounds - samples.length,
    });
  }
  return { count, rounds, results, visibility: summary(lag) };
}

const env = environment(sessionId("verify"));
try {
  env.build();
  const url = await env.up();
  const index = env.compose(
    "exec",
    "-T",
    "-e",
    "APP_ENV=verify",
    "api",
    "node",
    "tools/search-seed.integration.ts",
    String(count),
  );
  const report = await measure(url, readFileSync(env.adminSecret, "utf8").trim());
  const dbBytes = Number(
    env.compose(
      "exec",
      "-T",
      "db",
      "psql",
      "-U",
      "archive",
      "-Atc",
      "select pg_database_size(current_database())",
    ),
  );
  const stats = JSON.parse(
    env.compose(
      "exec",
      "-T",
      "search",
      "curl",
      "-fsS",
      `http://localhost:9200/${index}/_stats/store`,
    ),
  );
  const indexBytes = stats._all.primaries.store.size_in_bytes;
  assert(dbBytes > 0 && indexBytes > 0);
  const memory = env.compose("stats", "--no-stream", "--format", "{{.Name}} {{.MemUsage}}");
  console.log(
    JSON.stringify({ ...report, dbBytes, indexBytes, memory: memory.split("\n") }, null, 2),
  );
} finally {
  env.dispose();
}
