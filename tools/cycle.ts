export type Revision = {
  sha: string;
  subject: string;
  files: string[];
  removed: string[];
};

function testPath(path: string) {
  return (
    /^features\/.*\.(?:feature|[jt]sx?)$/.test(path) ||
    /\.(?:test|spec|integration)\.[jt]sx?$/.test(path) ||
    path === "tools/verify.ts"
  );
}
function implementation(path: string) {
  if (testPath(path) || path.endsWith(".md")) return false;
  return (
    /^(?:apps|packages|tools|infra|scripts|\.github\/(?:actions|workflows))\//.test(path) ||
    /^(?:Dockerfile|compose\.ya?ml|package\.json|pnpm-(?:lock|workspace)\.yaml|.*\.(?:[cm]?[jt]s|rs))$/.test(
      path,
    )
  );
}

const kind = (subject: string) => subject.split(/[(:!]/, 1)[0];

// Validate the actual per-parent paths. A final diff hides changes later reverted.
export function verifyCycle(title: string, records: Revision[]) {
  const errors: string[] = [];
  const codeCommits = records.filter((c) => c.files.some(implementation));
  const onlyRefactoring =
    kind(title) === "refactor" &&
    codeCommits.every((c) => kind(c.subject) === "refactor") &&
    !records.some((c) => c.files.some(testPath));
  const needsTests = codeCommits.length > 0 && !onlyRefactoring;
  let red = false;
  let completed = false;
  for (const row of records) {
    const test = row.files.some(testPath);
    const code = row.files.some(implementation);
    const id = row.sha.slice(0, 12);
    if (test && code) errors.push(`${id} テストと実装を別のコミットにしてください`);
    if (!needsTests) continue;
    if (test) {
      if (!["test", "spec"].includes(kind(row.subject) ?? "") || row.removed.some(testPath))
        errors.push(`${id} テストを残して test または spec で分けてください`);
      red = true;
      continue;
    }
    if (!code) continue;
    if (kind(row.subject) === "refactor") {
      if (!completed || red) errors.push(`${id} 整理は実装と検証の後に分けてください`);
      continue;
    }
    if (["test", "spec"].includes(kind(row.subject) ?? ""))
      errors.push(`${id} 実装にテストの変更種別は使えません`);
    if (!red) {
      errors.push(`${id} 実装に先行するテストが必要です`);
      continue;
    }
    completed = true;
    red = false;
  }
  if (needsTests && (red || !completed)) errors.push("テストに対応する実装コミットが必要です");
  return errors;
}
