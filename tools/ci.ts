import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { attempt } from "./coverage-record.ts";
import { verificationTargets } from "./cycle.ts";
import { command } from "./environment.ts";
import { readHistory as history } from "./history.ts";
import { documents } from "./impact.ts";
import { mainSelection } from "./main-selection.ts";
import { evaluate, impact, linked } from "./policy.ts";
import { changesSince, fetchRecords } from "./record.ts";
import { editOnly, previousSuccess } from "./reuse.ts";
import { classify, requiredFiles, verifyFiles } from "./standalone.ts";
import { parseSelection, planned, recording, type Selection, suite, work } from "./suite.ts";

function inspect(): Selection {
  let direct: string[] = [];
  const selection = select((files) => {
    direct = files;
  });
  verifyFiles(requiredFiles(selection, direct));
  return selection;
}
function select(collect: (files: string[]) => void): Selection {
  const event = process.env.GITHUB_EVENT_PATH;
  const number = process.argv[2];
  if (!event && (!number || !/^\d+$/.test(number))) throw Error("pnpm ci:verify <PR番号>");
  const repository = process.env.GITHUB_REPOSITORY ?? "CASru-IT/CASruDiscordArchive";
  const pr = event
    ? JSON.parse(readFileSync(event, "utf8")).pull_request
    : JSON.parse(command("gh", "api", `repos/${repository}/pulls/${number}`));
  if (!pr) {
    if (process.env.GITHUB_EVENT_NAME !== "push") throw Error("PR情報を取得できません");
    return mainPush(repository, event!, collect);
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
  return changed(
    collect,
    files,
    commits.some((c) => c.parents.length !== 1 || c.removed.length > 0) ||
      command("git", "merge-base", base.sha, head.sha) !== base.sha,
    base.sha,
    head.sha,
    repository,
  );
}
function merged(
  repository: string,
  before: string,
  after: string,
  attempt: string,
  confirmed?: (id: number) => void,
) {
  return mainSelection(
    {
      branch: "refs/heads/main",
      base: before,
      sha: after,
      parents: command("git", "show", "-s", "--format=%P", after).split(" "),
      tree: command("git", "rev-parse", `${after}^{tree}`),
      attempt,
    },
    () => JSON.parse(command("gh", "api", `repos/${repository}/commits/${after}/pulls`)),
    (identity, head) =>
      previousSuccess(
        Number(process.env.GITHUB_RUN_NUMBER),
        head,
        identity,
        (path) => JSON.parse(command("gh", "api", `repos/${repository}/actions/${path}`)),
        confirmed,
      ),
  );
}
function mainPush(
  repository: string,
  event: string,
  collect: (files: string[]) => void,
): Selection {
  const { before, after, ref } = JSON.parse(readFileSync(event, "utf8"));
  if (ref !== "refs/heads/main" || after !== command("git", "rev-parse", "HEAD")) return "all";
  const selection = merged(repository, before, after, process.env.GITHUB_RUN_ATTEMPT ?? "");
  if (selection !== "diff") return selection;
  const files = command("git", "diff", "--name-only", "--no-renames", "-z", before, after)
    .split("\0")
    .filter(Boolean);
  const deleted = command(
    "git",
    "diff",
    "--name-only",
    "--no-renames",
    "--diff-filter=D",
    before,
    after,
  );
  return changed(collect, files, Boolean(deleted), before, after, repository);
}

// Skip only additions/edits that cannot change the measured product or its tests.
function recordBase(base: string) {
  let sha = base;
  for (let depth = 0; depth < 12; depth++) {
    const parent = command("git", "show", "-s", "--format=%P", sha);
    if (!/^[a-f0-9]{40}$/.test(parent)) break;
    const diff = command("git", "diff", "--no-renames", "--name-status", "-z", parent, sha)
      .split("\0")
      .filter(Boolean);
    const files: string[] = [];
    for (let i = 0; i < diff.length; i += 2) {
      const file = diff[i + 1];
      if (!file || !["A", "M"].includes(diff[i] ?? "")) return sha;
      if (!documents.test(file)) files.push(file);
    }
    if (files.length && classify(files).rest.length) break;
    sha = parent;
  }
  return sha;
}
function changed(
  collect: (files: string[]) => void,
  files: string[],
  unsafe: boolean,
  base: string,
  head: string,
  repository: string,
): Selection {
  const { direct, rest } = classify(files);
  collect(direct);
  if (unsafe || !files.length) return "all";
  const selection = rest.length
    ? impact(
        rest,
        false,
        (path) => command("git", "show", `${base}:${path}`),
        () => {
          const origin = recordBase(base);
          let source: number | undefined;
          merged(
            repository,
            command("git", "show", "-s", "--format=%P", origin),
            origin,
            "1",
            (id) => {
              source = id;
            },
          );
          const dir = resolve(".local/records");
          const records =
            (source && fetchRecords(command, repository, origin, dir, source)) ||
            fetchRecords(command, repository, origin, dir);
          return records && { records, change: changesSince(base) };
        },
      )
    : "docs";
  if (selection === "docs") {
    command("git", "diff", "--check", base, head);
    if (direct.length) return "direct";
  }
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
const capture = (selection: Selection) =>
  recording(selection, process.env.GITHUB_EVENT_NAME, process.env.GITHUB_REF_TYPE);
const ci = process.env.GITHUB_ACTIONS === "true";
if (ci && process.env.SUITE === "plan") {
  const selection = inspect();
  const suites = planned(selection);
  const skipped = planned("all").filter((name) => !suites.includes(name));
  console.log("検査計画", JSON.stringify(selection), "起動", suites, "省略", skipped);
  appendFileSync(
    process.env.GITHUB_OUTPUT ?? "",
    `selection=${JSON.stringify(selection)}\nsuites=${JSON.stringify(suites)}\nrecords=${capture(selection).records}\n`,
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
if (selection === "same" || selection === "docs" || selection === "direct") process.exit(0);
const pullRequest = process.env.GITHUB_EVENT_NAME === "pull_request";
const coverage = capture(selection).coverage ? resolve("coverage/raw") : undefined;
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
