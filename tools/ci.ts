import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { attempt } from "./coverage-record.ts";
import { commitSubject, type Revision } from "./cycle.ts";
import { command } from "./environment.ts";
import { evaluate, impact, linked } from "./policy.ts";

import { suite } from "./suite.ts";

function history(base: string, head: string): Revision[] {
  // Inspect the PR's commits, never the synthetic merge commit from checkout.
  const hashes = command("git", "rev-list", "--reverse", "--topo-order", `${base}..${head}`);
  if (!hashes) throw Error("PRにコミットがありません");
  return hashes.split("\n").map((sha) => {
    if (command("git", "show", "-s", "--format=%P", sha).split(" ").length !== 1)
      throw Error("開発順序を確認できるようにPRの履歴を直線にしてください");
    const subject = commitSubject(command("git", "show", "-s", "--format=%B", sha));
    const paths = command(
      "git",
      "diff",
      "--no-renames",
      "--name-status",
      "-z",
      `${sha}^`,
      sha,
    ).split("\0");
    const files: string[] = [],
      removed: string[] = [];
    for (let i = 0; i + 1 < paths.length; i += 2) {
      const path = paths[i + 1];
      if (!path) throw Error("コミットのファイル名を取得できません");
      files.push(path);
      if (paths[i] === "D") removed.push(path);
    }
    return { sha, subject, files, removed };
  });
}

function inspect() {
  const event = process.env.GITHUB_EVENT_PATH;
  const number = process.argv[2];
  if (!event && (!number || !/^\d+$/.test(number))) throw Error("pnpm ci:verify <PR番号>");
  const repository = process.env.GITHUB_REPOSITORY ?? "CASru-IT/CASruDiscordArchive";
  const pr = event
    ? JSON.parse(readFileSync(event, "utf8")).pull_request
    : JSON.parse(command("gh", "api", `repos/${repository}/pulls/${number}`));
  if (!pr) {
    if (process.env.GITHUB_EVENT_NAME !== "push") throw Error("PR情報を取得できません");
    return "all" as const;
  }
  const { base, head, title } = pr;
  if (![base.sha, head.sha].every((sha) => /^[a-f0-9]{40}$/.test(sha)))
    throw Error("コミットが不正です");
  if (!event && command("git", "rev-parse", "HEAD") !== head.sha)
    throw Error("PRの最新コミットをチェックアウトしてください");
  const commits = history(base.sha, head.sha);
  const subjects = commits.map((c) => c.subject);
  const files = command(
    "git",
    "diff",
    "--no-renames",
    "--name-only",
    "-z",
    `${base.sha}...${head.sha}`,
  )
    .split("\0")
    .filter(Boolean);
  const body = pr.body ?? "";
  const id = linked(body);
  const issue = id
    ? JSON.parse(command("gh", "api", `repos/${repository}/issues/${id}`))
    : undefined;
  const report = evaluate(
    { title, body, commits, subjects, files, branch: head.ref },
    issue,
    command("git", "ls-files", "-z").split("\0"),
  );
  for (const warning of report.warnings) console.warn(`::warning::${warning}`);
  if (report.errors.length) throw Error(report.errors.join("\n"));
  // Editing the title or body leaves the code as it was tested.
  if (event && process.env.GITHUB_EVENT_NAME === "pull_request") {
    const { action, changes } = JSON.parse(readFileSync(event, "utf8"));
    if (action === "edited" && !changes?.base && passed(repository, head.sha)) return "same";
  }
  return impact(files);
}
// The latest finished run of this suite for the commit. An unfinished one runs again.
function passed(repository: string, sha: string) {
  const name = encodeURIComponent(`validate (${process.env.SUITE})`);
  const query = `repos/${repository}/commits/${sha}/check-runs?filter=all&check_name=${name}`;
  const { check_runs: runs } = JSON.parse(command("gh", "api", query)) as {
    check_runs: { id: number; status: string; conclusion: string | null }[];
  };
  const [last] = runs.filter((r) => r.status === "completed").sort((a, b) => b.id - a.id);
  return last?.conclusion === "success";
}
function pnpm(...args: string[]) {
  execFileSync("pnpm", args, { stdio: "inherit" });
}
const run = suite(process.env.GITHUB_ACTIONS === "true" ? process.env.SUITE : undefined);
const selection = inspect();
if (selection === "same") {
  console.log("同じコミットの検査に成功しているため、記述だけを確かめました");
  process.exit(0);
}
// Only the review reads these records. A push to main has no changed lines to show.
const coverage =
  process.env.GITHUB_EVENT_NAME === "pull_request" ? resolve("coverage/raw") : undefined;
// No later step needs access to GitHub.
delete process.env.GH_TOKEN;
if (run.check) {
  if (selection === "all" || selection.some((root) => !existsSync(`${root}/package.json`))) {
    console.log("全体検査");
    pnpm("check");
  } else {
    const filters = selection.map((dir) => `--filter=...{./${dir}}`);
    console.log("影響範囲の検査", selection);
    pnpm("arch");
    // rebuild.test imports the search adapter and its workspace dependencies from dist.
    pnpm("exec", "turbo", "run", "build", "--filter=@casru/search");
    pnpm("test:tools");
    pnpm("exec", "biome", "check", ...selection);
    pnpm("exec", "turbo", "run", "typecheck", "build", "test", ...filters);
    if (selection.some((dir) => dir !== "apps/web")) pnpm("test:bdd");
    if (selection.some((dir) => dir === "apps/api" || dir.startsWith("packages/")))
      pnpm("api:verify");
  }
}
if (run.check && coverage) {
  // Repeat after the checks passed: measuring must never change their result.
  const finished = attempt(coverage, () => {
    pnpm("build:maps");
    process.env.GHERKIN_COVERAGE = coverage;
    pnpm("test:bdd");
  });
  if (!finished) console.warn("::warning::シナリオの通過を計測できませんでした");
}
if (coverage && (run.ui || run.integration)) process.env.GHERKIN_COVERAGE = coverage;
if (run.ui) {
  if (!run.check) pnpm("--filter", "@casru/api...", "build");
  if (process.env.CI === "true") pnpm("exec", "playwright", "install", "--with-deps", "chromium");
  pnpm("bdd:gen");
  pnpm("exec", "playwright", "test", "--project=ui", ...run.shard);
}
if (run.integration || run.verify) {
  if (
    selection === "all" ||
    selection.some((dir) => dir.startsWith("packages/") || dir === "apps/api" || dir === "apps/bot")
  ) {
    if (run.integration) {
      if (!run.check) pnpm("--filter", "@casru/api...", "build");
      if (!run.ui) pnpm("bdd:gen");
      pnpm("exec", "playwright", "test", "--project=integration", ...run.shard);
    }
    if (run.verify) pnpm("dev:verify");
  } else console.log("保存先を使う試験は対象外です");
}
