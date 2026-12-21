import { expect } from "@playwright/test";
import { eligible, type Review } from "../../tools/registration.ts";
import { Given, Then, When } from "../fixtures.ts";

const target = { pr: 42, sha: "a".repeat(40), branch: "feat/42-archive" };
const review: Review = {
  ...target,
  decision: "approve",
  reviewer: "独立したAI",
  reason: "仕様と検証結果が一致",
  unresolved: 0,
  milestone: false,
  requested: false,
  requirement: "existing",
};
Given("CIと独立レビューを通過したPRに人の確認が指定された", async ({ gate }) => {
  Object.assign(gate, target, { checked: true, pending: true, requested: true });
});
When("確認待ちのラベルだけを外す", async ({ gate }) => {
  gate.pending = false;
});
Then("承認結果を登録できない", async ({ gate }) => {
  expect(eligible(review, gate)).toBe(false);
});
Then("同じPRとコミットで確認した担当者の了承があれば登録できる", async ({ gate }) => {
  expect(
    eligible(
      {
        ...review,
        human: {
          ...target,
          reviewer: "担当者",
          result: "対象操作を確認",
          source: "human-chat",
          kind: "accepted",
        },
      },
      gate,
    ),
  ).toBe(true);
});

import { queueSquash } from "../../tools/registration.ts";

When("自動マージの設定中に必須検査の開始待ちとなる", async ({ mergeLog }) => {
  await queueSquash(
    () => {
      mergeLog.push(target.sha);
      return "open";
    },
    () => {
      mergeLog.push("request");
      if (mergeLog.length === 2)
        throw Error('GraphQL: Required status check "pr-ci" is expected. (mergePullRequest)');
    },
    async () => {},
  );
});
Then("同じ版であることを再確認してマージ設定だけを再試行する", async ({ mergeLog }) => {
  expect(mergeLog).toEqual([target.sha, "request", target.sha, "request"]);
});
