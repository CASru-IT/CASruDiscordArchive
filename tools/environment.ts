import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import { markIncomplete, noteKill } from "./coverage-record.ts";

export const localAdminPassword = "0000";
const root = process.cwd();
const workspace = createHash("sha256").update(root).digest("hex").slice(0, 10);
export function command(program: string, ...args: string[]) {
  return execFileSync(program, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  }).trim();
}
export function sessionId(kind: "verify" | "pr") {
  return `${kind}-${randomBytes(8).toString("hex")}`;
}
export function environment(id: string) {
  if (!/^(dev|(pr|verify)-[a-f0-9]{16})$/.test(id)) throw Error("Invalid session");
  const dir = resolve(".local/sessions", id);
  const project = `casru-${workspace}-${id}`;
  const image = `${project}:local`;
  const secret = resolve(dir, "db_password");
  const adminSecret = resolve(dir, "admin_password");
  const interactive = id === "dev" || id.startsWith("pr-");
  // Disposable environments only: collect which code the scenarios reach.
  const coverage = id.startsWith("verify-") ? process.env.GHERKIN_COVERAGE : undefined;
  if (coverage) {
    mkdirSync(coverage, { recursive: true });
    chmodSync(coverage, 0o777);
  }
  const files = [
    "compose.yaml",
    ...(interactive ? ["compose.trial.yaml"] : []),
    ...(coverage ? ["compose.coverage.yaml"] : []),
  ];
  // Containers keep the folder they were created with and write their record there when they stop.
  // A scenario names its own, so that each record says which feature ran the code.
  let records = coverage;
  const recordInto = (base: string) => {
    const dir = process.env.GHERKIN_RECORD ?? base;
    mkdirSync(dir, { recursive: true });
    chmodSync(dir, 0o777);
    return dir;
  };
  let searchUrl = "";
  let activeImage = image;
  // Call this after killing a measured process by any other means than compose kill.
  const lost = () => {
    if (records) noteKill(records);
  };
  // Containers whose missing record is already noted, until they start again.
  const dead = new Set<string>();
  const measured = (args: string[]) => {
    const named = args.filter((arg, i) => !arg.startsWith("-") && args[i - 1] !== "--timeout");
    return ["api", "bot"].filter((service) => !named.length || named.includes(service));
  };
  // A process that does not exit in time is killed and writes no record. Its exit code is
  // only there while the stopped container is, so stop first and look before going on.
  const noteTimeout = ([action, ...args]: string[]) => {
    const stops = ["stop", "restart", "down"].includes(action ?? "");
    if (!stops && !(action === "rm" && args.includes("--stop"))) return;
    const services = measured(args).filter((service) => !dead.has(service));
    if (!services.length) return;
    const at = args.indexOf("--timeout");
    try {
      docker("stop", ...(at < 0 ? [] : args.slice(at, at + 2)), ...services);
      const states = docker("ps", "-a", "--format", "{{.Service}} {{.ExitCode}}", ...services);
      for (const service of services)
        if (states.split("\n").includes(`${service} 137`)) {
          dead.add(service);
          lost();
        }
    } catch {
      markIncomplete(records ?? coverage ?? "");
    }
  };
  const compose = (...args: string[]) => {
    const [action, ...rest] = args;
    // Containers made now keep this folder until the next start replaces them.
    if (coverage && action === "up") records = recordInto(coverage);
    if (coverage) noteTimeout(args);
    if (action === "kill")
      for (const service of measured(rest).filter((name) => rest.includes(name))) {
        dead.add(service);
        lost();
      }
    const result = docker(...args);
    // Starting brings up dependencies the command does not name.
    if (action === "up") dead.clear();
    if (action === "start" || action === "restart")
      for (const service of measured(rest)) dead.delete(service);
    return result;
  };
  const docker = (...args: string[]) => {
    return execFileSync(
      "docker",
      [
        "compose",
        "--env-file",
        "/dev/null",
        ...files.flatMap((file) => ["-f", resolve(file)]),
        "-p",
        project,
        ...args,
      ],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "inherit"],
        env: {
          ...process.env,
          BOT_NODE_OPTIONS: id.startsWith("verify-")
            ? "--import=/app/tools/history-probe.ts --import=/app/tools/capacity-probe.integration.ts"
            : "",
          API_NODE_OPTIONS: id.startsWith("verify-")
            ? "--import=/app/tools/capacity-probe.integration.ts"
            : "",
          ...(id.startsWith("verify-") ? { CAPACITY_LIMITS: "80,90,95" } : {}),
          OPENSEARCH_URL: searchUrl,
          LOCAL_IMAGE: activeImage,
          SECRETS_DIR: dir,
          ...(coverage ? { COVERAGE_DIR: recordInto(coverage) } : {}),
        },
      },
    ).trim();
  };
  const down = () => compose("down");
  return {
    lost,
    dir,
    id,
    image,
    secret,
    adminSecret,
    compose,
    down,
    build(source = root) {
      for (const target of ["local", "web"]) {
        execFileSync(
          "docker",
          [
            "build",
            "--target",
            target,
            "--file",
            resolve("Dockerfile"),
            "--tag",
            target === "local" ? image : `${image}-web`,
            ...(coverage ? ["--build-arg", "COVERAGE=1"] : []),
            source,
          ],
          { stdio: "inherit" },
        );
      }
    },
    async up(useImage = image, services: string[] = []) {
      activeImage = useImage;
      const withSearch = !services.length || services.includes("search");
      searchUrl = withSearch ? "http://search:9200" : "";
      mkdirSync(dir, { mode: 0o700, recursive: true });
      if (!existsSync(secret))
        writeFileSync(secret, randomBytes(32).toString("base64url"), { flag: "wx", mode: 0o444 });
      if (interactive) {
        // Replace the old read-only login file without touching the database credential.
        const next = `${adminSecret}.${randomBytes(8).toString("hex")}`;
        writeFileSync(next, localAdminPassword, { flag: "wx", mode: 0o444 });
        renameSync(next, adminSecret);
      } else if (!existsSync(adminSecret)) {
        writeFileSync(adminSecret, randomBytes(32).toString("base64url"), {
          flag: "wx",
          mode: 0o444,
        });
      }
      if (withSearch) compose("build", "search");
      compose("up", "--no-build", "--wait", "--wait-timeout", "210", ...services);
      const address = compose("port", "web", "80");
      if (!/^127\.0\.0\.1:\d+$/.test(address))
        throw Error("公開先がループバックに限定されていません");
      const url = `http://${address}`;
      const response = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(120000) });
      const health = await response.json();
      if (
        !response.ok ||
        typeof health !== "object" ||
        !health ||
        !("ok" in health) ||
        health.ok !== true
      )
        throw Error("API起動確認に失敗しました");
      return url;
    },
    dispose() {
      if (id === "dev") throw Error("通常環境のデータを削除できません");
      if (existsSync(secret)) {
        // Records are written when the processes exit.
        if (coverage) {
          try {
            compose("stop", "web", "api", "bot");
          } catch {
            markIncomplete(records ?? coverage);
            console.warn("通過の記録を書き終える前に環境を破棄します");
          }
        }
        compose("down", "--volumes");
        unlinkSync(secret);
      }
      if (existsSync(adminSecret)) unlinkSync(adminSecret);
      if (existsSync(dir)) rmdirSync(dir);
      for (const tag of [image, `${image}-web`, `${image}-search`])
        if (command("docker", "image", "ls", "-q", tag)) command("docker", "image", "rm", tag);
    },
  };
}
