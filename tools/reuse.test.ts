import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { parse } from "yaml";

it("同じPRへの追加pushだけが進行中の検査を中止する", () => {
  const { concurrency } = parse(readFileSync(".github/workflows/pr.yml", "utf8"));
  expect(concurrency.group).toBe(
    "validation-${{ github.event.pull_request.number || github.run_id }}",
  );
  expect(concurrency["cancel-in-progress"]).toBe("${{ github.event.action == 'synchronize' }}");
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
