import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { verifyCycle } from "./cycle.ts";

import { inspectHistory } from "./registration.ts";

it("複数回のmain同期を両検査で照合し、競合解消だけを作業側の差分に含める", async ({
  onTestFinished,
}) => {
  const cwd = mkdtempSync(join(tmpdir(), "sync-"));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
  git("init", "-b", "main");
  git("config", "user.name", "fixture");
  git("config", "user.email", "fixture@example.invalid");
  const head = () => git("rev-parse", "HEAD");
  function add(file: string, value: string) {
    writeFileSync(join(cwd, file), value);
    git("add", file);
  }
  function commit(subject: string) {
    git("commit", "-m", subject);
    return head();
  }
  const sync = "chore(sync): 最新のmainを取り込む";
  add("a.ts", "old");
  const fork = commit("initial");
  git("switch", "-c", "work");
  add("a.test.ts", "case");
  const red = commit("test: 変更を確認する");
  add("a.ts", "work");
  const green = commit("feat: 変更する");
  git("switch", "main");
  add("main.test.ts", "main");
  const one = commit("test: 別の試験");
  git("switch", "work");
  git("merge", "-m", sync, "main");
  const merged = head();
  git("switch", "main");
  add("a.ts", "main");
  const base = commit("fix: 変更する");
  git("switch", "work");
  expect(() => git("merge", "main")).toThrow();
  add("a.ts", "both");
  const resolved = commit("fix(existing): 競合を解消する");
  add("notes.md", "note");
  const last = commit("docs: 追記する");
  const before = { base: one, head: merged, count: 3 };
  expect(
    inspectHistory(
      () => [
        { sha: red, parents: [fork], subject: "test: 変更を確認する" },
        { sha: green, parents: [red], subject: "feat: 変更する" },
        { sha: merged, parents: [green, one], subject: sync },
      ],
      () => [fork, one],
    )(before),
  ).toEqual([]);
  const { readHistory } = await import("./history.ts");
  const read = () => readHistory(base, last, cwd);
  const rows = read();
  expect(rows.map((r) => r.sha)).toEqual([red, green, merged, resolved, last]);
  expect(rows.map((r) => r.files)).toEqual([["a.test.ts"], ["a.ts"], [], ["a.ts"], ["notes.md"]]);
  expect(verifyCycle("feat: 変更する", rows)).toEqual([]);
  const revision = { base, head: last, count: 5 };
  expect(inspectHistory(read, () => [fork, one, base])(revision)).toEqual([
    { sha: resolved, parent: merged, fix: true },
  ]);
  expect(() =>
    inspectHistory(() => readHistory(base, merged, cwd))({ ...revision, head: merged, count: 3 }),
  ).toThrow();
  const synced = rows.map((r) => (r.sha === resolved ? { ...r, subject: sync } : r));
  const existing = inspectHistory(
    () => synced,
    () => [fork, one, base],
  )(revision);
  expect(existing).toEqual([{ sha: resolved, parent: merged }]);
  const target = { pr: 1, branch: "ci/1-sync", sha: last };
  const gate = {
    ...target,
    targets: [],
    existing,
    requested: false,
    pending: false,
    checked: true,
  };
  const review = {
    ...target,
    decision: "approve" as const,
    reviewer: "確認者",
    reason: "競合差分を照合",
    requirement: "existing" as const,
    requested: false,
    milestone: false,
    unresolved: 0,
  };
  const { eligible } = await import("./registration.ts");
  expect(eligible(review, gate)).toBe(false);
  expect(
    eligible(
      {
        ...review,
        existing: [
          {
            sha: resolved,
            parent: merged,
            tests: "解消内容を再検証",
            candidatePassed: true,
            finalPassed: true,
          },
        ],
      },
      gate,
    ),
  ).toBe(true);
  const synthetic = (tree: string, ...parents: string[]) =>
    git(
      "commit-tree",
      git("rev-parse", tree + "^{tree}"),
      ...parents.flatMap((p) => ["-p", p]),
      "-m",
      sync,
    );
  expect(() => readHistory(base, synthetic(last, green, one), cwd)).toThrow("競合以外");
  for (const bad of [
    synthetic(merged, green, one, base),
    synthetic(merged, green, last),
    synthetic(merged, one, green),
    synthetic(merged, merged, fork),
  ]) {
    expect(() => readHistory(base, bad, cwd)).toThrow();
  }
});
