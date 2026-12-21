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

// Recognize test entry points as text only. Never execute commands supplied by a PR.
function hasTestCommand(verification: string) {
  const pnpm =
    /^pnpm +(?:--filter(?:=| +)\S+ +)*(?:run +)?(?:test(?::[\w-]+)?|check|dev:verify|exec +(?:playwright +test|vitest))(?: |$)/;
  for (const line of verification.split("\n")) {
    if (!/^[-*]\s+再現\s+/.test(line)) continue;
    for (const [, code] of line.matchAll(/\x60([^\x60]+)\x60/g)) {
      if (
        code
          ?.split(/\s*&&\s*/)
          .some((cmd) => pnpm.test(cmd) || /^(?:cargo +test|node +--test)(?: |$)/.test(cmd))
      )
        return true;
    }
  }
  return false;
}

const kind = (subject: string) => subject.split(/[(:!]/, 1)[0];
function evidence(text: string, stage: string, sha: string) {
  const match = new RegExp(
    `^[-*][^\\S\\n]+${stage}[^\\S\\n]+\`?([0-9a-f]{12,40})\`?[^\\S\\n]+\\S.*$`,
    "gm",
  );
  return [...text.matchAll(match)].some((line) => line[1] && sha.startsWith(line[1]));
}

// Validate the actual per-parent paths. A final diff hides changes later reverted.
export function verifyCycle(title: string, records: Revision[], verification: string) {
  const errors: string[] = [];
  const codeCommits = records.filter((c) => c.files.some(implementation));
  const onlyRefactoring =
    kind(title) === "refactor" &&
    codeCommits.every((c) => kind(c.subject) === "refactor") &&
    !records.some((c) => c.files.some(testPath));
  const needsTests = codeCommits.length > 0 && !onlyRefactoring;
  let red: Revision | undefined;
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
      red = row;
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
    if (!evidence(verification, "Red", red.sha) || !evidence(verification, "Green", row.sha))
      errors.push(`${id} 検証欄に対応する Red と Green のSHAと結果が必要です`);
    completed = true;
    red = undefined;
  }
  if (needsTests && (red || !completed)) errors.push("テストに対応する実装コミットが必要です");
  if (needsTests && !hasTestCommand(verification)) errors.push("検証欄に再現コマンドが必要です");
  return errors;
}
