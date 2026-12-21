import { expect, it } from "vitest";
import { eligible, type Gate, type Review, register } from "./registration.ts";

const target = { pr: 20, sha: "a".repeat(40), branch: "ci/7-review-gates" };
const review: Review = {
  ...target,
  reviewer: "独立レビュアー",
  reason: "合意済みの仕様と検証を照合",
  decision: "approve",
  requirement: "existing",
  milestone: false,
  requested: false,
  unresolved: 0,
};
const gate: Gate = { ...target, requested: false, pending: false, checked: true };
const human = {
  ...target,
  reviewer: "担当者",
  source: "human-chat" as const,
  kind: "accepted" as const,
  result: "対象の操作を確認",
};
it("指摘なしの独立レビューを最新のPRにだけ適用する", () => {
  expect(eligible(review, gate)).toBe(true);
  for (const change of [
    { pr: 21 },
    { branch: "ci/8-other" },
    { sha: "b".repeat(40) },
    { checked: false },
    { pending: true },
  ])
    expect(eligible(review, { ...gate, ...change })).toBe(false);
});
it("根拠のない期待値緩和、未対応の指摘、判定の欠落を拒否する", () => {
  for (const change of [
    { decision: "hold" as const, reason: "BとDのうちDの保存を期待から除外する根拠がない" },
    { reason: " " },
    { reviewer: "" },
    { unresolved: 1 },
  ])
    expect(eligible({ ...review, ...change }, gate)).toBe(false);
});
it("ラベルを外しても個別指定・節目・新規要件には明示的な了承が必要", () => {
  for (const [input, state] of [
    [review, { ...gate, requested: true }],
    [{ ...review, milestone: true }, gate],
    [{ ...review, requested: true }, gate],
    [{ ...review, requirement: "changed" }, gate],
    [{ ...review, requirement: "new" }, gate],
  ] as const) {
    expect(eligible(input, state)).toBe(false);
    expect(eligible({ ...input, human }, state)).toBe(true);
    expect(eligible({ ...input, human: { ...human, sha: "b".repeat(40) } }, state)).toBe(false);
  }
});

it("記録失敗・記録中の追加コミットでは成功を登録しない", () => {
  for (const fail of [true, false]) {
    const calls: string[] = [];
    const state = { ...gate };
    expect(() =>
      register(review, {
        inspect: () => state,
        save: () => {
          calls.push("save");
          state.sha = "b".repeat(40);
          return fail ? "" : "record";
        },
        publish: () => calls.push("publish"),
        merge: () => {
          calls.push("merge");
        },
      }),
    ).toThrow();
    expect(calls).toEqual(["save"]);
  }
});
it("人の確認者と版を記録してから登録と自動マージを行う", () => {
  const calls: string[] = [];
  register(
    { ...review, human },
    {
      inspect: () => gate,
      save: (body) => {
        expect(body).toContain(human.reviewer);
        expect(body).toContain(human.sha);
        calls.push("save");
        return "記録";
      },
      publish: (url) => calls.push(url),
      merge: () => {
        calls.push("merge");
      },
    },
  );
  expect(calls).toEqual(["save", "記録", "merge"]);
});

import { vi } from "vitest";
import { queueSquash } from "./registration.ts";

const pending = new Error('GraphQL: Required status check "pr-ci" is expected. (mergePullRequest)');
const ready = () => "open" as const;
const wait = async () => {};
it("ドラフト解除直後の検査開始待ちでは対象を再確認し、マージ設定だけ再試行する", async () => {
  const read = vi.fn(ready);
  const request = vi.fn().mockImplementationOnce(() => {
    throw pending;
  });
  await queueSquash(read, request, wait);
  expect(request).toHaveBeenCalledTimes(2);
  expect(read).toHaveBeenCalledTimes(2);
});
it("対象の変更、設定済み、別エラーでは再送しない", async () => {
  for (const state of ["changed", "done", "other"]) {
    const read = vi
      .fn<() => "open" | "done">()
      .mockReturnValueOnce("open")
      .mockImplementation(() => {
        if (state === "changed") throw Error("更新済み");
        return "done";
      });
    const request = vi.fn(() => {
      throw state === "other" ? Error("権限不足") : pending;
    });
    const result = queueSquash(read, request, wait);
    if (state === "done") await result;
    else await expect(result).rejects.toThrow(state === "other" ? "権限不足" : "更新済み");
    expect(request).toHaveBeenCalledTimes(1);
  }
});
it("検査開始待ちが続く場合は3回で停止する", async () => {
  const request = vi.fn(() => {
    throw pending;
  });
  await expect(queueSquash(ready, request, wait)).rejects.toThrow(pending.message);
  expect(request).toHaveBeenCalledTimes(3);
});
