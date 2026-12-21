import { expect, it } from "vitest";
import { inspectDelegation } from "../../features/workflow/inspect-delegation.ts";

const candidate = { harness: "codex", model: "custom-model", effort: "xhigh" };
const tasks = { other: [], "api-design": [candidate] };

it("未設定と明示的な空配列では標準の別担当に戻る", () => {
  expect(inspectDelegation(undefined, "design")).toMatchObject({
    action: "native",
    candidates: [],
  });
  expect(inspectDelegation({ tasks, defaults: [candidate] }, "other")).toMatchObject({
    action: "native",
  });
});
it("未定義の作業だけに既定順を使い、新しいモデル名は起動時に判断する", () => {
  expect(inspectDelegation({ tasks, defaults: [candidate] }, "design")).toMatchObject({
    action: "delegate",
    candidate,
    simulation: true,
  });
  expect(inspectDelegation({ tasks }, "api-design", "unsupported", "skip")).toMatchObject({
    action: "native",
  });
});
it("非対応の後は見送りの明示が必要で、認証失敗や指摘は見送れない", () => {
  for (const signals of [
    ["skip"],
    ["unsupported", "transient"],
    ["auth", "skip"],
    ["findings", "skip"],
    ["unknown", "transient"],
  ]) {
    expect(() => inspectDelegation({ tasks }, "api-design", ...signals)).toThrow(/経過/);
  }
});
it.each([{ model: "model\u0000x" }, { effort: "high\u001b" }])(
  "CLIの引数に制御文字を渡さない %j",
  (patch) => {
    const config = { tasks: { design: [{ ...candidate, ...patch }] } };
    expect(() => inspectDelegation(config, "design")).toThrow(/設定/);
  },
);
it("不正な設定を黙って代替せず、入力の値も表示しない", () => {
  for (const config of [
    "{private-value",
    { tasks, initialHarness: "private-value" },
    { tasks: { design: [{ ...candidate, command: "private-value" }] } },
    { tasks: { design: [{ ...candidate, harness: "unknown" }] } },
    { tasks: { design: [{ ...candidate, effort: "" }] } },
    { tasks: { design: [{ ...candidate, model: "--flag" }] } },
    { tasks: { design: {} } },
    { tasks, timeoutSeconds: 0 },
  ]) {
    expect(() => inspectDelegation(config, "design")).toThrow(/設定/);
  }
  expect(() => inspectDelegation("{private-value", "design")).not.toThrow(/private-value/);
});
