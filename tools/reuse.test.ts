import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { parse } from "yaml";

it("同じPRへの追加pushだけが進行中の検査を中止する", () => {
  const { concurrency } = parse(readFileSync(".github/workflows/pr.yml", "utf8"));
  expect(concurrency.group).toBe(
    "validation-${{ github.event.pull_request.number && format('pr-{0}', github.event.pull_request.number) || format('run-{0}', github.run_id) }}",
  );
  expect(concurrency["cancel-in-progress"]).toBe(
    "${{ github.event.action == 'synchronize' && github.run_attempt == 1 }}",
  );
});
it("直近の試行が同じPR・両親・ツリーに対して成功した場合だけ再利用する", async () => {
  const { reusable } = await import("./reuse.ts");
  const identity = "validated 4 base head tree";
  const job = {
    name: "pr-ci",
    conclusion: "success",
    steps: [{ name: identity, conclusion: "success" }],
  };
  expect(reusable(identity, [job])).toBe(true);
  for (const name of [
    "validated 5 base head tree",
    "validated 4 old head tree",
    "validated 4 base old tree",
    "validated 4 base head other",
  ])
    expect(reusable(name, [job])).toBe(false);
  for (const conclusion of ["failure", "cancelled", "skipped", null])
    expect(reusable(identity, [{ ...job, conclusion }])).toBe(false);
  expect(reusable(identity, [])).toBe(false);
});

it("後続と未着手の編集だけを飛ばし、着手済みの中止・失敗・取得障害は再検査する", async () => {
  const { previousSuccess } = await import("./reuse.ts");
  const row = {
    id: 1,
    run_number: 10,
    run_started_at: "2026-01-01T10:00:00Z",
    run_attempt: 1,
    head_sha: "head",
    status: "completed",
    conclusion: "success",
  };
  const skipped = {
    ...row,
    display_title: "Validation edited",
    id: 2,
    run_number: 11,
    conclusion: "cancelled",
  };
  const future = { ...row, id: 4, run_number: 13, status: "pending", conclusion: null };
  const jobs = [
    {
      name: "pr-ci",
      conclusion: "success",
      steps: [{ name: "validated 4 base head tree", conclusion: "success" }],
    },
  ];
  const check = (rows: (typeof future)[] | unknown[], read: (path: string) => unknown) =>
    previousSuccess(12, "head", "validated 4 base head tree", (p) =>
      p.startsWith("workflows") ? { workflow_runs: rows, total_count: rows.length } : read(p),
    );
  const read = (p: string) =>
    p.includes("runs/2/") ? { jobs: [], total_count: 0 } : { jobs, total_count: 1 };
  expect(
    check(
      [
        { ...row, run_number: 11 },
        { ...row, run_attempt: 2, conclusion: "failure" },
      ],
      read,
    ),
  ).toBe(false);
  expect(check([{ ...skipped, display_title: "Validation reopened" }, row], read)).toBe(false);
  const retry = { ...row, run_attempt: 2, run_started_at: "2026-01-02T10:00:00Z" };
  expect(check([retry, { ...row, run_number: 11, conclusion: "failure" }], read)).toBe(true);
  expect(
    check(
      [
        { ...retry, conclusion: "failure" },
        { ...row, run_number: 11 },
      ],
      read,
    ),
  ).toBe(false);
  expect(check([{ ...row, status: "in_progress" }], read)).toBe(false);
  expect(previousSuccess(12, "head", "x", () => ({ workflow_runs: [row], total_count: 101 }))).toBe(
    false,
  );
  expect(check([future, skipped, row], read)).toBe(true);
  expect(check([skipped, row], () => ({ jobs, total_count: 1 }))).toBe(false);
  expect(check([{ ...skipped, conclusion: "failure" }, row], read)).toBe(false);
  expect(
    check([row], () => {
      throw Error("API");
    }),
  ).toBe(false);
  expect(check([row], () => ({ jobs: [] }))).toBe(false);
});

it("再試行は待機中の新版を押し出さず、自分より新しい失敗を無視できない", async () => {
  const workflow = parse(readFileSync(".github/workflows/pr.yml", "utf8"));
  expect(workflow.concurrency.queue).toBe("${{ github.run_attempt > 1 && 'max' || 'single' }}");
  expect(workflow["run-name"]).toContain("github.event.action");
  const { editOnly } = await import("./reuse.ts");
  expect(editOnly("edited", false, "1")).toBe(true);
  expect(editOnly("edited", false, "2")).toBe(false);
  expect(editOnly("edited", true, "1")).toBe(false);
  expect(editOnly("reopened", false, "1")).toBe(false);
});
