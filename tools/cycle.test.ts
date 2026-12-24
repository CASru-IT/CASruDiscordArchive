import { expect, it } from "vitest";
import { verificationTargets, verifyCycle } from "./cycle.ts";
import { evaluate } from "./policy.ts";

const title = "feat(scope): スレッドを判定する";
const behavior = "- 除外した範囲でも例外の投稿を保存できた";
const issue = {
  number: 42,
  title,
  body: "## 背景\n範囲\n## 目的\n記録\n## 受け入れ条件\n- [ ] 保存する",
};
const red = {
  sha: "a".repeat(40),
  subject: "test(scope): 例外を試す",
  files: ["packages/scope/src/select.test.ts"],
  removed: [] as string[],
};
const green = {
  sha: "b".repeat(40),
  subject: title,
  files: ["packages/scope/src/select.ts"],
  removed: [] as string[],
};
const tidy = { ...green, sha: "c".repeat(40), subject: "refactor(scope): 判定を抽出する" };
it("整理だけの変更はmainの実装や試験の競合を解消しても分類が変わらない", () => {
  for (const files of [green.files, red.files]) {
    const sync = { ...green, files, conflict: true, subject: "chore(sync): 最新のmainを取り込む" };
    expect(verifyCycle(tidy.subject, [tidy, sync])).toEqual([]);
  }
});
function errors(commits: (typeof red)[], description = behavior) {
  const change = {
    title,
    body: `Closes #42\n## 変更内容\n- 必要な投稿を残せるよう、例外指定を追加した\n## 検証\n${description}\n## 関連資料\ndocs/INDEX.md`,
    branch: "feat/42-thread-rules",
    commits,
    subjects: commits.map((c) => c.subject),
    files: [...commits.flatMap((c) => c.files), "docs/INDEX.md"],
  };
  return evaluate(change, issue).errors;
}
it("テストの後で実装し、必要なら整理する", () => {
  expect(errors([red, green])).toEqual([]);
  expect(errors([red, green, tidy])).toEqual([]);
});
it("件名では隠せない混在・実装先行・途中でのテスト削除を拒む", () => {
  for (const sequence of [
    [green, red],
    [{ ...red, files: [...red.files, ...green.files] }, green],
    [{ ...red, files: green.files }, green],
    [red, { ...green, files: [...red.files, ...green.files], removed: red.files }],
    [red, green, { ...red, sha: "c".repeat(40), removed: red.files }, tidy],
    [tidy, red, green],
  ])
    expect(errors(sequence)).not.toEqual([]);
});
it("先行試験のない設定や追加修正は変更ごとに独立確認へ渡す", () => {
  const config = { ...green, files: ["infra/web.conf", "notes.md"] };
  const follow = { ...config, sha: "e".repeat(40) };
  expect(errors([config])).toEqual([]);
  expect(errors([red, green, follow])).toEqual([]);
  const targets = verificationTargets(title, [
    { ...red, parents: [tidy.sha] },
    { ...green, parents: [red.sha] },
    { ...follow, parents: [green.sha] },
  ]);
  expect(targets).toEqual([
    { sha: red.sha, parent: tidy.sha, files: red.files, green: green.sha },
    { sha: green.sha, parent: red.sha, files: green.files, implementation: true },
    { sha: follow.sha, parent: green.sha, files: config.files, implementation: true },
  ]);
  expect(() =>
    verificationTargets(title, [
      { ...green, parents: [tidy.sha] },
      { ...red, parents: [green.sha] },
    ]),
  ).toThrow();
});
it("実装の後に追加された試験はその前の版には結び付けない", () => {
  const rows = verificationTargets(title, [
    { ...green, parents: [tidy.sha] },
    { ...red, parents: [green.sha] },
    { ...green, sha: tidy.sha, parents: [red.sha] },
  ]);
  expect(rows[1]?.green).toBe(tidy.sha);
  expect(rows[0]?.implementation).toBe(true);
});
it("後続の修正でもテストを先行させ、本文への転記は求めない", () => {
  const sequence = [
    red,
    green,
    { ...red, sha: "c".repeat(40) },
    { ...green, sha: "d".repeat(40), subject: "fix(scope): 判定を直す" },
  ];
  expect(errors(sequence)).toEqual([]);
  expect(errors(sequence.slice(0, 3))).not.toEqual([]);
});
it.each(["", "   ", "<!-- 確認した -->", "- <!-- 未記入 -->", "-", "通過", " -  "])(
  "検証欄は中身のある箇条書きが必要 %j",
  (description) => {
    expect(errors([red, green], description)).not.toEqual([]);
  },
);
it.each([
  "apps/web/index.html",
  "apps/web/vite.config.ts",
  "infra/web.conf",
  "apps/api/package.json",
  "tools/ci.ts",
  "package.json",
  "playwright.config.ts",
])("%s で実装先行とテスト混在を検出する", (path) => {
  const code = { ...green, files: [path] };
  expect(errors([red, code])).toEqual([]);
  expect(errors([code, red])).not.toEqual([]);
  expect(errors([{ ...red, files: [...red.files, path] }])).not.toEqual([]);
});

const existing = { ...red, sha: "e".repeat(40), subject: "test(existing): 既存の条件を網羅する" };
it("テスト専用の補助と資料を使って既存動作を検証できる", () => {
  expect(
    errors([
      red,
      green,
      { ...existing, files: ["features/search/navigation.contract.ts", "docs/ui.md"] },
    ]),
  ).toEqual([]);
});
it.each([
  "tools/environment.ts",
  "tools/verify.ts",
  "infra/web.conf",
  "package.json",
  "other.json",
])("既存検証だけでも実装や検査器の混在を拒否する %s", (path) => {
  expect(errors([{ ...existing, files: [...existing.files, path] }])).not.toEqual([]);
});
it("資料だけの既存検証、試験削除と通常試験の取り残しを拒否する", () => {
  for (const commits of [
    [{ ...existing, files: ["docs/ui.md"] }],
    [{ ...existing, removed: red.files }],
    [red, green, { ...red, sha: "d".repeat(40) }],
  ]) {
    expect(errors(commits)).not.toEqual([]);
  }
});

it("既存の失敗を直す変更はテスト混在や未完了の先行試験と区別する", () => {
  const fix = { ...green, subject: "fix(existing): 例外処理を復旧する" };
  expect(errors([fix])).toEqual([]);
  expect(errors([fix, tidy])).toEqual([]);
  expect(errors([red, fix])).not.toEqual([]);
  expect(errors([{ ...fix, files: [...green.files, ...red.files] }])).not.toEqual([]);
  expect(errors([fix, { ...green, sha: "f".repeat(40) }])).toEqual([]);
});

it("表示だけの調整には先行試験を求めず、業務処理の先行試験には流用しない", () => {
  const style = {
    ...green,
    sha: "d".repeat(40),
    subject: "style(web): 見出しの余白を整える",
    files: ["apps/web/src/Header.tsx", "apps/web/src/Header.css"],
  };
  expect(errors([style])).toEqual([]);
  expect(errors([{ ...style, files: ["apps/web/index.html"] }])).toEqual([]);
  expect(errors([{ ...style, files: ["apps/web/src/features/useConversation.ts"] }])).toEqual([]);
  expect(errors([red, style])).not.toEqual([]);
  expect(errors([style, { ...red, removed: red.files }])).not.toEqual([]);
  expect(errors([red, green, style])).toEqual([]);
  expect(errors([style, green])).toEqual([]);
  expect(errors([{ ...style, files: ["packages/archive/src/delete.ts"] }])).not.toEqual([]);
  expect(
    verificationTargets(
      title,
      [style, green].map((row) => ({ ...row, parents: [red.sha] })),
    ),
  ).toHaveLength(2);
});

it("公開された混在は先行試験の対応を保持し、追加レビュー対象として表示する", () => {
  const mixed = { ...green, files: [...red.files, ...green.files] };
  expect(verifyCycle(title, [red, mixed])).not.toEqual([]);
  const report = evaluate(
    {
      title,
      branch: "feat/42-thread-rules",
      commits: [red, mixed],
      subjects: [red.subject, title],
      files: [...mixed.files, "docs/INDEX.md"],
      body: "Closes #42\n## 変更内容\n- 判定を追加\n## 検証\n- 保存できた\n## 関連資料\ndocs/INDEX.md",
    },
    issue,
  );
  expect(report.errors).toEqual([]);
  expect(report.warnings.join("")).toContain(mixed.sha);
  const rows = [
    { ...red, parents: [tidy.sha] },
    { ...mixed, parents: [red.sha] },
  ];
  expect(verificationTargets(title, rows)).toMatchObject([
    { green: mixed.sha },
    { mixed: true, implementation: true },
  ]);
  expect(() =>
    verificationTargets(title, [{ ...mixed, parents: [red.sha], removed: red.files }]),
  ).toThrow();
});
