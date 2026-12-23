export type Revision = {
  conflict?: boolean;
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

export const commitSubject = (message: string) => message.trim().split(/\r?\n/, 1)[0] ?? "";
export const existingFix = (subject: string) => subject.startsWith("fix(existing): ");
export const existingTest = (subject: string) => subject.startsWith("test(existing): ");

function presentation(row: Revision) {
  return (
    row.subject.startsWith("style(web): ") &&
    row.files.every(
      (path) =>
        path.endsWith(".md") ||
        path === "apps/web/index.html" ||
        (!testPath(path) && /^apps\/web\/src\/.+\.(?:css|tsx?|svg)$/.test(path)),
    )
  );
}

// Validate the actual per-parent paths. A final diff hides changes later reverted.
export function verifyCycle(title: string, records: Revision[]) {
  const errors: string[] = [];
  const sync = (c: Revision) => c.conflict && c.subject.startsWith("chore(sync): ");
  const changes = records.filter((c) => !sync(c));
  const codeCommits = changes.filter((c) => c.files.some(implementation));
  const onlyRefactoring =
    kind(title) === "refactor" &&
    codeCommits.every((c) => kind(c.subject) === "refactor") &&
    !changes.some((c) => c.files.some(testPath));
  const needsTests = codeCommits.length > 0 && !onlyRefactoring;
  const needsImplementation = codeCommits.some((c) => !presentation(c) && !existingFix(c.subject));
  let red = false;
  let completed = false;
  for (const row of records) {
    if (row.conflict) {
      if (
        row.removed.some(testPath) ||
        (row.files.some(testPath) && row.files.some(implementation))
      )
        errors.push(`${row.sha.slice(0, 12)} 競合解消で試験削除や混在はできません`);
      if (sync(row)) continue;
    }
    if (presentation(row)) continue;
    if (existingFix(row.subject)) {
      if (!row.files.some(implementation) || row.files.some(testPath) || row.removed.some(testPath))
        errors.push(`${row.sha.slice(0, 12)} 既存試験での修正にテスト変更は含められません`);
      completed = true;
      continue;
    }
    if (existingTest(row.subject)) {
      const allowed = (path: string) => testPath(path) && path !== "tools/verify.ts";
      if (
        !row.files.some(allowed) ||
        row.files.some((path) => !allowed(path) && !path.endsWith(".md")) ||
        row.removed.some(testPath)
      ) {
        errors.push(
          `${row.sha.slice(0, 12)} 既存検証はテスト専用の変更と資料に限り、試験の削除はできません`,
        );
      }
      continue;
    }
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
  if (needsTests && (red || (needsImplementation && !completed)))
    errors.push("テストに対応する実装コミットが必要です");
  return errors;
}
