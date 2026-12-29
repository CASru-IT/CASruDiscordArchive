import { expect, it } from "vitest";
import { evaluate, impact } from "./policy.ts";

const title = "feat(scope): スレッドを判定する";
const body =
  "Closes #42\n\n## 変更内容\n- 例外を扱うため継承処理を追加した\n## 検証\n- 例外先を保存できた\n## 関連資料\ndocs/INDEX.md";
const change = {
  title,
  body,
  branch: "feat/42-thread-rules",
  subjects: [title, "test(scope): 例外を検証する"],
  files: ["packages/scope/src/select.ts", "docs/INDEX.md"],
};
const issue = {
  number: 42,
  title,
  body: "## 背景\n例外が必要\n## 目的\n除外範囲を限定\n## 受け入れ条件\n- [ ] 親の設定に従う",
};
it("正しい書式は成功し、Issueの表現上の問題だけは警告する", () => {
  expect(evaluate(change, issue)).toEqual({ errors: [], warnings: [] });
  const bad = evaluate(change, { ...issue, title: "変更", body: "## 背景\n<!-- コメントだけ -->" });
  expect(bad.errors).toEqual([]);
  expect(bad.warnings.length).toBeGreaterThan(0);
});
it.each([
  { subjects: ["作業中", title] },
  { title: "bad(scope): 変更" },
  { branch: "feat/42_Bad" },
  { body: body.replace("- 例外先を保存できた", "<!-- 結果 -->") },
  { body: body.replace("- 例外を扱うため継承処理を追加した", "実装") },
  { body: body.replace("#42", "#1") },
  { body: `${body}\nCloses #11` },
  { files: ["apps/api/src/app.ts"] },
  { subjects: [] },
  { subjects: ["feat(scope): english only"] },
  { title: "docs: example" },
  { body: body.replace("docs/INDEX.md", "[資料](docs/missing.md)") },
  { body: body.replace("docs/INDEX.md", "更新不要"), files: ["apps/api/src/app.ts"] },
])("検査対象の違反を検出する %j", (patch) => {
  expect(evaluate({ ...change, ...patch }, issue).errors.length).toBeGreaterThan(0);
});
it("理由のある更新不要を受け付け、Issueに日本語の要約がないと警告する", () => {
  const result = evaluate(
    {
      ...change,
      files: ["apps/api/src/app.ts"],
      body: body.replace("docs/INDEX.md", "更新不要。内部変数の改名のみで振る舞いへの影響なし"),
    },
    { ...issue, title: "feat(scope): update" },
  );
  expect(result.errors).toEqual([]);
  expect(result.warnings).toHaveLength(1);
});
it("存在しないIssue、PR番号との混同、親Issueへの直接紐付けを拒否する", () => {
  expect(evaluate(change, undefined).errors.length).toBeGreaterThan(0);
  expect(evaluate(change, { ...issue, pull_request: {} }).errors.length).toBeGreaterThan(0);
  expect(evaluate(change, { ...issue, title: "[Epic] まとめ" }).errors.length).toBeGreaterThan(0);
});
it("アプリ単独は影響先、共通設定や未知のパスは全体を検査する", () => {
  expect(impact(["apps/web/src/a.tsx", "docs/web.md"])).toMatchObject({
    check: ["apps/web"],
    ui: "all",
    integration: [],
    verify: false,
  });
  // A shared package reaches every screen, scenario and the disposable verification.
  expect(impact(["packages/archive/src/index.ts"])).toMatchObject({
    check: expect.arrayContaining(["packages/archive", "apps/bot", "apps/web", "apps/api"]),
    ui: "all",
    integration: "all",
    verify: true,
  });
  for (const files of [
    [],
    ["apps/web/package.json"],
    ["tools/new.ts"],
    ["pnpm-lock.yaml"],
    ["packages/tsconfig/node.json"],
    ["unknown/new"],
  ])
    expect(impact(files)).toBe("all");
});

it("資料の許可範囲を限定し削除・設定・未知のパスを軽量化しない", () => {
  expect(
    impact([
      "docs/operations/development.md",
      "AGENTS.md",
      ".agents/skills/casru-development/SKILL.md",
    ]),
  ).toBe("docs");
  expect(impact(["README.md", "features/AGENTS.md", "apps/web/AGENTS.md"])).toBe("docs");
  for (const file of [
    "docs/task.ts",
    "unknown.md",
    ".agents/x.md",
    ".github/workflows/pr.yml",
    "docs/test.json",
  ])
    expect(impact(["README.md", file])).toBe("all");
  expect(impact(["docs/new.md"], true)).toBe("all");
});
it("予定したすべての担当が1回ずつ成功したときだけ集約する", async () => {
  const { planned, complete } = await import("./suite.ts");
  for (const mode of ["docs", "same"] as const) {
    expect(planned(mode)).toEqual([]);
    expect(complete(mode, [])).toBe(true);
  }
  const jobs = planned("all").map((s) => ({ name: "validate (" + s + ")", conclusion: "success" }));
  expect(jobs).toHaveLength(7);
  expect(complete("all", jobs)).toBe(true);
  expect(complete("docs", jobs.slice(0, 1))).toBe(false);
  for (const bad of [
    [],
    jobs.slice(1),
    [...jobs, jobs[0]],
    ...["skipped", "failure", "cancelled", null].map((conclusion) => [
      { ...jobs[0], conclusion },
      ...jobs.slice(1),
    ]),
  ])
    expect(complete("all", bad)).toBe(false);
});

it("利用側を含む計画でWebだけのときだけ保存系を省き、欠落を拒む", async () => {
  const { planned, complete } = await import("./suite.ts");
  const web = ["check", "ui-1/3", "ui-2/3", "ui-3/3"];
  for (const root of ["apps/web", "packages/api-client"]) {
    const selection = impact([root + "/src/index.ts", "README.md"]);
    expect(selection).toMatchObject({ check: expect.arrayContaining(["apps/web"]) });
    expect(planned(selection)).toEqual(web);
    const jobs = web.map((s) => ({ name: "validate (" + s + ")", conclusion: "success" }));
    expect(complete(selection, jobs)).toBe(true);
    expect(complete(selection, jobs.slice(0, 3))).toBe(false);
  }
  for (const root of ["apps/api", "apps/bot", "packages/search"]) {
    expect(planned(impact([root + "/src/a.ts"]))).toEqual(planned("all"));
    expect(planned(impact([root + "/src/a.ts", "apps/web/src/a.ts"]))).toEqual(planned("all"));
  }
  for (const root of ["packages/db", "packages/zipper", "apps/unknown", "packages/new"])
    expect(impact([root + "/src/a.ts"])).toBe("all");
});
