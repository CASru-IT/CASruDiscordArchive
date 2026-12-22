import { spawnSync } from "node:child_process";
import { expect, test } from "vitest";

test.each([[], ["--delegation", "design-review"], ["0"], ["12a"]])(
  "Issue番号以外 %j は使い方を示して止まる",
  (...args) => {
    const run = spawnSync(process.execPath, ["tools/context.ts", ...args], { encoding: "utf8" });
    expect(run.status).not.toBe(0);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain("pnpm context <Issue番号>");
  },
);
