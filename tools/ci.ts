import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { attempt } from "./coverage-record.ts";
import { verificationTargets } from "./cycle.ts";
import { command } from "./environment.ts";
import { readHistory as history } from "./history.ts";
import { evaluate, impact, linked } from "./policy.ts";
import { changesSince, fetchRecords } from "./record.ts";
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
  const selection = impact(
    files,
    commits.some((c) => c.parents.length !== 1 || c.removed.length > 0) ||
      command("git", "merge-base", base.sha, head.sha) !== base.sha,
    show,
    () => {
      const records = fetchRecords(command, repository, base.sha, resolve(".local/records"));
      return records && { records, change: changesSince(base.sha) };
    },
  );
  if (selection === "docs") command("git", "diff", "--check", base.sha, head.sha);
  return selection;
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
if (selection === "same" || selection === "docs") process.exit(0);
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
if (run.check) {
  const roots = plan?.check;
  const full = !roots || roots.some((root) => !existsSync(`${root}/package.json`));
  if (full) {
    console.log("通常検査の全体");
    pnpm("check:base");
  } else if (!roots.length) {
    if (plan.tools === "all" || !plan.tools.length) throw Error("ツール試験がありません");
    pnpm("exec", "biome", "check", ...plan.tools);
    // The tool tests import search and its dependencies. Integration scripts need API/Bot too.
    pnpm("exec", "turbo", "run", "build", "--filter=@casru/search");
    pnpm("exec", "tsc", "-p", "tools/tsconfig.tests.json");
    pnpm("test:tools", ...plan.tools);
  } else {
    const filters = roots.map((dir) => `--filter={./${dir}}`);
    console.log("影響範囲の検査", roots);
    pnpm("arch");
    pnpm("exec", "biome", "check", ...roots);
    pnpm("exec", "turbo", "run", "typecheck", "build", "test", ...filters);
    if (plan.tools !== "all" && plan.tools.length) pnpm("test:tools", ...plan.tools);
    if (roots.includes("apps/api"))
      execFileSync(process.execPath, ["tools/contract.ts"], { stdio: "inherit" });
    else if (roots.includes("packages/api-client")) pnpm("api:verify");
    else if (plan.bdd) pnpm("exec", "turbo", "run", "build", "--filter=@casru/api");
  }
  if (full || plan.bdd) {
    if (coverage && pullRequest) {
      if (attempt(coverage, () => pnpm("build:maps"))) process.env.GHERKIN_COVERAGE = coverage;
      else console.warn("::warning::シナリオの通過を計測できませんでした");
    }
    pnpm("test:bdd");
  }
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
