import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { load, overlay, pin, repository } from "./deploy.ts";
import type { Manifest } from "./release.ts";

type Settings = { dir: string; project: string; port: number; guilds: string; capacity: string };
export function definition(s: Settings, version: Manifest, search: string) {
  const { dir, project, port, guilds, capacity } = s;
  assert(/^\/[a-zA-Z0-9_./-]+$/.test(dir) && !dir.includes(".."));
  assert(/^[a-z0-9][a-z0-9_-]*$/.test(project));
  assert(Number.isInteger(port) && port >= 1024 && port <= 65535);
  assert(
    guilds === "auto" ||
      guilds
        .split(",")
        .every((id) => /^[1-9]\d{0,19}$/.test(id) && BigInt(id) <= 18446744073709551615n),
  );
  const limits = capacity.split(",").map(Number);
  assert(
    limits.length === 3 &&
      limits.every((x, i) => Number.isInteger(x) && x > (limits[i - 1] ?? 0) && x < 100),
  );
  const prefix = `ghcr.io/${repository}/search@sha256:`;
  assert(
    typeof search === "string" &&
      search.startsWith(prefix) &&
      /^[0-9a-f]{64}$/.test(search.slice(prefix.length)),
  );
  const compose = JSON.parse(
    execFileSync(
      "docker",
      [
        "compose",
        "--env-file",
        "/dev/null",
        "-p",
        project,
        "-f",
        "compose.yaml",
        "-f",
        "compose.discord.yaml",
        "-f",
        "-",
        "config",
        "--format",
        "json",
      ],
      {
        cwd: dirname(import.meta.dirname),
        encoding: "utf8",
        input: overlay(version),
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          SECRETS_DIR: dir,
          DISCORD_GUILDS: guilds,
          CAPACITY_LIMITS: capacity,
          LOCAL_IMAGE: "archive:setup",
        },
      },
    ),
  );
  delete compose["x-runtime"];
  delete compose["x-storage"];
  const services = compose.services;
  delete services.search.build;
  delete services.search.pull_policy;
  services.search.image = search;
  delete compose.configs;
  delete services.web.configs;
  services.web.ports = [`127.0.0.1:${port}:80`];
  services.api.volumes.push({
    type: "bind",
    source: join(dir, "bridge"),
    target: "/run/archive-update",
    read_only: true,
  });
  for (const key of ["bot", "api", "web", "db", "search"]) services[key].restart = "unless-stopped";
  return pin(compose, version);
}

export function validPassword(value: string) {
  return value === value.trim() && value.length >= 16 && value.length <= 256;
}

async function install() {
  const [admin, token = ""] = readFileSync(0, "utf8").split("\n");
  if (!admin || !validPassword(admin) || /\s/.test(token)) {
    console.error(
      "管理パスワードは前後に空白のない16〜256文字、Botトークンは空白なしで入力してください。",
    );
    process.exitCode = 1;
    return;
  }
  const [dir, project, port, guilds, capacity, tag] = process.argv.slice(2);
  assert(dir && project && port && guilds && capacity && tag);
  const { version, search } = await load(tag);
  const config = definition(
    { dir, project, port: Number(port), guilds, capacity },
    version,
    search,
  );
  assert(!existsSync(dir));
  for (const kind of ["ps", "volume", "network"]) {
    const args = kind === "ps" ? ["ps", "-aq"] : [kind, "ls", "-q"];
    const match = execFileSync(
      "docker",
      [...args, "--filter", `label=com.docker.compose.project=${project}`],
      { encoding: "utf8" },
    );
    assert(!match.trim(), "同名の環境があります");
  }
  const volumes = execFileSync("docker", ["volume", "ls", "-q"], { encoding: "utf8" }).split("\n");
  for (const volume of Object.values(config.volumes) as { name: string }[])
    assert(!volumes.includes(volume.name));
  // Pull before creating persistent state so a failed download is retryable.
  for (const image of new Set(
    Object.values(config.services).map((service) => (service as { image: string }).image),
  )) {
    execFileSync("docker", ["pull", image], { stdio: "inherit" });
  }
  mkdirSync(dir, { mode: 0o700 });
  writeFileSync(join(dir, "admin_password"), admin, { flag: "wx" });
  writeFileSync(join(dir, "discord_token"), token, { flag: "wx" });
  const write = (name: string, value: unknown) =>
    writeFileSync(join(dir, name), JSON.stringify(value, null, 2), { flag: "wx", mode: 0o600 });
  mkdirSync(join(dir, "bridge"), { mode: 0o755 });
  chmodSync(join(dir, "bridge"), 0o755);
  writeFileSync(join(dir, "db_password"), randomBytes(32).toString("hex"), { flag: "wx" });
  // The parent is root-only. Compose bind mounts individual files for non-root processes.
  for (const secret of ["db_password", "admin_password", "discord_token"])
    chmodSync(join(dir, secret), 0o444);
  write("environment.private.json", {});
  write("environment.json", { project, minimum: 1024 ** 3, discord: true });
  write("compose.json", config);
}
if (import.meta.main)
  await install().catch(() => {
    console.error("導入を完了できません。入力、配布版、Dockerの状態を確認してください。");
    process.exitCode = 1;
  });
