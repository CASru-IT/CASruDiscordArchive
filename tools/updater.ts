import { fork } from "node:child_process";
import { chmodSync, existsSync, readFileSync, unlinkSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { canStart, configuration, confirmBackup, load, progress } from "./deploy.ts";
import { services } from "./release.ts";

// Only the read-only socket directory is mounted into the API container.
export function start(dir: string) {
  const file = (name: string) => join(dir, name);
  const { project } = JSON.parse(readFileSync(file("environment.json"), "utf8"));
  const socket = file("bridge/control");

  let latest: Awaited<ReturnType<typeof load>> | undefined;
  async function refresh() {
    try {
      latest = await load();
    } catch {
      latest = undefined;
    }
  }
  function status() {
    const { current } = configuration(dir);
    const target = latest?.version;

    let backup: Parameters<typeof confirmBackup>[0]["backup"] | undefined;
    try {
      backup = JSON.parse(readFileSync(file("backup.json"), "utf8"));
      if (!backup) throw Error();
      confirmBackup({ backup, project, current, now: Date.now() });
    } catch {
      backup = undefined;
    }
    const available = target && target.tag.localeCompare(current.tag, "en", { numeric: true }) > 0;
    return {
      current: current.tag,
      latest: available ? target.tag : target ? current.tag : "",
      sha: target?.sha ?? "",
      notes: latest?.notes ?? "",
      changed: available ? services.filter((n) => target.images[n] !== current.images[n]) : [],
      migration: !!available && target.migrations.length > current.migrations.length,
      backup: !!backup,
      ...progress(dir),
    };
  }
  function run(tag: string, sha: string) {
    const { current } = configuration(dir);
    const target = latest?.version;
    if (
      !target ||
      !status().backup ||
      target.tag.localeCompare(current.tag, "en", { numeric: true }) <= 0
    )
      return false;
    const backup = JSON.parse(readFileSync(file("backup.json"), "utf8"));
    if (
      !canStart(
        { current, target, backup, project, now: Date.now() },
        { tag, sha },
        existsSync(file("deploy.lock")),
      )
    )
      return false;

    const child = fork(join(import.meta.dirname, "deploy.ts"), [tag, sha], {
      env: { ...process.env, DEPLOY_DIR: dir },
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    return new Promise<boolean>((resolve) => {
      child.once("message", (data) => resolve(data === "accepted"));
      child.once("error", () => resolve(false));
      child.once("close", () => resolve(false));
    });
  }
  const server = createServer({ maxHeaderSize: 2048 }, async (request, reply) => {
    try {
      if (request.method === "GET" && request.url === "/") {
        reply.end(JSON.stringify(status()));
        return;
      }
      const m = request.url?.match(/^\/apply\/(v\d+\.\d+\.\d+)\/([a-f0-9]{40})$/);
      if (request.method === "POST" && m?.[1] && m[2]) {
        reply.writeHead((await run(m[1], m[2])) ? 202 : 409).end();
        return;
      }
      reply.writeHead(400).end();
    } catch {
      reply.writeHead(503).end();
    }
  });
  if (existsSync(socket)) unlinkSync(socket);
  server.listen(socket, () => chmodSync(socket, 0o666));
  void refresh();
  const timer = setInterval(refresh, 30 * 60 * 1000);
  server.on("close", () => clearInterval(timer));
  return server;
}
if (import.meta.main) start(process.cwd());
