import { expect, it } from "vitest";
import { evaluate } from "./policy.ts";

const title = "feat(scope): スレッドを判定する";
const evidence =
  "- Red `aaaaaaaaaaaa` 例外先を保存できない\n- Green `bbbbbbbbbbbb` 保存成功\n- 再現　`pnpm test:bdd`";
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
function errors(commits: (typeof red)[], description = evidence) {
  const change = {
    title,
    body: `Closes #42\n## 変更内容\n継承\n## 検証\n${description}\n## 関連資料\ndocs/INDEX.md`,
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
    [green],
    [green, red],
    [{ ...red, files: [...red.files, ...green.files] }, green],
    [{ ...red, files: green.files }, green],
    [red, { ...green, files: [...red.files, ...green.files] }],
    [red, green, { ...red, sha: "c".repeat(40), removed: red.files }, tidy],
    [tidy, red, green],
    [red, green, { ...green, sha: "c".repeat(40), subject: "fix(scope): 判定を直す" }],
  ])
    expect(errors(sequence)).not.toEqual([]);
});
it("後続の修正にも新しいテストと対応する証跡を要求する", () => {
  const sequence = [
    red,
    green,
    { ...red, sha: "c".repeat(40) },
    { ...green, sha: "d".repeat(40), subject: "fix(scope): 判定を直す" },
  ];
  expect(errors(sequence)).not.toEqual([]);
  expect(
    errors(sequence, `${evidence}\n- Red \`cccccccccccc\` 誤判定\n- Green \`dddddddddddd\` 正常`),
  ).toEqual([]);
});
it("存在しないSHAや検証手順の欠落、コメント内の証拠を拒む", () => {
  for (const details of [
    evidence.replace("aaaaaaaaaaaa", "cccccccccccc"),
    evidence.split("\n").slice(0, 2).join("\n"),
    `未検証<!--${evidence}-->`,
  ])
    expect(errors([red, green], details)).not.toEqual([]);
});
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
it.each(["pnpm install --frozen-lockfile", "pnpm build", "pnpm bdd:gen", "pnpm -v", "node -v"])(
  "準備だけの %s を試験の再現コマンドに数えない",
  (cmd) => {
    expect(errors([red, green], evidence.replace("pnpm test:bdd", cmd))).not.toEqual([]);
  },
);
