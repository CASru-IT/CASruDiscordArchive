import { execFileSync, spawnSync } from "node:child_process";
import { globSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it, vi } from "vitest";
import { declaresHooks, impact, loaders, onlyAddsScripts, stepUsers } from "./impact.ts";
import { digest, type Records } from "./reach.ts";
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
    json({ dependencies: "node x.js" }),
    json({ "pnpm:devPreinstall": "node x.js" }),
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

it("実際に登録される手順定義の使う側を、近似の照合が落とさない", async () => {
  const require = createRequire(import.meta.url);
  const library = require.resolve("playwright-bdd/package.json");
  const from = createRequire(library);
  const gherkin = from("@cucumber/gherkin");
  const messages = from("@cucumber/messages");
  for (const file of globSync("features/**/*.steps.ts"))
    await import(pathToFileURL(resolve(file)).href);
  const { stepDefinitions } = require(`${dirname(library)}/dist/steps/stepRegistry.js`);
  expect(stepDefinitions.length).toBeGreaterThan(500);
  const tracked = execFileSync("git", ["ls-files", "features"], { encoding: "utf8" })
    .trim()
    .split("\n");
  const { used } = stepUsers(tracked);
  const missed: string[] = [];
  for (const feature of tracked.filter((path) => path.endsWith(".feature"))) {
    const id = messages.IdGenerator.incrementing();
    const parser = new gherkin.Parser(
      new gherkin.AstBuilder(id),
      new gherkin.GherkinClassicTokenMatcher("ja"),
    );
    const document = parser.parse(readFileSync(feature, "utf8"));
    for (const pickle of gherkin.compile(document, feature, id))
      for (const step of pickle.steps) {
        const owners = stepDefinitions.filter((definition: { matchStep(step: object): unknown }) =>
          definition.matchStep(step),
        );
        if (!owners.length) missed.push(`${feature}: 定義なし ${step.text}`);
        for (const { uri } of owners) {
          const path = relative(process.cwd(), uri).replaceAll("\\", "/");
          if (!used.get(path)?.has(feature)) missed.push(`${feature}: ${path} ${step.text}`);
        }
      }
  }
  expect(missed).toEqual([]);
}, 60_000);

it("開発用の設定と手で実行するツールは通常検査だけにする", () => {
  for (const file of [
    ".devcontainer/setup.sh",
    "biome.json",
    ".dependency-cruiser.cjs",
    "tools/tsconfig.json",
    "tools/review.ts",
    "tools/ci-report.ts",
    "tools/restore.integration.ts",
    "tools/search-load.integration.ts",
    ".github/workflows/release.yml",
    "compose.discord.yaml",
    "deploy.sh",
    "features/search/navigation.contract.ts",
  ])
    expect(planned(impact([file])), file).toEqual(["check"]);
});

it("判定器そのものと実行環境の定義は全体を動かす", () => {
  for (const file of [
    "tools/impact.ts",
    "compose.yaml",
    "compose.coverage.yaml",
    "compose.trial.yaml",
    "Dockerfile",
  ])
    expect(impact([file]), file).toBe("all");
});

it("追加した資料の置き場所も資料だけの計画にする", () => {
  for (const file of [
    "CLAUDE.md",
    ".github/pull_request_template.md",
    ".github/ISSUE_TEMPLATE/task.md",
  ])
    expect(impact([file]), file).toBe("docs");
});

it("独立したツール試験の修正では製品試験を起動しない", () => {
  const plan = impact(["tools/rebuild.test.ts", "README.md"]);
  expect(parseSelection(JSON.stringify(plan))).toEqual({
    check: [],
    tools: ["tools/rebuild.test.ts"],
    bdd: false,
    ui: [],
    integration: [],
    verify: false,
    coverage: false,
  });
});

it("製品を直接または間接に使うツール試験だけを残す", () => {
  expect(impact(["apps/web/src/main.tsx"])).toMatchObject({ tools: [] });
  expect(impact(["packages/search/src/index.ts"])).toMatchObject({
    tools: ["tools/rebuild.test.ts"],
  });
  const db = ["packages/db/src/index.ts"];
  expect(impact(db)).toBe("all");
  const tracked = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0");
  expect(loaders(tracked, db)).toMatchObject({
    tools: expect.arrayContaining(["tools/reconnect.test.ts", "tools/rebuild.test.ts"]),
  });
});

it("単体テストだけの変更はそのワークスペースの検査にとどめる", () => {
  expect(impact(["packages/search/src/adapters/generation/generation.test.ts"])).toMatchObject({
    check: ["packages/search"],
    ui: [],
    integration: [],
    verify: false,
    coverage: false,
  });
});

it("画面の土台の変更はソースと同じ担当を選ぶ", () => {
  for (const file of ["apps/web/index.html", "apps/web/vite.config.ts", "apps/web/public/a.svg"])
    expect(planned(impact([file])), file).toEqual(["check", "ui-1/3", "ui-2/3", "ui-3/3"]);
});

it("手順ファイルのフックや別の定義の入口は、全シナリオに効くものとして扱う", () => {
  const step = "features/web/search.steps.ts";
  for (const source of [
    "const { Before } = createBdd(test);",
    "const { After: cleanup } = createBdd(test);",
    "Before(async () => {});",
    "AfterAll(async () => {});",
    "BeforeStep(async () => {});",
    "const { AfterStep } = createBdd(test);",
    "export const { Given } = createBdd(other);",
  ])
    expect(declaresHooks(step, source), source).toBe(true);
  expect(declaresHooks(step, 'Then("保存の前後を比べる", async () => {});')).toBe(false);
  // The one shared entry only hands out step definitions.
  expect(declaresHooks("features/fixtures.ts", readFileSync("features/fixtures.ts", "utf8"))).toBe(
    false,
  );
});

function runtime(path: string, executed: string[], rest: Partial<Records> = {}) {
  const before = "function save() {\n  return 1;\n}\n";
  return {
    records: {
      features: execFileSync("git", ["ls-files", "features/*.feature"], { encoding: "utf8" })
        .trim()
        .split("\n"),
      incomplete: [],
      files: {
        [path]: {
          hash: digest(before),
          loaded: executed,
          functions: [[1, 3, executed] as [number, number, string[]]],
        },
      },
      ...rest,
    },
    change: () => ({
      before,
      after: before.replace("1", "2"),
      hunks: [{ base: [2, 1] as [number, number], head: [2, 1] as [number, number] }],
    }),
  };
}

it("実行記録があれば、サーバー側の変更も使うシナリオと分離検査に絞る", () => {
  const file = "apps/bot/src/example.ts";
  const given = runtime(file, ["features/web/live.feature"]);
  const plan = impact([file], false, undefined, given);
  expect(plan).toMatchObject({
    ui: ["features/web/live.feature"],
    integration: [],
    verify: true,
    coverage: true,
  });
  expect(impact([file, "infra/migrations/x.sql"], false, undefined, given)).toBe("all");
  // Screens are not recorded, so their change still runs every screen scenario.
  expect(impact([file, "apps/web/src/main.tsx"], false, undefined, given)).toMatchObject({
    ui: "all",
  });
});

it("記録にないシナリオは実行する", () => {
  const file = "apps/bot/src/example.ts";
  const given = runtime(file, []);
  given.records.features = given.records.features.filter(
    (f) => f !== "features/web/motion.feature",
  );
  expect(impact([file], false, undefined, given)).toMatchObject({
    ui: ["features/web/motion.feature"],
  });
});

it("分離環境で動かす道具が読み込む製品コードは、記録どおりに絞る", () => {
  // tools/reactions.integration.ts runs inside the Bot's container, where it is recorded.
  const file = "packages/archive/src/adapters/postgres/reactions.ts";
  expect(planned(impact([file], false, undefined, runtime(file, [])))).toEqual([
    "check",
    "dev-verify",
  ]);
});

it("手順がテストの中で直接読み込む製品コードは、その手順を使う feature をたどる", () => {
  const tracked = execFileSync("git", ["ls-files"], { encoding: "utf8" }).trim().split("\n");
  expect(loaders(tracked, ["apps/api/src/export-service.ts"]).features).toContain(
    "features/api/export.feature",
  );
});

it("テストの中で読み込む API は、その仕組みを使う feature だけをたどる", () => {
  // health and session start the API inside the test process, where nothing records it.
  const file = "apps/api/src/app.ts";
  const given = runtime(file, ["features/web/live.feature"]);
  expect(impact([file], false, undefined, given)).toMatchObject({
    ui: ["features/web/live.feature", "features/workflow/health.feature"],
    integration: ["features/api/session.feature"],
  });
});

it("画面も読み込む共有パッケージの変更は、画面のシナリオを間引かない", () => {
  const file = "packages/scope/src/domain/selection.ts";
  expect(impact([file], false, undefined, runtime(file, []))).toMatchObject({ ui: "all" });
});

it("API をテスト内で起動する仕組みの変更は、それを使う feature だけを実行する", () => {
  expect(impact(["features/server-fixtures.ts"])).toMatchObject({
    ui: ["features/workflow/health.feature"],
    integration: ["features/api/session.feature"],
    verify: false,
  });
});
