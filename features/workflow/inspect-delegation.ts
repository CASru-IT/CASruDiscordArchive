import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export function inspectDelegation(config: unknown, task: string, ...events: string[]) {
  const cwd = mkdtempSync(join(tmpdir(), "casru-plan-"));
  try {
    if (config !== undefined) {
      mkdirSync(join(cwd, ".local"));
      writeFileSync(
        join(cwd, ".local/aidd.json"),
        typeof config === "string" ? config : JSON.stringify(config),
      );
    }
    const result = spawnSync(
      process.execPath,
      [resolve("tools/context.ts"), "--delegation", task, ...events],
      { cwd, encoding: "utf8", timeout: 10000 },
    );
    if (result.error) throw result.error;
    if (result.status !== 0) throw Error(result.stderr);
    return JSON.parse(result.stdout) as Record<string, unknown>;
  } finally {
    rmSync(cwd, { force: true, recursive: true });
  }
}
