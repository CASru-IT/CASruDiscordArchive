type Merged = {
  number: number;
  merge_commit_sha: string;
  merged_at: string | null;
  base: { ref: string };
  head: { sha: string };
};
export function mainSelection(
  input: {
    sha: string;
    base: string;
    tree: string;
    parents: string[];
    branch: string;
    attempt: string;
  },
  pulls: () => Merged[],
  passed: (identity: string, head: string) => boolean,
) {
  const { sha, base, tree, parents, branch, attempt } = input;
  if (
    branch !== "refs/heads/main" ||
    parents.length !== 1 ||
    parents[0] !== base ||
    ![sha, base, tree].every((x) => /^[0-9a-f]{40}$/.test(x))
  )
    return "all";
  if (attempt !== "1") return "diff";
  try {
    const matches = pulls().filter(
      (p) => p.merged_at && p.base.ref === "main" && p.merge_commit_sha === sha,
    );
    const pr = matches[0];
    if (
      matches.length === 1 &&
      pr &&
      Number.isSafeInteger(pr.number) &&
      /^[0-9a-f]{40}$/.test(pr.head.sha) &&
      passed(`validated ${pr.number} ${base} ${pr.head.sha} ${tree}`, pr.head.sha)
    )
      return "same";
  } catch {
    console.warn("マージ済みPRと照合できないため差分を再検査します");
  }
  return "diff";
}
