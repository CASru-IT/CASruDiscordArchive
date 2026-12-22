import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect } from "@playwright/test";
import { parse } from "yaml";
import { Then } from "../fixtures.ts";

const { validate, "pr-ci": gate } = parse(readFileSync(".github/workflows/pr.yml", "utf8")).jobs;
type Step = {
  uses?: string;
  run?: string;
  if?: string;
  with?: Record<string, string>;
  env?: Record<string, string>;
};
const steps: Step[] = validate.steps;

Then("通常検査、UIの全分割、保存先の分離検査を並行して実行できる", () => {
  const strategy = validate.strategy;
  expect(strategy?.matrix.suite).toEqual(["check", "ui-1/3", "ui-2/3", "ui-3/3", "dev-verify"]);
  expect(strategy["fail-fast"]).toBe(false);
  expect(steps.find((s) => s.run?.includes("node tools/ci.ts"))?.env?.SUITE).toContain(
    "matrix.suite",
  );
});
Then("どの検査も失敗、中断、スキップを成功扱いにしない", () => {
  expect(gate.needs).toContain("validate");
  expect(gate.if).toBe("always()");
  expect(validate["continue-on-error"]).toBeFalsy();
  const [step] = gate.steps;
  expect(step.env.RESULT).toContain("needs.validate.result");
  function run(RESULT: string) {
    return () => execFileSync("bash", ["-ec", step.run], { env: { RESULT } });
  }
  expect(run("success")).not.toThrow();
  for (const state of ["failure", "cancelled", "skipped"]) expect(run(state)).toThrow();
});
Then("依存の変更はキャッシュに反映し、復元後もロックファイルとの一致を確認する", () => {
  const restore = steps.findIndex((s) => s.uses?.startsWith("actions/cache/restore@"));
  expect(restore).toBeGreaterThanOrEqual(0);
  expect(steps[restore]?.with?.key).toContain("pnpm-lock.yaml");
  const install = steps.findIndex((s) => s.run?.includes("pnpm install --frozen-lockfile"));
  expect(install).toBeGreaterThan(restore);
  expect(steps[install]?.if).toBeUndefined();
  expect(steps.find((s) => s.uses?.startsWith("actions/cache/save@"))?.if).toContain(
    "matrix.suite == 'check'",
  );
});
