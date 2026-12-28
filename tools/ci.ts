import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { attempt } from "./coverage-record.ts";
import { verificationTargets } from "./cycle.ts";
import { command } from "./environment.ts";
import { readHistory as history } from "./history.ts";
import { evaluate, impact, linked } from "./policy.ts";
import { hunks, type Records } from "./reach.ts";
import { editOnly, previousSuccess } from "./reuse.ts";
import { measured, parseSelection, planned, type Selection, suite, work } from "./suite.ts";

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
  const show = (path: string) => command("git", "show", `${base.sha}:${path}`);
  const records = files.some((file) => /^(apps\/(api|bot)|packages\/[^/]+)\/src\//.test(file))
    ? fetchRecords(repository, base.sha)
    : undefined;
  return impact(
    files,
    commits.some((c) => c.parents.length !== 1 || c.removed.length > 0) ||
      command("git", "merge-base", base.sha, head.sha) !== base.sha,
    show,
    records && {
      records,
      change: (path) => ({
        before: command("git", "ls-tree", "--name-only", base.sha, "--", path)
          ? execFileSync("git", ["show", `${base.sha}:${path}`], { encoding: "utf8" })
          : undefined,
        after: existsSync(path) ? readFileSync(path, "utf8") : undefined,
        hunks: hunks(command("git", "diff", "--no-renames", "-U0", base.sha, "--", path)),
      }),
    },
  );
}
// The records of the version being compared with. Without them every scenario runs.
function fetchRecords(repository: string, sha: string): Records | undefined {
  const dir = resolve(".local/records");
  try {
    const runs = JSON.parse(
      command(
        "gh",
        "api",
        `repos/${repository}/actions/workflows/pr.yml/runs?event=push&branch=main&status=success&head_sha=${sha}`,
      ),
    ).workflow_runs;
    const run = runs[0];
    if (!run) throw Error("比較元の成功した main の実行がありません");
    command(
      "gh",
      "run",
      "download",
      String(run.id),
      "-R",
      repository,
      "-n",
      "scenario-records",
      "-D",
      dir,
    );
    return JSON.parse(readFileSync(`${dir}/records.json`, "utf8")) as Records;
  } catch (error) {
    console.log("実行記録を取得できません", error instanceof Error ? error.message : error);
    return undefined;
  }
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
  const skipped = planned("all").filter((name) => !suites.includes(name));
  console.log("検査計画", JSON.stringify(selection), "起動", suites, "省略", skipped);
  appendFileSync(
    process.env.GITHUB_OUTPUT ?? "",
    `selection=${JSON.stringify(selection)}\nsuites=${JSON.stringify(suites)}\n`,
  );
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `## 検査計画\n起動 ${suites.join(", ")}\n\n省略 ${skipped.join(", ") || "なし"}\n\n\`\`\`json\n${JSON.stringify(selection, null, 2)}\n\`\`\`\n`,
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
// Main records what each feature ran, for later pull requests to choose from. The review reads
// the lines no scenario reached, which only a pull request has.
const pullRequest = process.env.GITHUB_EVENT_NAME === "pull_request";
const coverage =
  (pullRequest || process.env.GITHUB_EVENT_NAME === "push") && measured(selection)
    ? resolve("coverage/raw")
    : undefined;
const plan = typeof selection === "string" ? undefined : selection;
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
  const roots = plan?.check;
  if (!roots || roots.some((root) => !existsSync(`${root}/package.json`))) {
    console.log("通常検査の全体");
    pnpm("check");
  } else {
    const filters = roots.map((dir) => `--filter=...{./${dir}}`);
    console.log("影響範囲の検査", roots);
    pnpm("arch");
    // rebuild.test imports the search adapter and its workspace dependencies from dist.
    pnpm("exec", "turbo", "run", "build", "--filter=@casru/search");
    pnpm("test:tools");
    pnpm("exec", "biome", "check", ...roots);
    pnpm("exec", "turbo", "run", "typecheck", "build", "test", ...filters);
    if (plan.bdd) {
      // The scenarios load the API, which a change to the screens or the Bot does not build.
      pnpm("exec", "turbo", "run", "build", "--filter=@casru/api");
      pnpm("test:bdd");
    }
    if (roots.some((dir) => dir === "apps/api" || dir.startsWith("packages/"))) pnpm("api:verify");
  }
}
if (run.check && coverage && pullRequest) {
  // Repeat after the checks passed: measuring must never change their result.
  const finished = attempt(coverage, () => {
    pnpm("build:maps");
    process.env.GHERKIN_COVERAGE = coverage;
    pnpm("test:bdd");
  });
  if (!finished) console.warn("::warning::シナリオの通過を計測できませんでした");
}
if (coverage && (run.ui || run.integration)) process.env.GHERKIN_COVERAGE = coverage;
const { ui, integration, verify } = work(selection, ci ? process.env.SUITE : undefined);
if (ui) {
  if (!run.check)
    pnpm("exec", "turbo", "run", "build", "--filter=@casru/api", "--cache-dir=.turbo/ci-build");
  if (process.env.CI === "true") pnpm("exec", "playwright", "install", "--with-deps", "chromium");
  pnpm("bdd:gen");
  pnpm("exec", "playwright", "test", "--project=ui", ...ui);
}
if (integration) {
  if (!run.check)
    pnpm("exec", "turbo", "run", "build", "--filter=@casru/api", "--cache-dir=.turbo/ci-build");
  if (!ui) pnpm("bdd:gen");
  pnpm("exec", "playwright", "test", "--project=integration", ...integration);
}
if (verify) pnpm("dev:verify");
