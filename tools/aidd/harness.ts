import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Candidate } from "./config.ts";
import { parseResult, type Request, type Result } from "./protocol.ts";

type Attempt =
  | { status: "complete" | "findings"; result: Result }
  | { status: "transient" | "unsupported" | "auth" | "billing" | "unknown" | "invalid" };

function command({ harness, model, effort }: Candidate, prompt: string) {
  const flags = ["--model", model, "--effort", effort];
  switch (harness) {
    case "codex":
      return {
        program: "codex",
        args: [
          "exec",
          "--model",
          model,
          "-c",
          `model_reasoning_effort=${JSON.stringify(effort)}`,
          "--ephemeral",
          "--ignore-user-config",
          "--skip-git-repo-check",
          "--sandbox",
          "read-only",
          ...[
            "apps",
            "plugins",
            "shell_tool",
            "unified_exec",
            "multi_agent",
            "multi_agent_v2",
          ].flatMap((name) => ["--disable", name]),
          "--json",
          "-",
        ],
        input: prompt,
      };
    case "claude":
      return {
        program: "claude",
        args: [
          "-p",
          ...flags,
          "--output-format",
          "json",
          "--no-session-persistence",
          "--safe-mode",
          "--tools",
          "",
          "--strict-mcp-config",
          "--permission-mode",
          "dontAsk",
          "--disable-slash-commands",
        ],
        input: prompt,
      };
    case "antigravity": {
      const deny = ["command", "read_file", "write_file", "read_url", "execute_url", "mcp"].map(
        (name) => `${name}(*)`,
      );
      return {
        program: "agy",
        args: [
          ...flags,
          "--no-server",
          "--sandbox",
          "--mode",
          "plan",
          "--disable-slash-commands",
          "--settings",
          JSON.stringify({ permissions: { deny } }),
          "--input-format",
          "stream-json",
          "--output-format",
          "stream-json",
        ],
        input: `${JSON.stringify({ event: "user", message: { content: prompt } })}\n`,
      };
    }
  }
}

function childEnvironment() {
  const env: NodeJS.ProcessEnv = { CASRU_DELEGATED: "1" };
  for (const key of ["PATH", "HOME", "LANG", "LC_ALL", "TMPDIR", "USER", "LOGNAME"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

// Never infer a retry or approval from a reviewer's free-form reply.
function failure(diagnostic: string): Attempt {
  if (/insufficient[_ ]quota|billing|payment required|credit balance|usage limit/i.test(diagnostic))
    return { status: "billing" };
  if (
    /\b(401|403|unauthorized|forbidden|auth(?:entication)?|permission denied|login|sign in|api key)\b/i.test(
      diagnostic,
    )
  )
    return { status: "auth" };
  if (
    /(?:unsupported|unknown|invalid|unrecognized) (?:model|effort)|(?:model|effort)[^\n]*not supported/i.test(
      diagnostic,
    )
  )
    return { status: "unsupported" };
  if (
    /\b(?:HTTP(?:\/\d(?:\.\d)?)?\s+(?:429|502|503|504)|ECONNRESET|ETIMEDOUT|EAI_AGAIN|rate_limit_exceeded)\b/i.test(
      diagnostic,
    )
  )
    return { status: "transient" };
  return { status: "unknown" };
}

// For a failed process, a final error event takes precedence over stale retry logs.
function failedAttempt(harness: Candidate["harness"], stdout: string, stderr: string): Attempt {
  const log = failure(stderr);
  const data = stdout.trim();
  if (!data || log.status === "auth" || log.status === "billing") return log;
  const end = JSON.parse(harness === "claude" ? data : data.slice(data.lastIndexOf("\n") + 1));
  let message: unknown;
  switch (harness) {
    case "codex":
      if (end.type === "turn.failed") message = end.error?.message;
      if (end.type === "error") message = end.message;
      break;
    case "claude":
      if (end.type === "result" && end.is_error === true) message = end.result;
      break;
    case "antigravity":
      if (end.event === "result" && end.result?.status === "ERROR") message = end.result.error;
      break;
  }
  if (typeof message !== "string") return { status: "invalid" };
  const final = failure(message);
  return final.status === "transient" && log.status === "unsupported" ? log : final;
}

function response(candidate: Candidate, stdout: string): string | undefined {
  if (candidate.harness === "claude") {
    const out = JSON.parse(stdout);
    if (out.model && out.model !== candidate.model) return;
    if (out.type === "result" && out.subtype === "success" && out.is_error === false)
      return out.result;
    return;
  }
  const events = stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  if (
    events.some(
      (e) =>
        e.type === "error" ||
        e.type === "turn.failed" ||
        e.event === "error" ||
        (e.init?.model && e.init.model !== candidate.model) ||
        (e.model && e.model !== candidate.model),
    )
  )
    return;
  const end = events.at(-1);
  if (candidate.harness === "antigravity") {
    if (end?.event === "result" && end.result?.status === "SUCCESS") return end.result.response;
    return;
  }
  if (end?.type !== "turn.completed") return;
  return events.findLast((e) => e.type === "item.completed" && e.item?.type === "agent_message")
    ?.item.text;
}

export function invoke(
  candidate: Candidate,
  request: Request,
  prompt: string,
  timeoutSeconds: number,
): Attempt {
  const cli = command(candidate, prompt);
  const cwd = mkdtempSync(join(tmpdir(), "casru-delegate-"));
  try {
    const run = spawnSync(cli.program, cli.args, {
      cwd,
      env: childEnvironment(),
      input: cli.input,
      encoding: "utf8",
      shell: false,
      timeout: timeoutSeconds * 1000,
      killSignal: "SIGKILL",
      maxBuffer: 4 * 1024 * 1024,
    });
    if (run.error) {
      const code = (run.error as NodeJS.ErrnoException).code;
      if (code === "ETIMEDOUT") return { status: "transient" };
      return { status: code === "ENOENT" ? "unsupported" : "unknown" };
    }
    if (run.signal) return { status: "unknown" };
    if (run.status !== 0) return failedAttempt(candidate.harness, run.stdout, run.stderr);
    const text = response(candidate, run.stdout);
    const result = typeof text === "string" && parseResult(text, request);
    if (!result) return { status: "invalid" };
    return {
      status:
        result.decision === "approve" || result.decision === "report" ? "complete" : "findings",
      result,
    };
  } catch {
    return { status: "invalid" };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
