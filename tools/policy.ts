import { existsSync, readdirSync, readFileSync } from "node:fs";
import { type Revision, verifyCycle } from "./cycle.ts";

const type = "(?:feat|fix|refactor|perf|test|docs|style|build|ci|chore|revert|spec|ai|arch)";
const subject = new RegExp(`^${type}(?:\\([a-z][a-z0-9-]*\\))?!?: \\S[^\\r\\n]*$`, "u");
const branch = new RegExp(`^${type}/([1-9]\\d*)-[a-z0-9]+(?:-[a-z0-9]+)*$`);
export function branchIssue(value: string) {
  return Number(value.match(branch)?.[1]);
}
function validSubject(value: string) {
  return (
    subject.test(value) &&
    /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u.test(
      value.slice(value.indexOf(": ") + 2),
    )
  );
}

const plain = (body: string) =>
  body
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/^\s*\x60\x60\x60[^\n]*\n[\s\S]*?^\s*\x60\x60\x60/gm, "");
function section(body: string, heading: string) {
  return (
    plain(body)
      .split(/^##[ \t]+/m)
      .slice(1)
      .find((s) => s.split("\n")[0]?.trim() === heading)
      ?.split("\n")
      .slice(1)
      .join("\n")
      .trim() ?? ""
  );
}
type Change = {
  commits?: Revision[];
  title: string;
  branch: string;
  subjects: string[];
  body: string;
  files: string[];
};
type Issue = { number: number; body: string | null; title: string; pull_request?: unknown };
export function linked(body: string) {
  const links = [...plain(body).matchAll(/^Closes #([1-9]\d*)\s*$/gim)];
  return links.length === 1 ? Number(links[0]?.[1]) : undefined;
}
export function evaluate(change: Change, issue?: Issue, tracked: readonly string[] = change.files) {
  const warnings: string[] = [],
    errors: string[] = [];
  const id = linked(change.body);
  if (
    !id ||
    !issue ||
    issue.number !== id ||
    issue.pull_request ||
    issue.title.startsWith("[Epic]")
  )
    errors.push("Closes で対象の子・単独Issueを1件指定してください");
  if (!id || branchIssue(change.branch) !== id)
    errors.push("ブランチの書式またはIssue番号が不正です");
  if (!validSubject(change.title)) errors.push("PRタイトルの書式を確認してください");
  if (!change.subjects.length || !change.subjects.every(validSubject))
    errors.push("すべてのコミットにConventional Commitsを適用してください");
  for (const label of ["変更内容", "検証"])
    if (!/^[ \t]*[-*+][ \t]+\S/m.test(section(change.body, label)))
      errors.push(`${label}を箇条書きで記入してください`);
  if (change.commits) {
    const mixed = new Set<string>();
    errors.push(...verifyCycle(change.title, change.commits, new Map(), mixed));
    for (const sha of mixed)
      warnings.push(`${sha} テストと実装が混在。追加の独立レビューが必要です`);
  }
  const references = section(change.body, "関連資料");
  if (!references) errors.push("未記入 関連資料");
  const paths = Array.from(
    references.matchAll(
      /(?:^|[\s(\x60])(?:\.\/)?([\w./-]+\.(?:md|feature|json|ts|tsx|ya?ml|sql))(?=$|[\s)\x60#。、])/gm,
    ),
    (m) => m[1] ?? "",
  );
  const explained = /更新不要[。・、 　\n]+[^\s。]+/.test(references);
  if (paths.some((path) => !tracked.includes(path)))
    errors.push("関連資料の参照先が見つかりません");
  if (
    !explained &&
    change.files.some(
      (f) =>
        /^(apps|packages|tools|features|infra|\.github\/workflows)\//.test(f) ||
        /^(Dockerfile|compose\.yaml|package\.json)$/.test(f),
    ) &&
    !change.files.some(
      (f) =>
        paths.includes(f) &&
        /^(docs\/.*\.md|(.+\/)?(AGENTS|README|SKILL)\.md|features\/.*\.feature)$/.test(f),
    )
  )
    errors.push("仕様または資料を同じPRで更新してください");
  if (issue) {
    if (!validSubject(issue.title)) warnings.push("Issueタイトルの書式を確認してください");
    for (const label of ["背景", "目的", "受け入れ条件"]) {
      const content = section(issue.body ?? "", label);
      if (!content || (label === "受け入れ条件" && !/^- \[[ xX]\] \S/m.test(content)))
        warnings.push(`Issueの記述を確認してください ${label}`);
    }
  }
  return { errors, warnings };
}
export function impact(files: string[], unsafe = false) {
  if (unsafe || !files.length) return "all";
  const roots = new Set<string>();
  for (const file of files) {
    if (
      /^(README\.md|docs\/.+\.md|(?:apps\/web\/|features\/)?AGENTS\.md|\.agents\/skills\/casru-(?:development|preview)\/SKILL\.md)$/.test(
        file,
      )
    )
      continue;
    const root = file.match(/^((?:apps|packages)\/[a-z0-9-]+)\/src\//)?.[1];
    if (!root) return "all";
    roots.add(root);
  }
  if (!roots.size) return "docs";
  const workspaces = ["apps", "packages"]
    .flatMap((base) => readdirSync(base).map((dir) => base + "/" + dir))
    .filter((dir) => existsSync(dir + "/package.json"))
    .map((dir) => {
      const pkg = JSON.parse(readFileSync(dir + "/package.json", "utf8"));
      const uses = Object.keys({
        ...pkg.dependencies,
        ...pkg.devDependencies,
        ...pkg.peerDependencies,
        ...pkg.optionalDependencies,
      });
      return { dir, name: String(pkg.name), uses };
    });
  const names = new Map(workspaces.map((w) => [w.dir, w.name]));
  // Set iteration also visits newly added consumers, including transitive ones.
  for (const root of roots) {
    const name = names.get(root);
    if (
      !name ||
      !/^(apps\/(api|bot|web)|packages\/(archive|api-client|backfill|scope|search|simulator))$/.test(
        root,
      )
    )
      return "all";
    for (const w of workspaces) if (w.uses.includes(name)) roots.add(w.dir);
  }
  if (![...roots].some((dir) => dir.startsWith("apps/"))) return "all";
  console.log("変更ファイルと推移的な利用側", files, [...roots]);
  return [...roots].sort();
}
