import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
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

type Confirmation = Pick<Snapshot, "current" | "project" | "backup" | "now">;
export function confirmBackup(s: Confirmation) {
  const { current, backup } = s;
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
}
export function canStart(
  s: Confirmation & { target: Manifest },
  request: Pick<Manifest, "tag" | "sha">,
  busy: boolean,
) {
  if (
    busy ||
    s.target.tag === s.current.tag ||
    s.target.tag !== request.tag ||
    s.target.sha !== request.sha
  )
    return false;
  try {
    confirmBackup(s);
    return true;
  } catch {
    return false;
  }
}

export function probe(value: string) {
  if (value === "")
    return {
      path: "/api/guilds",
      accept: (rows: unknown) =>
        Array.isArray(rows) &&
        rows.every(
          (g) =>
            g &&
            typeof g.id === "string" &&
            typeof g.name === "string" &&
            "enabledSince" in g &&
            Array.isArray(g.nodes),
        ),
    };
  const record = value.split("|");
  assert(record.length === 3 && record.every((id) => /^[0-9]+$/.test(id)));
  return {
    path: `/api/guilds/${record[0]}/channels/${record[1]}/messages/${record[2]}`,
    accept: (rows: unknown) =>
      Array.isArray(rows) && rows.some((r) => r?.current === true && typeof r.content === "string"),
  };
}

export function pin<T extends { services: Record<string, object> }>(source: T, v: Manifest) {
  const config = structuredClone(source);
  for (const name of [...services, "migrate"] as const) {
    const service = config.services[name];
    assert(service);
    Object.assign(service, { image: v.images[name === "migrate" ? "api" : name] });
  }
  return { ...config, "x-archive": v };
}

function ready(s: Snapshot) {
  const { current, target, free, minimum, db, entries } = s;
  for (const v of [current, target]) manifest(v, v.images, v.migrationRequired);
  assert(s.forward && current.repository === target.repository);
  if (current.tag === target.tag) assert.deepEqual(current, target);
  assert.deepEqual(s.active, current.images);
  confirmBackup(s);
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
export const repository = "casru-it/casrudiscordarchive";
export async function github(path: string) {
  const reply = await fetch(`https://api.github.com/repos/${repository}/${path}`, {
    signal: AbortSignal.timeout(20000),
  });
  assert(reply.ok);
  return reply.json();
}
export async function load(tag?: string) {
  if (tag) assert(/^v\d+\.\d+\.\d+$/.test(tag));
  const meta = await github(tag ? `releases/tags/${tag}` : "releases/latest");
  const name = meta.tag_name;
  assert(!meta.prerelease && /^v\d+\.\d+\.\d+$/.test(name) && (!tag || name === tag));
  const { sha } = await github(`commits/${name}`);
  const reply = await fetch(
    `https://github.com/${repository}/releases/download/${name}/manifest.json`,
    { signal: AbortSignal.timeout(20000) },
  );
  assert(reply.ok);
  const value = await reply.json();
  const version = published(value, repository, name, sha, meta);
  return { version, search: value.search, notes: String(meta.body ?? "").slice(0, 1500) };
}
export function configuration(dir: string) {
  const path = join(dir, "compose.json");
  const config = JSON.parse(
    readFileSync(existsSync(path) ? path : join(dir, "compose.held"), "utf8"),
  );
  const version: Manifest = config["x-archive"];
  assert.equal(version.repository, repository);
  const current = manifest(version, version.images, version.migrationRequired);
  assert.deepEqual(pin(config, current), config);
  return { config, current };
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
  const { project, minimum, discord } = json("environment.json");
  const { current, config } = configuration(dir);
  assert(config.name === project);
  const { version: target } = await load(tag);
  if (process.argv[3]) assert.equal(process.argv[3], target.sha);
  const forward =
    current.sha === target.sha ||
    (await github(`compare/${current.sha}...${target.sha}`)).status === "ahead";
  assert(forward);
  confirmBackup({ project, current, backup: json("backup.json"), now: Date.now() });
  const compose = (version: Manifest, ...args: string[]) =>
    command(
      "docker",
      [
        "compose",
        "--env-file",
        "/dev/null",
        "--project-directory",
        dir,
        "-p",
        project,
        "-f",
        "-",
        ...args,
      ],
      JSON.stringify(pin(config, version)),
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
  const check = probe(sql("select guild_id,channel_id,id from messages order by id limit 1"));
  async function read(version: Manifest) {
    const address = live("port", "web", "80");
    assert(/^127\.0\.0\.1:\d+$/.test(address));
    const origin = `http://${address}`;
    const request = (path: string, init: RequestInit = {}) =>
      // A fixed port can point to a different Web container after the switch.
      fetch(origin + path, {
        ...init,
        headers: { ...init?.headers, connection: "close" },
        signal: AbortSignal.timeout(15000),
        redirect: "error",
      });
    const health = await request("/api/health");
    assert(health.ok && ((await health.json()) as { ok: boolean }).ok === true);
    if (version.compatibility.protocol >= 2) {
      const token = "probe." + randomBytes(32).toString("hex");
      const id =
        "probe:" +
        createHash("sha256")
          .update(check.path + ":" + token)
          .digest("hex");
      const cookie = `casru_session_${new URL(origin).port}=${token}`;
      sql(
        `insert into admin_sessions(digest,expires_at) values ('${id}',clock_timestamp()+interval '30 seconds')`,
      );
      try {
        const reply = await request(check.path, { headers: { cookie } });
        assert(reply.ok && check.accept(await reply.json()));
      } finally {
        sql(`delete from admin_sessions where digest='${id}'`);
      }
      return;
    }
    const signIn = () =>
      request("/api/session", {
        method: "POST",
        headers: { origin, "x-casru": "1", "content-type": "application/json" },
        body: JSON.stringify({ password: readFileSync(file("admin_password"), "utf8").trim() }),
      });
    let login = await signIn();
    if (login.status === 429) {
      await new Promise((resolve) => setTimeout(resolve, 61000));
      login = await signIn();
    }
    const cookie = login.headers.get("set-cookie")?.split(";")[0];
    assert(login.ok && cookie);
    try {
      const reply = await request(check.path, { headers: { cookie } });
      assert(reply.ok && check.accept(await reply.json()));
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
  record(dir, "イメージを取得中");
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
  const held = file("compose.held");
  const result = await deploy(s, {
    prepare() {
      assert.deepEqual(active(), current.images);
    },
    async read(v) {
      await read(v);
      if (v === current && !applied) {
        ready({
          ...s,
          now: Date.now(),
          free: space(),
          backup: json("backup.json"),
          db: history(),
          active: active(),
        });
        // Keep compose.py from reading a stale definition during the switch.
        assert(!existsSync(held));
        assert.deepEqual(configuration(dir).config, config);
        renameSync(file("compose.json"), held);
        applied = true;
      }
    },
    migrate() {
      record(dir, "データベースを更新中");
      compose(target, "run", "--rm", "-T", "--no-deps", "migrate");
      confirmed(entries.length);
    },
    apply(version, names) {
      record(dir, version === current ? "直前の版に復帰中" : "サービスを切り替え中");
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
      record(dir, "動作を確認中");
      confirmed(count);
      assert.deepEqual(active(), version.images);
    },
    save(version) {
      assert.deepEqual(configuration(dir).config, config);
      writeFileSync(file("compose.next"), JSON.stringify(pin(config, version), null, 2), {
        flag: "wx",
        mode: 0o600,
        flush: true,
      });
      assert.deepEqual(active(), version.images);
      assert(!existsSync(file("compose.json")));
      renameSync(file("compose.next"), file("compose.json"));
      unlinkSync(held);
    },
  });
  if (result === "recovered") {
    if (existsSync(file("compose.json"))) return "stopped";
    renameSync(held, file("compose.json"));
  }
  return result;
}
function record(dir: string, message: string) {
  const next = join(dir, "result.next");
  writeFileSync(next, JSON.stringify({ message }), { flush: true, mode: 0o600 });
  renameSync(next, join(dir, "result.json"));
}
export function progress(dir: string) {
  const lock = join(dir, "deploy.lock");
  const result = join(dir, "result.json");
  let busy = false;
  let blocked = false;
  if (existsSync(lock)) {
    try {
      const pid = Number(readFileSync(lock, "utf8"));
      assert(Number.isSafeInteger(pid) && pid > 0);
      process.kill(pid, 0);
      busy = true;
    } catch {
      blocked = existsSync(lock);
    }
  }
  return {
    busy,
    blocked,
    message: blocked
      ? notice("stopped").text
      : existsSync(result)
        ? JSON.parse(readFileSync(result, "utf8")).message
        : "",
  };
}
async function main() {
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: only read by the uncached operator CLI
  const dir = process.env.DEPLOY_DIR;
  if (!dir || !isAbsolute(dir) || ![3, 4].includes(process.argv.length)) return notice("rejected");
  return withLock(dir, () => execute(dir, process.argv[2] ?? ""), true);
}
export async function withLock(dir: string, operation: () => Promise<Outcome>, persist = false) {
  const lock = join(dir, "deploy.lock");
  try {
    writeFileSync(lock, String(process.pid), { flag: "wx", mode: 0o600, flush: true });
  } catch {
    return { code: 1, text: "更新中または前回中断。管理者が状態を確認してください" };
  }
  let result: Outcome;
  try {
    if (persist) {
      record(dir, "更新前の確認中");
      process.send?.("accepted");
    }
    result = await operation();
  } catch {
    result = existsSync(join(dir, "compose.held")) ? "stopped" : "rejected";
  }
  if (persist) record(dir, notice(result).text);
  if (result === "stopped") writeFileSync(lock, "stopped");
  else unlinkSync(lock);
  return notice(result);
}
if (import.meta.main) {
  const message = await main().catch(() => notice("stopped"));

  if (message.code) console.error(message.text);
  else console.log(message.text);
  process.exitCode = message.code;
}
