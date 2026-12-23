import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { attempt } from "./coverage-record.ts";
import { verificationTargets } from "./cycle.ts";
import { command } from "./environment.ts";
import { readHistory as history } from "./history.ts";
import { evaluate, impact, linked } from "./policy.ts";

import { editOnly, previousSuccess } from "./reuse.ts";
import { parseSelection, planned, type Selection, suite } from "./suite.ts";

function inspect(): Selection {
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
  for (const target of verificationTargets(title, commits)) {
    console.log("独立レビューの検証対象", JSON.stringify(target));
  }
  // Editing the title or body leaves the code as it was tested.
  if (event && process.env.GITHUB_EVENT_NAME === "pull_request") {
    const { action, changes } = JSON.parse(readFileSync(event, "utf8"));
    if (changes?.base) return "all";
    if (
      editOnly(action, Boolean(changes?.base), process.env.GITHUB_RUN_ATTEMPT) &&
      passed(repository, pr.number, base.sha, head.sha)
    )
      return "same";
  }
  return impact(
    files,
    commits.some((c) => c.parents.length !== 1 || c.removed.length > 0) ||
      command("git", "merge-base", base.sha, head.sha) !== base.sha,
  );
}
function passed(repository: string, pr: number, base: string, sha: string) {
  const tree = command("git", "rev-parse", "HEAD^{tree}");
  return previousSuccess(
    Number(process.env.GITHUB_RUN_NUMBER),
    sha,
    `validated ${pr} ${base} ${sha} ${tree}`,
    (path) => JSON.parse(command("gh", "api", `repos/${repository}/actions/${path}`)),
  );
}
function pnpm(...args: string[]) {
  execFileSync("pnpm", args, { stdio: "inherit" });
}
const ci = process.env.GITHUB_ACTIONS === "true";
if (ci && process.env.SUITE === "plan") {
  const selection = inspect();
  const suites = planned(selection);
  console.log(
    "検査計画",
    selection,
    suites,
    Array.isArray(selection)
      ? suites.includes("dev-verify")
        ? "API・Bot・共有機能から画面と保存先を検査"
        : "Web側のみのため画面までを検査"
      : "",
  );
  appendFileSync(
    process.env.GITHUB_OUTPUT ?? "",
    `selection=${JSON.stringify(selection)}\nsuites=${JSON.stringify(suites)}\n`,
  );
  process.exit(0);
}
const selection = ci ? parseSelection(process.env.SELECTION ?? "") : inspect();
if (ci && (!process.env.SUITE || !planned(selection).includes(process.env.SUITE)))
  throw Error("計画外の検査です");
const run = suite(ci ? process.env.SUITE : undefined);
if (selection === "same") {
  console.log("同じコミットの検査に成功しているため、記述だけを確かめました");
  process.exit(0);
}
// Only the review reads these records. A push to main has no changed lines to show.
const coverage =
  process.env.GITHUB_EVENT_NAME === "pull_request" ? resolve("coverage/raw") : undefined;
// No later step needs access to GitHub.
delete process.env.GH_TOKEN;
if (selection === "docs") {
  console.log("許可した資料のみ。共通検査と開発ツールを実行します");
  pnpm("lint");
  pnpm("arch");
  pnpm("exec", "turbo", "run", "build", "--filter=@casru/search");
  pnpm("test:tools");
  process.exit(0);
}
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
  if (!run.check)
    pnpm("exec", "turbo", "run", "build", "--filter=@casru/api", "--cache-dir=.turbo/ci-build");
  if (process.env.CI === "true") pnpm("exec", "playwright", "install", "--with-deps", "chromium");
  pnpm("bdd:gen");
  pnpm("exec", "playwright", "test", "--project=ui", ...run.shard);
}
if (run.integration || run.verify) {
  if (planned(selection).includes("dev-verify")) {
    if (run.integration) {
      if (!run.check)
        pnpm("exec", "turbo", "run", "build", "--filter=@casru/api", "--cache-dir=.turbo/ci-build");
      if (!run.ui) pnpm("bdd:gen");
      pnpm("exec", "playwright", "test", "--project=integration", ...run.shard);
    }
    if (run.verify) pnpm("dev:verify");
  } else console.log("保存先を使う試験は対象外です");
}
