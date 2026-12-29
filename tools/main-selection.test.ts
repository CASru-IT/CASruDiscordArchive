import { expect, it } from "vitest";
import { mainSelection } from "./main-selection.ts";

const base = "a".repeat(40),
  sha = "b".repeat(40),
  head = "c".repeat(40),
  tree = "d".repeat(40);
const input = { sha, base, tree, parents: [base], branch: "refs/heads/main", attempt: "1" };
const pr = {
  number: 42,
  merge_commit_sha: sha,
  merged_at: "now",
  base: { ref: "main" },
  head: { sha: head },
};
it("同じ親・PR・対象版・ツリーの成功だけをmainに再利用する", () => {
  const matched = (id: string) => id === `validated 42 ${base} ${head} ${tree}`;
  expect(mainSelection(input, () => [pr], matched)).toBe("same");
  for (const other of [
    { ...pr, number: 4 },
    { ...pr, merged_at: null },
    { ...pr, merge_commit_sha: head },
    { ...pr, base: { ref: "dev" } },
  ])
    expect(mainSelection(input, () => [other], matched)).toBe("diff");
  expect(mainSelection({ ...input, tree: head }, () => [pr], matched)).toBe("diff");
  expect(
    mainSelection(
      input,
      () => [pr],
      () => false,
    ),
  ).toBe("diff");
  expect(
    mainSelection(
      input,
      () => {
        throw Error();
      },
      matched,
    ),
  ).toBe("diff");
  expect(mainSelection({ ...input, attempt: "2" }, () => [pr], matched)).toBe("diff");
  expect(mainSelection({ ...input, parents: [head] }, () => [pr], matched)).toBe("all");
  expect(mainSelection({ ...input, branch: "refs/tags/v0.1.0" }, () => [pr], matched)).toBe("all");
});
