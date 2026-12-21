import { expect } from "@playwright/test";
import { Given, Then, When } from "../fixtures.ts";
import { inspectDelegation } from "./inspect-delegation.ts";

const claude = { harness: "claude", model: "model-a", effort: "high" };
const agy = { harness: "antigravity", model: "model-b", effort: "medium" };
const codex = { harness: "codex", model: "model-c", effort: "low" };
const signals: Record<string, string[]> = {
  一時障害: ["transient"],
  非対応: ["unsupported"],
  非対応を見送ると判断: ["unsupported", "skip"],
  一時障害のあとも一時障害: ["transient", "transient"],
  認証失敗: ["auth"],
  原因不明: ["unknown"],
  指摘あり: ["findings"],
};
When("2人がそれぞれの個人設定で設計レビューの候補を確認する", async ({ delegation }) => {
  for (const plan of [[claude, agy], [codex]]) {
    delegation.push(inspectDelegation({ tasks: { design: plan } }, "design"));
  }
});
Then("指定したハーネスとモデルと推論の強さが別々に選ばれる", async ({ delegation }) => {
  expect(delegation.map((d) => d.candidate)).toEqual([claude, codex]);
});
Given("設計レビューはClaude Code、Antigravityの順に指定している", async ({ delegation }) => {
  delegation.push(inspectDelegation({ tasks: { design: [claude, agy] } }, "design"));
  expect(delegation[0]?.candidates).toEqual([claude, agy]);
});
When("委任の経過が「{word}」である", async ({ delegation }, progress: string) => {
  const events = signals[progress];
  if (!events) throw Error("試験の経過が未定義です");
  delegation.push(
    inspectDelegation({ tasks: { design: delegation[0]?.candidates } }, "design", ...events),
  );
});
Then("次の行動は「{word}」になる", async ({ delegation }, expected: string) => {
  const actions: Record<string, Record<string, unknown>> = {
    Antigravity: { action: "delegate", candidate: agy },
    起動元の判断待ち: { action: "decide", candidate: claude },
    標準の別担当: { action: "native" },
    停止: { action: "stop" },
    指摘を受け取る: { action: "finish", reason: "findings" },
  };
  const action = actions[expected];
  if (!action) throw Error("期待する行動が未定義です");
  expect(delegation.at(-1)).toMatchObject(action);
});
