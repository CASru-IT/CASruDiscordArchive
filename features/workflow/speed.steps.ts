import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect } from "@playwright/test";
import { parse } from "yaml";
import { planned } from "../../tools/suite.ts";
import { Then } from "../fixtures.ts";

const {
  validate,
  coverage,
  "pr-ci": gate,
} = parse(readFileSync(".github/workflows/pr.yml", "utf8")).jobs;
type Step = {
  uses?: string;
  run?: string;
  if?: string;
  with?: Record<string, string>;
  env?: Record<string, string>;
  "continue-on-error"?: boolean;
};
const steps: Step[] = validate.steps;

Then(
  "通常検査、UIの全分割、使い捨てのDBのシナリオの全分割、保存先の分離検査を並行して実行できる",
  () => {
    const strategy = validate.strategy;
    expect(strategy?.matrix.suite).toContain("fromJSON(needs.plan.outputs.suites)");
    expect(planned("all")).toEqual([
      "check",
      "ui-1/3",
      "ui-2/3",
      "ui-3/3",
      "integration-1/2",
      "integration-2/2",
      "dev-verify",
    ]);
    expect(strategy["fail-fast"]).toBe(true);
    expect(steps.find((s) => s.run?.includes("node tools/ci.ts"))?.env?.SUITE).toContain(
      "matrix.suite",
    );
  },
);
Then("計画した検査の失敗、中断、スキップを成功扱いにしない", () => {
  expect(gate.needs).toContain("validate");
  expect(gate.if).toBe("always()");
  expect(validate["continue-on-error"]).toBeFalsy();
  const [step] = gate.steps;
  expect(step.env.RESULT).toContain("needs.validate.result");
  function run(
    RESULT: string,
    SELECTION = '"all"',
    PLAN = "success",
    GITHUB_EVENT_NAME = "pull_request",
    GITHUB_REF = "refs/pull/1/merge",
  ) {
    return () =>
      execFileSync("bash", ["-ec", step.run], {
        env: { RESULT, SELECTION, PLAN, GITHUB_EVENT_NAME, GITHUB_REF },
      });
  }
  expect(run("success")).not.toThrow();
  expect(run("success", "")).toThrow();
  for (const kind of ['"docs"', '"same"', '"direct"']) {
    expect(run("skipped", kind)).not.toThrow();
    expect(run("skipped", kind, "failure")).toThrow();
    expect(run("skipped", kind, "success", "push", "refs/tags/v1.2.3")).toThrow();
    expect(run("skipped", kind, "success", "push", "refs/heads/main")).not.toThrow();
    for (const result of ["failure", "cancelled"]) expect(run(result, kind)).toThrow();
  }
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
Then("復元と保存に同じ固定版を使い、Node.js 20の警告が出た旧版に戻さない", () => {
  const revision = (action: string) =>
    steps.find((s) => s.uses?.startsWith(`actions/cache/${action}@`))?.uses?.split("@")[1];
  const restore = revision("restore");
  expect(restore).toMatch(/^[a-f0-9]{40}$/);
  expect(revision("save")).toBe(restore);
  // On upgrades check runs.using in both restore/action.yml and save/action.yml.
  expect(restore).not.toBe("0057852bfaa89a56745cba8c7296529d2fc39830");
});
Then("シナリオの通過結果は、合否を決めずに別の担当がまとめる", async () => {
  const { gherkinSuites } = await import("../../tools/coverage-report.ts");
  const suites = planned("all");
  expect(gherkinSuites).toEqual(suites.filter((name) => name !== "dev-verify"));
  expect(coverage.needs).toEqual(["validate"]);
  expect(coverage.if).toContain("always()");
  expect(gate.needs).toEqual(["plan", "validate"]);
  expect(gate.steps.some((s: Step) => s.run?.includes("tools/aggregate.ts"))).toBe(true);
  const upload = steps.find((s) => s.uses?.startsWith("actions/upload-artifact@"));
  expect(upload?.["continue-on-error"]).toBe(true);
  // Records written by the containers' user are unreadable to the runner until this.
  const pack = steps.find((s) => s.run?.includes("tools/coverage.ts pack"))?.run ?? "";
  expect(pack).toMatch(/chmod -R a\+rX coverage\/raw[\s\S]*tools\/coverage\.ts pack/);
  // Only Playwright may turn the request into a recording, so Vitest stays out.
  for (const file of [".github/workflows/pr.yml", "tools/ci.ts", "package.json"])
    expect(readFileSync(file, "utf8")).not.toContain("NODE_V8_COVERAGE");
});

Then(
  "資料だけは計画で完結し、混在・削除・改名は追加検査が必要で、計画の欠落は拒否する",
  async () => {
    const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { impact } = await import("../../tools/policy.ts");
    const { readHistory } = await import("../../tools/history.ts");
    const { complete } = await import("../../tools/suite.ts");
    const cwd = mkdtempSync(join(tmpdir(), "docs-plan-"));
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
    try {
      git("init", "-b", "main");
      git("config", "user.name", "fixture");
      git("config", "user.email", "fixture@example.invalid");
      const save = () => {
        git("add", "-A");
        git("commit", "-m", "docs: 合成例");
        return git("rev-parse", "HEAD");
      };
      writeFileSync(join(cwd, "README.md"), "one");
      let base = save();
      function next() {
        const head = save();
        const [row] = readHistory(base, head, cwd);
        base = head;
        if (!row) throw Error("履歴なし");
        return impact(row.files, row.removed.length > 0);
      }
      writeFileSync(join(cwd, "README.md"), "two");
      const docs = next();
      expect(docs).toBe("docs");
      expect(planned(docs)).toEqual([]);
      expect(complete(docs, [])).toBe(true);
      expect(complete("all", [])).toBe(false);
      git("mv", "README.md", "AGENTS.md");
      expect(next()).toBe("all");
      git("rm", "AGENTS.md");
      expect(next()).toBe("all");
      expect(planned(impact(["README.md", "apps/web/src/index.ts"]))).toContain("ui-1/3");
      expect(impact(["README.md", "Dockerfile"])).toBe("all");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  },
);

const manifest = () => JSON.parse(readFileSync("package.json", "utf8"));
/** The base side of package.json, as if the change under test had not been made yet. */
function before(edit: (pkg: ReturnType<typeof manifest>) => void) {
  const pkg = manifest();
  edit(pkg);
  return (path: string) => (path === "package.json" ? JSON.stringify(pkg) : undefined);
}
async function plan(files: string[], base?: (path: string) => string | undefined) {
  const { impact } = await import("../../tools/policy.ts");
  return planned(impact(files, false, base));
}
const added = () => before((pkg) => delete pkg.scripts["preview:live"]);

Then("開発コマンドの追加と開発専用ツールの変更は通常検査だけを計画する", async () => {
  expect(await plan(["package.json", "tools/live-preview.mjs"], added())).toEqual(["check"]);
  expect(await plan(["tools/trial.ts", "tools/trial.test.ts"])).toEqual(["check"]);
});
Then("既存コマンドや共通の起動設定の変更、依存の追加があれば全体を検査する", async () => {
  for (const edit of [
    (pkg: ReturnType<typeof manifest>) => {
      pkg.scripts["test:bdd"] = "true";
    },
    (pkg: ReturnType<typeof manifest>) => delete pkg.devDependencies.yaml,
  ])
    expect(await plan(["package.json"], before(edit))).toEqual(planned("all"));
  expect(await plan(["package.json"])).toEqual(planned("all"));
  expect(await plan(["compose.trial.yaml", "tools/trial.ts", "tools/trial.test.ts"])).toEqual(
    planned("all"),
  );
});
Then("画面やAPIのソースにも及ぶ差分は必要な担当を足す", async () => {
  const tool = "tools/live-preview.mjs";
  expect(await plan([tool, "apps/web/src/main.tsx"])).toEqual([
    "check",
    "ui-1/3",
    "ui-2/3",
    "ui-3/3",
  ]);
  expect(await plan([tool, "apps/api/src/app.ts"])).toEqual(planned("all"));
});
Then("変えたシナリオ、手順の定義、補助ツールを使う担当だけを計画する", async () => {
  expect(await plan(["features/web/live.feature"])).toEqual(["check", "ui-3/3"]);
  expect(await plan(["features/web/search.steps.ts"])).toEqual(["check", "ui-2/3"]);
  expect(await plan(["features/archive/versions.steps.ts"])).toEqual(["check", "integration-1/2"]);
  expect(await plan(["tools/icons.integration.ts"])).toEqual(["check", "integration-1/2"]);
  // Only the disposable verification starts this one, through a file name it builds.
  expect(await plan(["tools/vectors.integration.ts"])).toEqual(["check", "dev-verify"]);
  expect(await plan(["features/web/interaction.ts"])).toEqual([
    "check",
    "ui-1/3",
    "ui-2/3",
    "ui-3/3",
  ]);
  expect(await plan(["features/workflow/speed.steps.ts"])).toEqual(["check"]);
});
Then("呼び出し元を特定できない変更と判定の仕組みの変更は全体を検査する", async () => {
  for (const file of [
    "tools/unknown.ts",
    "features/fixtures.ts",
    "tools/environment.ts",
    "tools/policy.ts",
    "tools/suite.ts",
    ".github/workflows/pr.yml",
    "compose.yaml",
    "Dockerfile",
  ]) {
    // Shared test fixtures reach every scenario but not the disposable verification.
    const expected = planned("all").filter(
      (name) => file !== "features/fixtures.ts" || name !== "dev-verify",
    );
    expect(await plan([file]), file).toEqual(expected);
  }
});
Then("画面や試験だけの変更では記録を取り直さない", async () => {
  const { impact } = await import("../../tools/policy.ts");
  const { measured } = await import("../../tools/suite.ts");
  expect(measured("all")).toBe(true);
  expect(measured(impact(["apps/api/src/app.ts"]))).toBe(true);
  expect(measured(impact(["apps/web/src/main.tsx"]))).toBe(false);
  expect(measured(impact(["features/web/live.feature"]))).toBe(false);
  expect(coverage.if).toContain('"coverage":true');
  expect(coverage.if).toContain(`== '"all"'`);
});
async function recorded(line: number, stale = false) {
  const { impact } = await import("../../tools/policy.ts");
  const { digest } = await import("../../tools/reach.ts");
  const file = "apps/api/src/example.ts";
  const before = "const limit = 10;\nfunction save() {\n  return limit;\n}\n";
  const after = before.replace(line === 1 ? "10" : "return limit", line === 1 ? "20" : "return 0");
  const who = ["features/web/live.feature", "features/web/search.feature"];
  return planned(
    impact([file], false, undefined, {
      records: {
        features: execFileSync("git", ["ls-files", "features/*.feature"], { encoding: "utf8" })
          .trim()
          .split("\n"),
        incomplete: [],
        files: {
          [file]: {
            hash: digest(stale ? "older" : before),
            loaded: who,
            functions: [[2, 4, [who[0] ?? ""]]],
          },
        },
      },
      change: () => ({ before, after, hunks: [{ base: [line, 1], head: [line, 1] }] }),
    }),
  );
}
Then("記録がある関数の中の変更は、その関数を実行した担当だけを計画する", async () => {
  expect(await recorded(3)).toEqual(["check", "ui-3/3", "dev-verify"]);
});
Then("起動時に通る行の変更は、読み込んだシナリオの担当をすべて計画する", async () => {
  expect(await recorded(1)).toEqual(["check", "ui-2/3", "ui-3/3", "dev-verify"]);
});
Then("記録がない場合と版が合わない場合は全体を検査する", async () => {
  const { impact } = await import("../../tools/policy.ts");
  expect(planned(impact(["apps/api/src/app.ts"]))).toEqual(planned("all"));
  expect(await recorded(3, true)).toEqual(planned("all"));
});
