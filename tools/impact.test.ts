import { execFileSync, spawnSync } from "node:child_process";
import { expect, it, vi } from "vitest";
import { impact, onlyAddsScripts, stepUsers } from "./impact.ts";
import { complete, parseSelection, planned, work } from "./suite.ts";

const manifest = {
  scripts: { test: "vitest", "dev:up": "node tools/local.ts up" },
  devDependencies: { yaml: "1" },
};
const json = (scripts: Record<string, string> = {}, rest: object = {}) =>
  JSON.stringify({ ...manifest, scripts: { ...manifest.scripts, ...scripts }, ...rest });

it("コマンドの追加だけを開発専用とし、既に動くものを変える差分は除く", () => {
  expect(onlyAddsScripts(json(), json({ "preview:live": "node tools/live.mjs" }))).toBe(true);
  for (const after of [
    json({ test: "true" }),
    JSON.stringify({ ...manifest, scripts: { test: "vitest" } }),
    json({}, { devDependencies: {} }),
    json({ postinstall: "node x.js" }),
    json({ prepare: "node x.js" }),
    json({ pretest: "node x.js" }),
    json({ "postdev:up": "node x.js" }),
    "{",
  ])
    expect(onlyAddsScripts(json(), after), after).toBe(false);
  expect(onlyAddsScripts(undefined, json())).toBe(false);
});

it("手順の定義を共有するシナリオの担当をすべて選ぶ", () => {
  expect(planned(impact(["features/search/delivery.steps.ts"]))).toEqual(
    expect.arrayContaining(["ui-1/3", "integration-1/2", "integration-2/2"]),
  );
});

it("どの手順も定義に対応し、照合の漏れで範囲が膨らまない", () => {
  const tracked = execFileSync("git", ["ls-files", "features"], { encoding: "utf8" })
    .trim()
    .split("\n");
  expect(stepUsers(tracked).unresolved).toEqual([]);
  // A step nobody explains must be reported, so that any change to the definitions reruns it.
  const hidden = tracked.filter((path) => path !== "features/web/motion.steps.ts");
  expect(stepUsers(hidden).unresolved).toContain("features/web/motion.feature");
});

it("起動の指定や組み立てた名前で使うファイルを見落とさない", () => {
  for (const file of [
    "tools/history-probe.ts",
    "tools/capacity-probe.integration.ts",
    "tools/aggregate.ts",
    "tools/coverage.ts",
    "tools/reuse.ts",
  ])
    expect(planned(impact([file])), file).toEqual(planned("all"));
  expect(planned(impact(["tools/fencing.integration.ts"]))).toEqual(["check", "dev-verify"]);
});

it("画面のソースと試験の変更が混ざれば、両方の担当を選ぶ", () => {
  const files = ["apps/web/src/main.tsx", "features/archive/versions.steps.ts"];
  expect(planned(impact(files))).toEqual([
    "check",
    "ui-1/3",
    "ui-2/3",
    "ui-3/3",
    "integration-1/2",
  ]);
});

it("計画した担当は必ず何かを実行し、欠けた結果は通さない", () => {
  for (const files of [
    ["features/archive/versions.steps.ts"],
    ["features/web/live.feature"],
    ["tools/vectors.integration.ts"],
    ["features/search/delivery.steps.ts"],
    ["apps/web/src/main.tsx"],
  ]) {
    const selection = impact(files);
    const names = planned(selection);
    for (const name of names) {
      const run = work(selection, name);
      expect(run.check || run.ui || run.integration || run.verify, `${files} ${name}`).toBeTruthy();
    }
    const jobs = names.map((name) => ({ name: `validate (${name})`, conclusion: "success" }));
    expect(complete(parseSelection(JSON.stringify(selection)), jobs)).toBe(true);
    expect(complete(selection, jobs.slice(0, -1))).toBe(false);
  }
});

it("試験側の変更では通常検査の全体を動かす", () => {
  for (const file of ["features/web/live.feature", "tools/live-preview.mjs"])
    expect(impact([file]), file).toMatchObject({ check: null });
});

it("形の違う計画を受け付けない", () => {
  const plan = impact(["features/web/live.feature"]);
  expect(parseSelection(JSON.stringify(plan))).toEqual(plan);
  for (const bad of [
    [],
    {},
    "partial",
    { ...(plan as object), ui: ["../escape.feature"] },
    { ...(plan as object), verify: "no" },
    { ...(plan as object), check: ["tools"] },
    { ...(plan as object), skip: true },
  ])
    expect(() => parseSelection(JSON.stringify(bad)), JSON.stringify(bad)).toThrow();
});

it("選んだ理由と全体にした理由を出力する", () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    impact(["features/web/live.feature", "tools/unknown.ts"]);
    const lines = log.mock.calls.map((call) => call.join(" "));
    expect(lines.join("\n")).toMatch(/features\/web\/live\.feature → 通常検査.*web\/live/);
    expect(lines.join("\n")).toMatch(/全体を選択 tools\/unknown\.ts/);
  } finally {
    log.mockRestore();
  }
});

it("保存先の検査と同じ入口から読み込む開発コマンドは、読み込みに失敗しない", () => {
  // With no action the dispatcher loads every command module and then lists them.
  const run = spawnSync(process.execPath, ["tools/local.ts"], { encoding: "utf8" });
  expect(run.stderr).toContain("up / down / rebuild / verify");
});

it("画面の処理を直接読み込むシナリオは、画面だけの変更でも動かす", () => {
  for (const file of ["features/search/navigation.ts", "features/export/exporter.ts"])
    expect(impact([`apps/web/src/${file}`]), file).toMatchObject({
      check: ["apps/web"],
      bdd: true,
      integration: [],
      verify: false,
    });
  expect(impact(["apps/web/src/main.tsx"])).toMatchObject({ bdd: false, coverage: false });
});
