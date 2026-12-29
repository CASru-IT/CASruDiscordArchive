import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { existsSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configuration, load, progress } from "./deploy.ts";

async function main() {
  const [action, arg, ...rest] = process.argv.slice(2);
  const dir = process.cwd();
  const { current, config } = configuration(dir);
  assert(!rest.length);
  const compose = (...args: string[]) =>
    execFileSync(
      "docker",
      [
        "compose",
        "--env-file",
        "/dev/null",
        "-p",
        config.name,
        "-f",
        existsSync("compose.json") ? "compose.json" : "compose.held",
        ...args,
      ],
      { stdio: "inherit" },
    );
  switch (action) {
    case "version":
      console.log(current.tag, current.sha);
      return;
    case "status":
      console.log("指定版", current.tag);
      compose("ps", "--all");
      console.log(progress(dir).message);
      return;
    case "logs":
      assert(!arg || ["api", "bot", "web", "db", "search"].includes(arg));
      compose("logs", "--tail", "100", ...(arg ? [arg] : []));
      return;
    case "check":
      compose("config", "--quiet");
      return;
    case "confirm-backup": {
      const checkedAt = Date.now();
      const expiresAt = Date.parse(arg ?? "");
      assert(expiresAt > checkedAt);
      const { tag, sha } = current;
      writeFileSync(
        "backup.next",
        JSON.stringify({ project: config.name, tag, sha, checkedAt, expiresAt, restorable: true }),
        { flag: "wx", mode: 0o600, flush: true },
      );
      renameSync("backup.next", "backup.json");
      console.log("復元確認を記録しました", tag, new Date(expiresAt).toISOString());
      return;
    }
    case "update": {
      const { version } = await load(arg);
      if (version.tag === current.tag) {
        console.log("指定版は導入済みです");
        return;
      }
      assert(version.tag.localeCompare(current.tag, "en", { numeric: true }) > 0);
      execFileSync(
        process.execPath,
        [join(import.meta.dirname, "deploy.ts"), version.tag, version.sha],
        { env: { ...process.env, DEPLOY_DIR: dir }, stdio: "inherit" },
      );
      return;
    }
    default:
      console.log(
        "casru-discord-archive status | version | logs [サービス] | check | update [vX.Y.Z] | confirm-backup <復元確認の有効期限 ISO 8601>",
      );
      process.exitCode = 1;
  }
}
await main().catch(() => {
  console.error("操作できません。公開版、復元確認の期限、稼働状態を確認してください。");
  process.exitCode = 1;
});
