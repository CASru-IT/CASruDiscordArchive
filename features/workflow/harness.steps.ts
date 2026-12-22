import { expect } from "@playwright/test";
import { Then, When } from "../fixtures.ts";
import { timedTrial, trial } from "./harness-trial.ts";

When("Codexが一時停止し、Claude Codeで指摘が見つかる", async ({ delegation }) => {
  const run = trial(["codex/transient", "claude/changes", "antigravity/other"]);
  expect(run.calls.map((c) => c.name)).toEqual(["codex", "claude"]);
  delegation.push(...run.messages);
});
Then("その指摘を受け取りAntigravityへ承認を求めない", async ({ delegation }) => {
  expect(delegation.at(-1)).toMatchObject({ action: "finish", result: { decision: "changes" } });
});
When("すべての候補が一時的に利用できない", async ({ delegation }) => {
  const run = trial(["antigravity/transient", "codex/transient"]);
  expect(run.calls.map((c) => c.name)).toEqual(["agy", "codex"]);
  expect(run.status).not.toBe(0);
  delegation.push(...run.messages);
});
Then("未承認のまま起動元に標準サブエージェントの手配を返す", async ({ delegation }) => {
  expect(delegation.at(-1)).toEqual({ action: "native" });
});

When("委任先が一時障害も記録したが認証失敗で終了する", async ({ delegation }) => {
  const run = trial(["claude/diagnostic-auth", "antigravity/other"]);
  expect(run.calls.map((c) => c.name)).toEqual(["claude"]);
  delegation.push(...run.messages);
});
Then("次の候補に渡さず認証の確認を求める", async ({ delegation }) => {
  expect(delegation.at(-1)).toEqual({ action: "stop", reason: "auth" });
});

When("委任先が別の担当を呼び出して承認を返す", async ({ delegation }) => {
  const run = trial(["antigravity/nested-success", "codex/other"]);
  expect(run.calls.map((c) => c.name)).toEqual(["agy"]);
  delegation.push(...run.messages);
});
Then("未承認のまま終了し次の候補を呼び出さない", async ({ delegation }) => {
  expect(delegation.at(-1)?.action).toBe("stop");
  expect(delegation.at(-1)).not.toHaveProperty("result");
});

When("指摘を返した委任先の終了を待つ間に制限時間を過ぎる", async ({ delegation }) => {
  const run = timedTrial(["claude/timeout-changes", "codex/other"], ["claude"]);
  expect(run.calls.map((c) => c.name)).toEqual(["claude"]);
  delegation.push(...run.messages);
});

When("最初の委任先が何も返さないまま制限時間を過ぎる", async ({ delegation }) => {
  const run = timedTrial(["claude/timeout-silent", "codex/settled"], ["claude", "codex"]);
  expect(run.calls.map((c) => c.name)).toEqual(["claude", "codex"]);
  delegation.push(...run.messages);
});
Then("次の候補に依頼して結果を受け取る", async ({ delegation }) => {
  expect(delegation.at(-1)).toMatchObject({
    action: "finish",
    candidate: { harness: "codex" },
    result: { decision: "approve" },
  });
});

When(
  /^委任先が(認証エラー|課金エラー|途中の応答)を残したまま制限時間を過ぎる$/,
  async ({ delegation }, record: string) => {
    const model = { 認証エラー: "auth", 課金エラー: "billing", 途中の応答: "incomplete" }[record];
    const run = timedTrial([`claude/timeout-${model}`, "codex/other"], ["claude"]);
    expect(run.calls.map((c) => c.name)).toEqual(["claude"]);
    delegation.push(...run.messages);
  },
);
