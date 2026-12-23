import { expect, it } from "vitest";
import { report } from "./ci-report.ts";

const at = (s: number) => new Date(s * 1000).toISOString();
const sample = (id: number, end: number) => ({
  phase: "1",
  kind: "docs",
  run: {
    databaseId: id,
    createdAt: at(0),
    attempt: 1,
    event: "pull_request",
    headSha: "abc",
    conclusion: "success",
    jobs: [
      { name: "pr-ci", startedAt: at(4), completedAt: at(end), conclusion: "success" },
      { name: "coverage", startedAt: at(1), completedAt: at(50), conclusion: "skipped" },
    ],
  },
  pr: { number: id, headRefOid: "abc", createdAt: at(0), mergedAt: at(60) },
});
it("初回成功の待機、担当合計と統合を分け、再試行や中止を除外する", () => {
  const a = sample(1, 10),
    b = sample(2, 20),
    retry = sample(3, 40),
    failed = sample(3, 30),
    cancel = sample(4, 50);
  retry.run.attempt = 2;
  failed.run.conclusion = "failure";
  cancel.run.conclusion = "cancelled";
  const result = report([failed, a, b, retry, cancel]);
  expect(result.groups).toEqual([
    {
      phase: "1",
      kind: "docs",
      elapsed: [2, 15, 20],
      queue: [2, 4, 4],
      runner: [2, 11, 16],
      merge: [2, 60, 60],
    },
  ]);
  expect(result.excluded).toEqual([3, 3, 4]);
  expect(result.recovered).toEqual([3]);
});
it("対象の重複、別版の統合、欠けた必須検査は数えない", () => {
  const row = sample(1, 10);
  expect(() => report([row, row])).toThrow();
  row.pr.headRefOid = "other";
  expect(report([row]).groups[0]?.merge).toEqual([0, null, null]);
  row.run.jobs = [];
  expect(() => report([row])).toThrow();
});
