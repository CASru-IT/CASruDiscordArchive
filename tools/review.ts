// Run the trusted main version outside the PR checkout. Only local review decisions enter via stdin.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { type VerificationTarget, verificationTargets } from "./cycle.ts";
import { mainLine, readHistory } from "./history.ts";

let line: string[] = [];
let targets: VerificationTarget[] = [];

import { branchIssue, linked } from "./policy.ts";
import { inspectHistory, queueSquash, type Review, register } from "./registration.ts";

const repo = "CASru-IT/CASruDiscordArchive";
const input: Review = JSON.parse(readFileSync(0, "utf8"));
if (!Number.isSafeInteger(input.pr) || input.pr < 1) throw Error("PR番号が必要です");
const pr = String(input.pr);
const issue = branchIssue(input.branch);
if (!Number.isSafeInteger(issue)) throw Error("ブランチが不正です");

function gh(...args: string[]) {
  return execFileSync("gh", args, {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}
function api(path: string, ...args: string[]) {
  return gh("api", `repos/${repo}/${path}`, ...args);
}
function view(fields: string) {
  return JSON.parse(gh("pr", "view", pr, "--repo", repo, "--json", fields));
}
function history(number: number) {
  return (
    api(
      `issues/${number}/events`,
      "--paginate",
      "--jq",
      '.[]|select(.event=="labeled" and .label.name=="needs-human")|.id',
    ) !== ""
  );
}
type Check = {
  name?: string;
  conclusion?: string;
  status?: string;
  context?: string;
  state?: string;
};
function unresolvedThreads() {
  const query =
    'query($number:Int!, $endCursor:String){repository(owner:"CASru-IT",name:"CASruDiscordArchive"){pullRequest(number:$number){reviewThreads(first:100,after:$endCursor){nodes{isResolved} pageInfo{hasNextPage endCursor}}}}}';
  return (
    gh(
      "api",
      "graphql",
      "-F",
      `number=${pr}`,
      "-f",
      `query=${query}`,
      "--paginate",
      "--jq",
      '.data.repository.pullRequest.reviewThreads.nodes[] | select(.isResolved!=true) | "unresolved"',
    ) !== ""
  );
}
// Use a fresh object database, never a PR checkout or its executable files.
const candidates = inspectHistory(
  ({ base, head }) => {
    const cwd = mkdtempSync(join(tmpdir(), "casru-review-"));
    try {
      const git = (...args: string[]) =>
        execFileSync("git", args, {
          cwd,
          encoding: "utf8",
          env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
        });
      git("init", "--bare", "--quiet");
      git(
        "fetch",
        "--quiet",
        "--no-tags",
        `https://github.com/${repo}.git`,
        "refs/heads/main:refs/heads/main",
        `refs/pull/${pr}/head:refs/heads/candidate`,
      );
      if (
        git("rev-parse", "refs/heads/main").trim() !== base ||
        git("rev-parse", "refs/heads/candidate").trim() !== head
      )
        throw Error("取得中に版が変わりました");
      const rows = readHistory(base, head, cwd);
      targets = verificationTargets(view("title").title, rows);
      line = mainLine(base, cwd);
      return rows;
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  },
  () => line,
);

function inspect() {
  const info = view(
    "number,state,headRepositoryOwner,headRepository,baseRefName,baseRefOid,headRefName,headRefOid,body,mergeable,mergeStateStatus,labels,statusCheckRollup,reviewDecision",
  );
  if (
    info.state !== "OPEN" ||
    info.baseRefName !== "main" ||
    info.headRepositoryOwner?.login + "/" + info.headRepository?.name !== repo ||
    linked(info.body) !== issue ||
    info.mergeable !== "MERGEABLE" ||
    ["BEHIND", "DIRTY", "UNKNOWN"].includes(info.mergeStateStatus)
  )
    throw Error("同一リポジトリの最新のmainに向けたPRとIssueを確認してください");
  const revision = JSON.parse(
    api(`pulls/${pr}`, "--jq", "{head:.head.sha,base:.base.sha,count:.commits}"),
  );
  if (revision.head !== info.headRefOid || revision.base !== info.baseRefOid)
    throw Error("照合中に履歴が変わりました");
  const labels: string[] = info.labels.map((l: { name: string }) => l.name);
  const issueLabels = api(`issues/${issue}`, "--jq", ".labels[].name").split("\n");
  const checks: Check[] = info.statusCheckRollup;
  const required = checks.filter((c) => c.name === "pr-ci");
  return {
    pr: info.number,
    existing: candidates(revision),
    targets,
    sha: info.headRefOid,
    branch: info.headRefName,
    pending:
      [...labels, ...issueLabels].some((l) => l === "blocked" || l === "needs-human") ||
      ["CHANGES_REQUESTED", "REVIEW_REQUIRED"].includes(info.reviewDecision) ||
      unresolvedThreads(),
    requested: history(input.pr) || history(issue),
    checked:
      required.length > 0 &&
      required.every((c) => c.status === "COMPLETED" && c.conclusion === "SUCCESS"),
  };
}
function save(body: string) {
  const actor = gh("api", "user", "--jq", ".login");
  const path = `issues/${pr}/comments`;
  type Comment = { user: { login: string }; body: string; html_url: string };
  const comments: Comment[] = JSON.parse(api(path, "--paginate", "--slurp")).flat();
  const existing = comments.find((c) => c.user.login === actor && c.body === body);
  if (existing) return existing.html_url;
  const comment: Comment = JSON.parse(api(path, "--method", "POST", "--raw-field", `body=${body}`));
  if (comment.user.login !== actor || comment.body !== body)
    throw Error("承認記録を確認できません");
  return comment.html_url;
}
function publish(url: string) {
  if (!url.startsWith(`https://github.com/${repo}/pull/${pr}#issuecomment-`))
    throw Error("記録先が不正です");
  const result = api(
    `statuses/${input.sha}`,
    "-X",
    "POST",
    "-f",
    "state=success",
    "-f",
    "context=local-review",
    "-f",
    "description=Local review passed for PR #" + pr,
    "-f",
    "target_url=" + url,
    "--jq",
    ".state",
  );
  if (result !== "success") throw Error("承認結果を登録できません");
}
async function merge() {
  if (view("isDraft").isDraft) gh("pr", "ready", pr, "--repo", repo);
  const args = ["--repo", repo, "--auto", "--squash", "--match-head-commit", input.sha];
  await queueSquash(
    () => {
      const current = view(
        "number,state,headRepositoryOwner,headRepository,baseRefName,headRefName,headRefOid,autoMergeRequest,isDraft",
      );
      if (
        current.number !== input.pr ||
        current.headRefOid !== input.sha ||
        current.baseRefName !== "main" ||
        current.headRefName !== input.branch ||
        current.headRepositoryOwner?.login + "/" + current.headRepository?.name !== repo
      )
        throw Error("対象が更新されました");
      if (current.state === "MERGED" || current.autoMergeRequest?.mergeMethod === "SQUASH")
        return "done";
      if (current.state !== "OPEN" || current.isDraft || current.autoMergeRequest)
        throw Error("マージできない状態です");
      return "open";
    },
    () => gh("pr", "merge", pr, ...args),
    () => wait(2500),
  );
  const result = view("state,headRefOid,autoMergeRequest");
  if (
    result.headRefOid !== input.sha ||
    (result.state !== "MERGED" && result.autoMergeRequest?.mergeMethod !== "SQUASH")
  )
    throw Error("自動マージの設定を確認できません");
  console.log(result.state === "MERGED" ? "Squash済み" : "Squashの自動マージを設定しました");
}
await register(input, { inspect, save, publish, merge });
