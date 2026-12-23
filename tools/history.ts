import { execFileSync, spawnSync } from "node:child_process";
import { commitSubject, type Revision } from "./cycle.ts";

export type Commit = { conflict?: boolean; sha: string; parents: string[]; subject: string };
const valid = (sha: string) => /^[a-f0-9]{40}$/.test(sha);
export function checkChain(
  rows: Commit[],
  main: string[],
  base: string,
  head: string,
  latest: boolean,
) {
  const seen = new Set(main);
  let parent = rows[0]?.parents[0];
  let position = parent ? main.indexOf(parent) : -1;
  if (!rows.length || !valid(base) || main.at(-1) !== base || position < 0)
    throw Error("mainからの分岐点を確認できません");
  for (const { sha, parents } of rows) {
    if (!valid(sha) || seen.has(sha) || parents[0] !== parent || parents.length > 2)
      throw Error("履歴が連続していません");
    if (parents.length === 2) {
      const next = main.indexOf(parents[1] ?? "");
      if (next <= position) throw Error("新しいmainだけを第2親にできます");
      position = next;
    }
    seen.add(sha);
    parent = sha;
  }
  if (parent !== head || (latest && position !== main.length - 1))
    throw Error("最新のmainとHEADを確認してください");
}

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  }).trimEnd();
}
export function mainLine(base: string, cwd = process.cwd()) {
  if (!valid(base)) throw Error("baseが不正です");
  return git(cwd, "rev-list", "--first-parent", "--reverse", base).split("\n");
}
function resolution(cwd: string, left: string, right: string) {
  const r = spawnSync("git", ["merge-tree", "--write-tree", "--name-only", "-z", left, right], {
    cwd,
    encoding: "utf8",
  });
  if (r.error || (r.status !== 0 && r.status !== 1)) throw Error("自動マージを再現できません");
  const [tree, ...paths] = r.stdout.split("\0");
  const end = paths.indexOf("");
  if (!tree || !valid(tree) || end < 0 || (r.status === 1) !== end > 0)
    throw Error("競合の判定に失敗しました");
  return { tree, conflicts: paths.slice(0, end) };
}
export function readHistory(
  base: string,
  head: string,
  cwd = process.cwd(),
): (Commit & Revision)[] {
  if (!valid(base) || !valid(head)) throw Error("SHAが不正です");
  const hashes = git(cwd, "rev-list", "--reverse", "--topo-order", base + ".." + head);
  const rows = hashes
    ? hashes.split("\n").map((sha) => ({
        sha,
        parents: git(cwd, "show", "-s", "--format=%P", sha).split(" "),
        subject: commitSubject(git(cwd, "show", "-s", "--format=%B", sha)),
      }))
    : [];
  checkChain(rows, mainLine(base, cwd), base, head, false);
  return rows.map((row) => {
    const [parent, second] = row.parents;
    if (!parent) throw Error("親がありません");
    const { tree, conflicts } = second
      ? resolution(cwd, parent, second)
      : { tree: parent, conflicts: [] };
    const paths = git(cwd, "diff", "--no-renames", "--name-status", "-z", tree, row.sha).split(
      "\0",
    );
    const files = new Set(conflicts),
      removed: string[] = [];
    for (let i = 0; i + 1 < paths.length; i += 2) {
      const path = paths[i + 1];
      if (!path || (second && !conflicts.includes(path)))
        throw Error("取り込み時の競合以外の編集は別コミットにしてください");
      files.add(path);
      if (paths[i] === "D") removed.push(path);
    }
    return { ...row, conflict: conflicts.length > 0, files: [...files], removed };
  });
}
