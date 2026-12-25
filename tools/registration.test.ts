import { expect, it } from "vitest";
import { eligible, type Gate, type Review, record, register } from "./registration.ts";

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
const gate: Gate = { ...target, targets: [], requested: false, pending: false, checked: true };
const human = {
  ...target,
  reviewer: "担当者",
  source: "human-chat" as const,
  kind: "accepted" as const,
  result: "対象の操作を確認",
};
it("先行試験の省略は同じ版の全変更に具体的な根拠と成功結果が必要", () => {
  const parent = "b".repeat(40);
  const files = ["apps/web/src/Header.css", "infra/web.conf"];
  const state = { ...gate, targets: [{ sha: target.sha, parent, files }] };
  const entry = {
    sha: target.sha,
    parent,
    head: target.sha,
    files: files.slice(0, 1),
    method: "direct" as const,
    risk: "折り返し",
    reason: "余白のみで実画面が適切",
    procedure: "ヘッドレスで一覧を開く",
    expected: "1行表示",
    actual: "1行に収まった",
    passedAt: target.sha,
    finalPassed: true,
    candidatePassed: true,
  };
  const other = {
    ...entry,
    files: files.slice(1),
    method: "existing" as const,
    risk: "権限漏れ",
    reason: "既存の拒否例で検知",
    procedure: "権限試験",
    expected: "拒否",
    actual: "拒否した",
  };
  const valid = { ...review, verification: [entry, other] };
  expect(eligible(valid, state)).toBe(true);
  const mixed = { ...state, targets: [{ sha: target.sha, parent, files, mixed: true }] };
  const evidence = {
    sha: target.sha,
    specification: "仕様から上限を算出",
    expectations: "期待値の変更なし",
    reproduction: "親で上限超過を再現",
    boundaries: "境界と権限エラーを確認",
    mutation: "条件を反転し失敗",
    regression: "既存の拒否例も維持",
  };
  const extra = {
    pr: target.pr,
    sha: target.sha,
    reviewer: "追加担当",
    decision: "approve" as const,
    unresolved: 0,
    findings: [evidence],
  };
  const approved = { ...valid, implementer: "実装担当", additional: extra };
  expect(eligible(valid, mixed)).toBe(false);
  expect(eligible(approved, mixed)).toBe(true);
  expect(record(approved)).toContain(evidence.mutation);
  for (const change of [
    { reviewer: review.reviewer },
    { reviewer: " 実装担当 " },
    { sha: parent },
    { pr: 21 },
    { unresolved: 1 },
    { decision: "hold" as const },
    { findings: [] },
    { findings: [evidence, evidence] },
    { findings: [{ ...evidence, sha: parent }] },
    { findings: [{ ...evidence, reproduction: " " }] },
  ]) {
    expect(eligible({ ...approved, additional: { ...extra, ...change } }, mixed)).toBe(false);
  }
  expect(eligible({ ...approved, decision: "hold" }, mixed)).toBe(false);
  expect(eligible(approved, { ...mixed, checked: false })).toBe(false);
  expect(eligible(review, state)).toBe(false);
  expect(eligible({ ...review, verification: [entry] }, state)).toBe(false);
  expect(eligible({ ...review, verification: [entry, entry] }, state)).toBe(false);
  for (const change of [
    { reason: " " },
    { risk: "" },
    { procedure: "" },
    { expected: "" },
    { actual: "" },
    { head: parent },
    { sha: parent },
    { parent: target.sha },
    { passedAt: parent },
    { files: [] },
    { finalPassed: false },
    { candidatePassed: false },
    { method: "new" as const, failure: "後から追加" },
  ]) {
    expect(eligible({ ...review, verification: [entry, { ...other, ...change }] }, state)).toBe(
      false,
    );
  }
  expect(eligible({ ...valid, decision: "hold" }, state)).toBe(false);
  const measured = { ...other, method: "measured" as const };
  expect(eligible({ ...review, verification: [entry, measured] }, state)).toBe(true);
  const regression = {
    ...other,
    method: "regression" as const,
    failedAt: parent,
    failure: "拒否されなかった",
  };
  expect(eligible({ ...review, verification: [entry, regression] }, state)).toBe(true);
  expect(
    eligible({ ...review, verification: [entry, { ...regression, failedAt: target.sha }] }, state),
  ).toBe(false);
  const test = {
    sha: parent,
    parent: "c".repeat(40),
    files: ["tools/auth.test.ts"],
    green: target.sha,
  };
  const full = { ...state, targets: [test, ...state.targets] };
  const red = {
    ...entry,
    sha: test.sha,
    parent: test.parent,
    files: test.files,
    failedAt: test.sha,
    failure: "権限がなくても成功",
    method: "new" as const,
  };
  expect(eligible({ ...valid, verification: [red, entry, other] }, full)).toBe(true);
  for (const change of [
    { failure: "" },
    { failedAt: test.parent },
    { passedAt: test.sha },
    { method: "existing" as const },
  ]) {
    expect(eligible({ ...valid, verification: [{ ...red, ...change }, entry, other] }, full)).toBe(
      false,
    );
  }
});
it("中間の失敗を残し、先行試験ごとに後続の成功版と順序を説明する", () => {
  const [a, b, c, d, e] = ["a", "b", "c", "d", "e"].map((x) => x.repeat(40)) as [
    string,
    string,
    string,
    string,
    string,
  ];
  const row = (sha: string, parent: string, file: string) => ({ sha, parent, files: [file] });
  const before = { ...row(b, a, "tools/other.ts"), implementation: true };
  const test = { ...row(c, b, "tools/a.test.ts"), green: d };
  const initial = { ...row(d, c, "tools/a.ts"), implementation: true };
  const last = { ...row(e, d, "tools/a.ts"), implementation: true };
  const state = { ...gate, sha: e, targets: [before, test, initial, last] };
  const pass = (r: typeof initial) => ({
    ...r,
    head: e,
    risk: "権限漏れ",
    reason: "拒否例を実行",
    procedure: "閲覧試験",
    actual: "拒否",
    expected: "拒否",
    method: "existing" as const,
    passedAt: r.sha,
    candidatePassed: true,
    finalPassed: true,
  });
  const failed = {
    ...pass(initial),
    method: "intermediate" as const,
    candidatePassed: false,
    failedAt: d,
    failure: "閲覧できた",
    passedAt: e,
  };
  const red = {
    ...pass({ ...test, implementation: false }),
    method: "new" as const,
    failedAt: c,
    failure: "閲覧できた",
    passedAt: e,
    sequence: "bは別機能で、dでは失敗が続きeで初めて拒否",
  };
  const input = { ...review, sha: e };
  const proof = [pass(before), red, failed, pass(last)];
  expect(eligible({ ...input, verification: proof }, state)).toBe(true);
  for (const change of [{ passedAt: b }, { passedAt: d }, { sequence: "" }]) {
    expect(
      eligible(
        { ...input, verification: [pass(before), { ...red, ...change }, failed, pass(last)] },
        state,
      ),
    ).toBe(false);
  }
  expect(
    eligible(
      { ...input, verification: [pass(before), red, { ...failed, failure: "" }, pass(last)] },
      state,
    ),
  ).toBe(false);
  const post = { ...red, passedAt: d, sequence: "" };
  expect(
    eligible({ ...input, verification: [pass(before), post, pass(initial), pass(last)] }, state),
  ).toBe(false);
});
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

const base = "b".repeat(40);
const candidate = { sha: target.sha, parent: base };
const evidence = {
  ...candidate,
  tests: "投稿閲覧の全行",
  candidatePassed: true,
  finalPassed: true,
};
const gateWithHistory = { ...gate, existing: [candidate] };
it("候補と親を一対一で照合し、不一致や対象外の記録では公開しない", () => {
  for (const existing of [
    [],
    [evidence, evidence],
    [{ ...evidence, parent: target.sha }],
    [{ ...evidence, tests: " " }],
    [{ ...evidence, candidatePassed: false }],
    [{ ...evidence, finalPassed: false }],
  ]) {
    const input = { ...review, existing };
    expect(eligible(input, gateWithHistory)).toBe(false);
  }
  expect(eligible(review, gateWithHistory)).toBe(false);
  expect(eligible({ ...review, existing: [evidence] }, gate)).toBe(false);
  expect(
    eligible(
      { ...review, existing: [evidence, evidence] },
      { ...gate, existing: [candidate, { ...candidate, sha: "c".repeat(40) }] },
    ),
  ).toBe(false);
});
it("既存試験で直した場合は同じ試験が親で失敗した証拠も必要", async () => {
  const { inspectHistory } = await import("./registration.ts");
  const existing = inspectHistory(() => [
    { sha: target.sha, parents: [base], subject: "fix(existing): 例外処理を復旧する" },
  ])({ base, head: target.sha, count: 1 });
  expect(eligible({ ...review, existing: [evidence] }, { ...gate, existing })).toBe(false);
  expect(
    eligible({ ...review, existing: [{ ...evidence, parentFailed: true }] }, { ...gate, existing }),
  ).toBe(true);
});
it("承認記録に候補・親・試験の説明を残す", () => {
  let saved = "";
  register(
    { ...review, existing: [evidence] },
    {
      inspect: () => gateWithHistory,
      save: (body) => (saved = body),
      publish: () => {},
      merge: () => {},
    },
  );
  for (const value of [target.sha, base, evidence.tests]) expect(saved).toContain(value);
});
it("履歴を一度照合し、欠落・重複・非線形・照合中の変更では登録しない", async () => {
  const { inspectHistory } = await import("./registration.ts");
  const first = {
    sha: "c".repeat(40),
    parents: [base],
    subject: "test(existing): 投稿閲覧を確認する",
  };
  const last = { sha: target.sha, parents: [first.sha], subject: "docs: 結果を説明する" };
  const revision = { base, head: target.sha, count: 2 };
  let calls = 0;
  const inspect = inspectHistory(() => {
    calls++;
    return [first, last];
  });
  expect(inspect(revision)).toEqual([{ sha: first.sha, parent: base }]);
  expect(inspect(revision)).toEqual([{ sha: first.sha, parent: base }]);
  expect(calls).toBe(1);
  for (const rows of [
    [last],
    [first, first],
    [first, { ...last, parents: [first.sha, base] }],
    [first, { ...last, parents: [base] }],
    [{ ...first, parents: [target.sha] }, last],
    [first, { ...last, sha: base }],
  ]) {
    expect(() => inspectHistory(() => rows)(revision)).toThrow();
  }
  const actions: string[] = [];
  let checks = 0;
  expect(() =>
    register(
      { ...review, existing: [{ ...evidence, sha: first.sha }] },
      {
        inspect: () => ({
          ...gate,
          existing: inspect(++checks === 1 ? revision : { ...revision, head: "d".repeat(40) }),
        }),
        save: () => "record",
        publish: () => {
          actions.push("publish");
        },
        merge: () => {
          actions.push("merge");
        },
      },
    ),
  ).toThrow();
  expect(actions).toEqual([]);
});
