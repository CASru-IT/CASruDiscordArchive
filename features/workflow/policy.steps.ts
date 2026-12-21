import { expect } from "@playwright/test";
import { evaluate } from "../../tools/policy.ts";
import { Then, When } from "../fixtures.ts";

const title = "feat(archive): 投稿を保存する";
const change = {
  title,
  body: "Closes #3\n## 変更内容\n実装\n## 検証\n成功\n## 関連資料\nREADME.md",
  branch: "feat/3-save",
  files: ["README.md"],
  subjects: [title],
};
const issue = {
  number: 3,
  title,
  body: "## 目的\n記録する\n## 受け入れ条件\n- [ ] 投稿を保存できる",
};
When("正しいPRに背景が空欄の子Issueを紐付ける", async ({ policy }) => {
  Object.assign(policy, evaluate(change, issue));
});
Then("Issueの警告だけを表示して検査を通す", async ({ policy }) => {
  expect(policy.errors).toEqual([]);
  expect(policy.warnings).toEqual([expect.stringContaining("背景")]);
});
When("途中のコミットの件名が「作業中」になっている", async ({ policy }) => {
  Object.assign(policy, evaluate({ ...change, subjects: ["作業中", title] }, issue));
});
Then("コミットの書式エラーで検査を止める", async ({ policy }) => {
  expect(policy.errors).toEqual([expect.stringContaining("コミット")]);
});

When("テストと実装が「{word}」のPRを検査する", async ({ policy }, order: string) => {
  const red = {
    sha: "a".repeat(40),
    subject: "test(archive): 投稿の保存を検証する",
    files: ["features/archive/save.feature"],
    removed: [],
  };
  const green = {
    sha: "b".repeat(40),
    subject: title,
    files: ["packages/archive/src/store.ts"],
    removed: [],
  };
  const commits =
    order === "実装先行"
      ? [green, red]
      : order === "同じコミット"
        ? [{ ...green, files: [...red.files, ...green.files] }]
        : [red, green];
  const evidence = "- Red `aaaaaaaaaaaa` 0件\n- Green `bbbbbbbbbbbb` 1件\n- 再現　`pnpm test:bdd`";
  if (order === "Web設定と混在") red.files.push("infra/web.conf");
  const proof =
    order === "準備のみ"
      ? evidence.replace("pnpm test:bdd", "pnpm install --frozen-lockfile")
      : evidence;
  const input = {
    ...change,
    commits,
    body: order === "検証の記録なし" ? change.body : change.body.replace("成功", proof),
    subjects: commits.map((c) => c.subject),
    files: [...change.files, ...green.files, ...red.files],
  };
  Object.assign(policy, evaluate(input, issue));
});
Then("開発順序の検査を「{word}」", async ({ policy }, result: string) => {
  expect(policy.errors.length > 0).toEqual(result === "止める");
});
