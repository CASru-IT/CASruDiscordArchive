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
