import { fork } from "node:child_process";
import {
  chmodSync,
  existsSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { canStart, configuration, confirmBackup, load, notice } from "./deploy.ts";
import { services } from "./release.ts";

// Only the read-only socket directory is mounted into the API container.
export function start(dir: string) {
  const file = (name: string) => join(dir, name);
  const { project } = JSON.parse(readFileSync(file("environment.json"), "utf8"));
  const socket = file("bridge/control");
  let busy = false;
  let latest: Awaited<ReturnType<typeof load>> | undefined;
  const result = file("result.json");
  let message = existsSync(result) ? JSON.parse(readFileSync(result, "utf8")).message : "";
  function record(text: string) {
    message = text;
    writeFileSync(file("result.next"), JSON.stringify({ message }), { flush: true, mode: 0o600 });
    renameSync(file("result.next"), result);
  }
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
    const locked = existsSync(file("deploy.lock"));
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
      busy,
      blocked: locked && !busy,
      message: locked && !busy ? notice("stopped").text : message,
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
        busy || existsSync(file("deploy.lock")),
      )
    )
      return false;
    record("更新前の確認中");
    const child = fork(join(import.meta.dirname, "deploy.ts"), [tag, sha], {
      env: { ...process.env, DEPLOY_DIR: dir },
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    busy = true;
    let final = "";
    child.on("message", (data: unknown) => {
      if (typeof data === "string") record(data);
      else if (data && typeof data === "object" && "text" in data && typeof data.text === "string")
        final = data.text;
    });
    child.on("error", () => {
      final = notice("rejected").text;
    });
    child.once("close", () => {
      busy = false;
      record(final || notice("stopped").text);
    });
    return true;
  }
  const server = createServer({ maxHeaderSize: 2048 }, (request, reply) => {
    try {
      if (request.method === "GET" && request.url === "/") {
        reply.end(JSON.stringify(status()));
        return;
      }
      const m = request.url?.match(/^\/apply\/(v\d+\.\d+\.\d+)\/([a-f0-9]{40})$/);
      if (request.method === "POST" && m?.[1] && m[2]) {
        reply.writeHead(run(m[1], m[2]) ? 202 : 409).end();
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
