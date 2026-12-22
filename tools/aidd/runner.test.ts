import { expect, it } from "vitest";
import { exampleRequest, timedTrial, trial } from "../../features/workflow/harness-trial.ts";

for (const [harness, program] of [
  ["codex", "codex"],
  ["claude", "claude"],
  ["antigravity", "agy"],
] as const) {
  it(`${harness}は許可した設定と必要な入力だけで独立評価する`, () => {
    const { calls, last, status, cwd } = trial([`${harness}/preferred`]);
    expect(status).toBe(0);
    expect(last).toMatchObject({
      action: "finish",
      candidate: { harness, model: "preferred", effort: "high" },
      result: { decision: "approve", target: exampleRequest.target, sha: exampleRequest.sha },
    });
    expect(calls).toHaveLength(1);
    const call = calls[0];
    if (!call) throw Error("起動していません");
    expect(call).toMatchObject({ name: program, secret: false, nested: "1" });
    expect(call.cwd).not.toBe(cwd);
    expect(call.args[call.args.indexOf("--model") + 1]).toBe("preferred");
    if (program === "codex") expect(call.args).toContain('model_reasoning_effort="high"');
    else expect(call.args[call.args.indexOf("--effort") + 1]).toBe("high");
    expect(call.args.join(" ")).not.toContain(exampleRequest.context);
    const prompt = program === "agy" ? JSON.parse(call.input).message.content : call.input;
    expect(prompt).toContain(exampleRequest.context);
    expect(prompt).toContain(exampleRequest.sha);
    expect(prompt).toContain(exampleRequest.target);
    expect(prompt).not.toContain("private-probe");
  });
  it.each(["nested-success", "nested-error"])(
    `${harness}はツール利用や再委任を検知したら停止する %s`,
    (model) => {
      const t = trial([`${harness}/${model}`, "codex/other"]);
      expect(t.calls).toHaveLength(1);
      expect(t.last).toMatchObject({ action: "stop" });
      expect(t.status).not.toBe(0);
    },
  );
  it(`${harness}は失敗欄で一時障害を確認できれば次の候補に渡す`, () => {
    const t = trial([`${harness}/diagnostic-temporary`, "codex/other"]);
    expect(t.calls).toHaveLength(2);
    expect(t.last).toMatchObject({ action: "finish", candidate: { model: "other" } });
  });
  it.each(["unknown", "auth", "quota"])(
    `${harness}は失敗欄の%sを一時障害と取り違えない`,
    (kind) => {
      const t = trial([`${harness}/diagnostic-${kind}`, "codex/other"]);
      expect(t.calls).toHaveLength(1);
      expect(t.last).toMatchObject({ action: "stop", reason: kind === "quota" ? "billing" : kind });
    },
  );
  it(`${harness}は指摘文中の障害例を再試行の理由にしない`, () => {
    const t = trial([`${harness}/review-text`, "codex/other"]);
    expect(t.calls).toHaveLength(1);
    expect(t.last).toMatchObject({ action: "finish", result: { decision: "changes" } });
  });
  it(`${harness}は未完了の応答を承認しない`, () => {
    const t = trial([`${harness}/incomplete`, "claude/other"]);
    expect(t.status).not.toBe(0);
    expect(t.calls).toHaveLength(1);
    expect(t.last?.action).toBe("stop");
  });
}
it.each(["wrong", "stale", "empty", "invalid", "auth", "unknown", "quota", "mixed", "quoted"])(
  "別対象・根拠不足・恒久エラーを止める %s",
  (issue) => {
    const t = trial([`codex/${issue}`, "claude/other"]);
    expect(t.calls).toHaveLength(1);
    expect(t.last?.action).toBe("stop");
    expect(t.status).not.toBe(0);
  },
);
it.each([
  ["ambiguous", "unknown"],
  ["spending", "billing"],
])("429を安易に再試行しない %s", (kind, reason) => {
  const t = trial([`codex/diagnostic-${kind}`, "claude/other"]);
  expect(t.calls).toHaveLength(1);
  expect(t.last).toEqual({ action: "stop", reason });
});
it("短期レート制限が明示された429なら次の候補に依頼する", () => {
  const t = trial(["codex/diagnostic-rate", "claude/other"]);
  expect(t.calls.map((c) => c.name)).toEqual(["codex", "claude"]);
  expect(t.last?.action).toBe("finish");
});
it("課金条件未確認、再委任、機密を含む依頼では起動しない", () => {
  for (const opts of [
    { verified: [] },
    { nested: true },
    { request: { ...exampleRequest, context: "Authorization: Bearer private-probe" } },
    { request: { ...exampleRequest, token: "private-probe" } },
  ]) {
    const t = trial(["claude/preferred"], opts);
    expect(t.calls).toEqual([]);
    expect(t.status).not.toBe(0);
    expect(JSON.stringify(t.messages) + t.stderr).not.toContain("private-probe");
  }
});
it("非対応の見送りを明示されるまで別の候補を起動しない", () => {
  const order = ["claude/unsupported", "codex/other"];
  const paused = trial(order);
  expect(paused.calls).toHaveLength(1);
  expect(paused.messages[0]?.action).toBe("decide");
  expect(paused.status).not.toBe(0);
  const continued = trial(order, { reply: "skip" });
  expect(continued.calls.map((c) => c.name)).toEqual(["claude", "codex"]);
  expect(continued.last).toMatchObject({ action: "finish", candidate: { model: "other" } });
});
it("通常の調査結果は承認に数えない", () => {
  const t = trial(["codex/report"], { request: { ...exampleRequest, mode: "report" } });
  expect(t.last).toMatchObject({ action: "finish", result: { decision: "report" } });
  expect(
    trial(["codex/approve"], { request: { ...exampleRequest, mode: "report" } }).last?.action,
  ).toBe("stop");
});

it("ツールを呼ばない標準委任は成功扱いにしない", () => {
  const t = trial([]);
  expect(t.calls).toHaveLength(0);
  expect(t.last).toEqual({ action: "native" });
  expect(t.status).not.toBe(0);
});
it("ハーネスが別モデルの使用を報告したら停止する", () => {
  const t = trial(["antigravity/substituted", "codex/other"]);
  expect(t.calls).toHaveLength(1);
  expect(t.last?.action).toBe("stop");
});
it("候補が変わるたびに課金条件を確認する", () => {
  const run = trial(["codex/transient", "claude/other"], { verified: ["codex"] });
  expect(run.calls.map((c) => c.name)).toEqual(["codex"]);
  expect(run.last).toMatchObject({ action: "stop", reason: "billing" });
});
it.each(["auth", "billing", "incomplete", "changes"])(
  "タイムアウトの前に応答や失敗の記録があれば停止する %s",
  (event) => {
    const t = timedTrial([`claude/timeout-${event}`, "codex/other"], ["claude"]);
    expect(t.calls).toHaveLength(1);
    expect(t.last?.action).toBe("stop");
    expect(t.status).not.toBe(0);
  },
  30_000,
);
it("何も返さなかった委任先のタイムアウト時だけ次の候補に進む", () => {
  const t = timedTrial(["claude/timeout-silent", "codex/settled"], ["claude", "codex"]);
  expect(t.calls).toHaveLength(2);
  expect(t.last?.action).toBe("finish");
}, 30_000);
it.each(["month", "conflict", "long", "unknown-window", "past-edge"])(
  "長期または長さが分からない制限では次の候補に渡さない %s",
  (kind) => {
    const t = trial([`codex/diagnostic-${kind}`, "claude/other"]);
    expect(t.calls).toHaveLength(1);
    expect(t.last?.action).toBe("stop");
  },
);
it("再試行まで60秒の明示的なレート制限を一時障害として扱う", () => {
  const t = trial(["codex/diagnostic-edge", "claude/other"]);
  expect(t.calls).toHaveLength(2);
  expect(t.last?.action).toBe("finish");
});
