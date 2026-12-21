import { expect } from "@playwright/test";
import { confirmed } from "../../tools/confirmation.ts";
import { Given, Then, When } from "../fixtures.ts";

const target = { pr: 42, sha: "1".repeat(40) };
Given("管理画面の確認が必要なPRがある", async ({ history }) => {
  expect(confirmed(target, history)).toBe(false);
});
When("担当者が確認した版について明示的に了承する", async ({ history }) => {
  history.push({ ...target, kind: "accepted", source: "human-chat" });
});
Then("その版で成果確認が完了する", async ({ history }) => {
  expect(confirmed(target, history)).toBe(true);
});
Then("追加のコミットには了承を引き継がない", async ({ history }) => {
  expect(confirmed({ ...target, sha: "2".repeat(40) }, history)).toBe(false);
});
When("担当者が修正を依頼し、第三者がPRに了承とコメントする", async ({ history }) => {
  history.push(
    { ...target, kind: "changes", source: "human-chat" },
    { ...target, kind: "accepted", source: "pr-comment" },
  );
});
Then("成果確認は保留のままになる", async ({ history }) => {
  expect(confirmed(target, history)).toBe(false);
});
