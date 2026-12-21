import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { command } from "./environment.ts";
import { evaluate, impact, linked } from "./policy.ts";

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
  const subjects = command("git", "log", "--format=%s", `${base.sha}..${head.sha}`).split("\n");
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
    { title, body, subjects, files, branch: head.ref },
    issue,
    command("git", "ls-files", "-z").split("\0"),
  );
  for (const warning of report.warnings) console.warn(`::warning::${warning}`);
  if (report.errors.length) throw Error(report.errors.join("\n"));
  return impact(files);
}
function pnpm(...args: string[]) {
  execFileSync("pnpm", args, { stdio: "inherit" });
}
const selection = inspect();
// No later step needs access to GitHub.
delete process.env.GH_TOKEN;
if (selection === "all" || selection.some((root) => !existsSync(`${root}/package.json`))) {
  console.log("全体検査");
  pnpm("check");
} else {
  const filters = selection.map((dir) => `--filter=...{./${dir}}`);
  console.log("影響範囲の検査", selection);
  pnpm("arch");
  pnpm("test:tools");
  pnpm("exec", "biome", "check", ...selection);
  pnpm("exec", "turbo", "run", "typecheck", "build", "test", ...filters);
  if (selection.some((dir) => dir !== "apps/web")) pnpm("test:bdd");
  if (selection.some((dir) => dir === "apps/api" || dir.startsWith("packages/")))
    pnpm("api:verify");
}
if (process.env.CI === "true") pnpm("exec", "playwright", "install", "--with-deps", "chromium");
pnpm("bdd:gen");
pnpm("exec", "playwright", "test", "--project=ui");
if (
  selection === "all" ||
  selection.some((dir) => dir.startsWith("packages/") || dir === "apps/api" || dir === "apps/bot")
)
  pnpm("dev:verify");
