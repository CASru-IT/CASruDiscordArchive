import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { type Manifest, manifest, type Service, services } from "./release.ts";

type Row = { hash: string; when: number };
type Snapshot = {
  current: Manifest;
  target: Manifest;
  active: Manifest["images"];
  forward: boolean;
  project: string;
  now: number;
  minimum: number;
  free: number[];
  backup: {
    project: string;
    tag: string;
    sha: string;
    checkedAt: number;
    expiresAt: number;
    restorable: boolean;
  };
  db: Row[];
  entries: (Row & { id: string })[];
};
type Operations = {
  prepare: () => void;
  read: (version: Manifest) => Promise<void>;
  migrate: () => void;
  apply: (version: Manifest, names: Service[]) => void;
  check: (version: Manifest, count: number) => void;
  save: (version: Manifest) => void;
};
type Outcome = "rejected" | "updated" | "stopped" | "recovered";
export function notice(result: Outcome) {
  const messages = {
    rejected: "更新前の確認に失敗しました。適用していません",
    updated: "更新と保存済み記録の確認が完了しました",
    stopped: "更新停止。管理者が移行履歴、添付、稼働版と記録を確認するまで再開できません",
    recovered: "更新失敗。旧アプリに復帰し保存済み記録を確認しました",
  };
  return { code: result === "updated" ? 0 : 1, text: messages[result] };
}

export function published(
  value: Manifest,
  repository: string,
  tag: string,
  sha: string,
  release: { draft: boolean; tag_name: string; published_at: string | null },
) {
  assert(release.draft === false && release.published_at && release.tag_name === tag);
  assert(value.repository === repository && value.tag === tag && value.sha === sha);
  assert.equal(typeof value.migrationRequired, "boolean");
  return manifest(value, value.images, value.migrationRequired);
}

function ready(s: Snapshot) {
  const { current, target, backup, free, minimum, db, entries } = s;
  for (const v of [current, target]) manifest(v, v.images, v.migrationRequired);
  assert(s.forward && current.repository === target.repository);
  if (current.tag === target.tag) assert.deepEqual(current, target);
  assert.deepEqual(s.active, current.images);
  assert(
    backup.project === s.project &&
      backup.tag === current.tag &&
      backup.sha === current.sha &&
      backup.restorable === true,
  );
  assert(
    Number.isSafeInteger(backup.checkedAt) &&
      Number.isSafeInteger(backup.expiresAt) &&
      backup.checkedAt > 0 &&
      backup.checkedAt <= s.now &&
      s.now < backup.expiresAt,
  );
  assert(
    Number.isSafeInteger(minimum) &&
      minimum > 0 &&
      free.length === 3 &&
      free.every((n) => Number.isSafeInteger(n) && n >= minimum),
  );
  assert.deepEqual(
    entries.map((e) => e.id),
    target.migrations,
  );
  assert.deepEqual(target.migrations.slice(0, current.migrations.length), current.migrations);
  assert(db.length >= current.migrations.length && db.length <= entries.length);
  let last = 0;
  for (const row of entries) {
    assert(Number.isSafeInteger(row.when) && row.when > last && /^[a-f0-9]{64}$/.test(row.hash));
    last = row.when;
  }
  assert.deepEqual(
    db,
    entries.slice(0, db.length).map(({ when, hash }) => ({ when, hash })),
  );
}

export async function deploy(s: Snapshot, ops: Operations): Promise<Outcome> {
  const { current, target } = s;
  try {
    ready(s);
    ops.prepare();
    await ops.read(current);
  } catch {
    return "rejected";
  }
  const changed = services.filter((name) => current.images[name] !== target.images[name]);
  const count = s.entries.length;
  async function switchApps(v: Manifest) {
    if (changed.length) ops.apply(v, changed);
    ops.check(v, count);
    await ops.read(v);
  }
  try {
    if (s.db.length < count) ops.migrate();
    try {
      await switchApps(target);
    } catch {
      if (
        !(["db", "attachments", "protocol"] as const).every(
          (k) => current.compatibility[k] === target.compatibility[k],
        )
      )
        return "stopped";
      await switchApps(current);
      return "recovered";
    }
    ops.save(target);
    return "updated";
  } catch {
    return "stopped";
  }
}

export function overlay(v: Manifest) {
  return `services:
  migrate:
    image: ${v.images.api}
  bot:
    image: ${v.images.bot}
  api:
    image: ${v.images.api}
  web:
    image: ${v.images.web}
    configs: !reset []
`;
}

// Transport errors may contain command output. Report only the phase at the CLI boundary.
function command(bin: string, args: string[], input?: string) {
  return execFileSync(bin, args, {
    input,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
    maxBuffer: 16 * 1024 * 1024,
  }).trim();
}
function load(repository: string, tag: string) {
  assert(/^v[0-9][0-9A-Za-z.+-]*$/.test(tag));
  const path = `repos/${repository}`;
  const meta = JSON.parse(
    command("gh", ["api", `${path}/releases/tags/${encodeURIComponent(tag)}`]),
  );
  const sha = JSON.parse(command("gh", ["api", `${path}/commits/${encodeURIComponent(tag)}`])).sha;
  const value = JSON.parse(
    command("gh", ["release", "download", tag, "-R", repository, "-p", "manifest.json", "-O", "-"]),
  );
  return published(value, repository, tag, sha, meta);
}
const docker = (...args: string[]) => command("docker", args);
// Drizzle stores the hash of the SQL alone. The release also binds its journal metadata.
function migrations(version: Manifest): Snapshot["entries"] {
  return JSON.parse(
    docker(
      "run",
      "--rm",
      "--network",
      "none",
      "--entrypoint",
      "node",
      version.images.api,
      "-e",
      `
 const fs=require('node:fs'),crypto=require('node:crypto');
 const digest=(s,b)=>crypto.createHash('sha256').update(s).update(b).digest('hex');
 const entries=require('./infra/migrations/meta/_journal.json').entries;
 console.log(JSON.stringify(entries.map(entry=>{
 const file=entry.tag+'.sql';
 const sql=fs.readFileSync('infra/migrations/'+file);
 return {id:file+':'+digest(JSON.stringify(entry),sql),when:entry.when,hash:digest('',sql)};
 })))`,
    ),
  );
}
async function execute(dir: string, tag: string): Promise<Outcome> {
  const file = (name: string) => join(dir, name);
  const json = (name: string) => JSON.parse(readFileSync(file(name), "utf8"));
  const { repository, project, minimum, discord } = json("environment.json");
  assert(/^[a-z0-9-]+\/[a-z0-9._-]+$/.test(repository) && /^[a-z0-9][a-z0-9_-]*$/.test(project));
  assert(typeof discord === "boolean");
  const current = load(repository, readFileSync(file("current"), "utf8").trim());
  const target = load(repository, tag);
  const forward =
    current.sha === target.sha ||
    JSON.parse(command("gh", ["api", `repos/${repository}/compare/${current.sha}...${target.sha}`]))
      .status === "ahead";
  assert(forward);
  process.env.SECRETS_DIR = dir;
  const compose = (version: Manifest, ...args: string[]) =>
    command(
      "docker",
      [
        "compose",
        "--env-file",
        file("compose.env"),
        "-p",
        project,
        "-f",
        "compose.yaml",
        ...(discord ? ["-f", "compose.discord.yaml"] : []),
        "-f",
        "-",
        ...args,
      ],
      overlay(version),
    );
  const live = (...args: string[]) => compose(current, ...args);
  const sql = (query: string) =>
    live("exec", "-T", "db", "psql", "-X", "-U", "archive", "-v", "ON_ERROR_STOP=1", "-Atc", query);
  const history = (): Row[] =>
    JSON.parse(
      sql(
        "select coalesce(json_agg(json_build_object('hash',hash,'when',created_at) order by id),'[]') from drizzle.__drizzle_migrations",
      ),
    );
  function active() {
    const actual = { ...current.images };
    for (const name of [...services, "db", "search"] as const) {
      const id = live("ps", "-q", name);
      assert(/^[0-9a-f]{12,64}$/.test(id));
      const [health, image, imageId] = docker(
        "inspect",
        "-f",
        "{{.State.Health.Status}} {{.Config.Image}} {{.Image}}",
        id,
      ).split(" ");
      assert(health === "healthy" && image && imageId);
      if (name === "db" || name === "search") continue;
      assert.equal(docker("image", "inspect", "-f", "{{.Id}}", image), imageId);
      actual[name] = image;
      if (name !== "web")
        assert.equal(
          live("exec", "-T", name, "printenv", "APP_ENV"),
          discord ? "discord" : "local",
        );
    }
    return actual;
  }
  function space(): number[] {
    return JSON.parse(
      live(
        "exec",
        "-T",
        "api",
        "node",
        "-e",
        `
 console.log(JSON.stringify(['/usage/db','/usage/search','/attachments'].map(path=>{
 const stat=require('node:fs').statfsSync(path);return stat.bavail*stat.bsize;
 })))`,
      ),
    );
  }
  const record = sql("select guild_id,channel_id,id from messages order by id limit 1").split("|");
  assert(record.length === 3 && record.every((id) => /^[0-9]+$/.test(id)));
  const route = `/api/guilds/${record[0]}/channels/${record[1]}/messages/${record[2]}`;
  async function read() {
    const address = live("port", "web", "80");
    assert(/^127\.0\.0\.1:\d+$/.test(address));
    const origin = `http://${address}`;
    const request = (path: string, init: RequestInit = {}) =>
      fetch(origin + path, { ...init, signal: AbortSignal.timeout(15000), redirect: "error" });
    const health = await request("/api/health");
    assert(health.ok && ((await health.json()) as { ok: boolean }).ok === true);
    const login = await request("/api/session", {
      method: "POST",
      headers: { origin, "x-casru": "1", "content-type": "application/json" },
      body: JSON.stringify({ password: readFileSync(file("admin_password"), "utf8").trim() }),
    });
    const cookie = login.headers.get("set-cookie")?.split(";")[0];
    assert(login.ok && cookie);
    try {
      const reply = await request(route, { headers: { cookie } });
      assert(reply.ok);
      const rows = await reply.json();
      assert(
        Array.isArray(rows) &&
          rows.some((r) => r.current === true && typeof r.content === "string"),
      );
    } finally {
      await request("/api/session", {
        method: "DELETE",
        headers: { cookie, origin, "x-casru": "1" },
      });
    }
  }
  const running = active();
  assert.deepEqual(running, current.images);
  assert(
    Number.isSafeInteger(minimum) &&
      minimum > 0 &&
      space().every((n) => Number.isSafeInteger(n) && n >= minimum),
  );
  for (const name of services)
    if (target.images[name] !== current.images[name]) docker("pull", target.images[name]);
  const entries = migrations(target);
  const s: Snapshot = {
    current,
    target,
    forward,
    active: running,
    entries,
    db: history(),
    now: Date.now(),
    project,
    minimum,
    backup: json("backup.json"),
    free: space(),
  };
  const confirmed = (count: number) =>
    assert.deepEqual(
      history(),
      entries.slice(0, count).map(({ hash, when }) => ({ hash, when })),
    );
  let applied = false;
  return deploy(s, {
    prepare() {
      assert.deepEqual(active(), current.images);
    },
    async read(v) {
      await read();
      if (v === current && !applied) {
        ready({
          ...s,
          now: Date.now(),
          free: space(),
          backup: json("backup.json"),
          db: history(),
          active: active(),
        });
        applied = true;
      }
    },
    migrate() {
      compose(target, "run", "--rm", "-T", "--no-deps", "migrate");
      confirmed(entries.length);
    },
    apply(version, names) {
      compose(
        version,
        "up",
        "--no-deps",
        "--pull",
        "never",
        "--no-build",
        "--wait",
        "--wait-timeout",
        "210",
        ...names,
      );
    },
    check(version, count) {
      confirmed(count);
      assert.deepEqual(active(), version.images);
    },
    save(version) {
      writeFileSync(file("current.next"), `${version.tag}\n`, {
        flag: "wx",
        mode: 0o600,
        flush: true,
      });
      renameSync(file("current.next"), file("current"));
    },
  });
}
async function main() {
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: only read by the uncached operator CLI
  const dir = process.env.DEPLOY_DIR;
  if (!dir || !isAbsolute(dir) || process.argv.length !== 3) return notice("rejected");
  return withLock(dir, () => execute(dir, process.argv[2] ?? ""));
}
export async function withLock(dir: string, operation: () => Promise<Outcome>) {
  const lock = join(dir, "deploy.lock");
  try {
    writeFileSync(lock, "pending\n", { flag: "wx", mode: 0o600, flush: true });
  } catch {
    return { code: 1, text: "更新中または前回中断。管理者が状態を確認してください" };
  }
  let result: Outcome;
  try {
    result = await operation();
  } catch {
    result = "rejected";
  }
  if (result !== "stopped") unlinkSync(lock);
  return notice(result);
}
if (import.meta.main) {
  const message = await main().catch(() => notice("stopped"));
  if (message.code) console.error(message.text);
  else console.log(message.text);
  process.exitCode = message.code;
}
