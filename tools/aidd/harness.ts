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
          "stream-json",
          "--verbose",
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
  if (
    /quota|billing|payment required|credit (?:balance|limit)|(?:usage|spend(?:ing)?|cost|monthly|budget)[_ -]limit|exceeded (?:your )?budget/i.test(
      diagnostic,
    )
  )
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
  if (/\b(?:429|rate[_ -]limit(?:ed|[_ -]exceeded)?)\b/i.test(diagnostic)) {
    // A rate limit can be a long-lived account cap. Accept only an explicit short window.
    if (/\b(?:hour|day|week|month|year|annual|daily)(?:s|ly)?\b/i.test(diagnostic))
      return { status: "unknown" };
    const retry = /\b(?:retry-after:\s*(\d+)|retry after\s+(\d+)\s*(?:s|seconds?))\.?\s*$/i.exec(
      diagnostic,
    );
    const seconds = Number(retry?.[1] ?? retry?.[2]);
    return { status: seconds >= 1 && seconds <= 60 ? "transient" : "unknown" };
  }
  if (
    /\b(?:HTTP(?:\/\d(?:\.\d)?)?\s+(?:502|503|504)|ECONNRESET|ETIMEDOUT|EAI_AGAIN)\b/i.test(
      diagnostic,
    )
  )
    return { status: "transient" };
  return { status: "unknown" };
}

// Inspect the entire trace, including failed attempts, before acting on the final event.
function inspect(candidate: Candidate, stdout: string) {
  const events = stdout
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  for (const e of events) {
    const step = e.step_update;
    if (
      (e.init?.model && e.init.model !== candidate.model) ||
      (e.model && e.model !== candidate.model) ||
      (e.item && !["agent_message", "reasoning"].includes(e.item.type)) ||
      step?.step_type === "tool" ||
      step?.tool_name ||
      step?.tool_info ||
      step?.subagent_info ||
      e.parent_tool_use_id ||
      e.type === "tool_progress" ||
      e.type === "tool_use_summary" ||
      (Array.isArray(e.message?.content) &&
        e.message.content.some((block: { type?: string }) => block.type?.includes("tool_")))
    )
      return;
  }
  const end = events.at(-1);
  const failed = events.some(
    (e) => e.type === "error" || e.type === "turn.failed" || e.event === "error",
  );
  switch (candidate.harness) {
    case "codex":
      return {
        diagnostic:
          end?.type === "turn.failed"
            ? end.error?.message
            : end?.type === "error"
              ? end.message
              : undefined,
        reply:
          !failed && end?.type === "turn.completed"
            ? events.findLast(
                (e) => e.type === "item.completed" && e.item?.type === "agent_message",
              )?.item.text
            : undefined,
      };
    case "claude": {
      const result = end?.type === "result" ? end : undefined;
      return {
        diagnostic: result?.is_error === true ? result.result : undefined,
        reply:
          !failed && result?.subtype === "success" && result.is_error === false
            ? result.result
            : undefined,
      };
    }
    case "antigravity": {
      const result = end?.event === "result" ? end.result : undefined;
      return {
        diagnostic: result?.status === "ERROR" ? result.error : undefined,
        reply: !failed && result?.status === "SUCCESS" ? result.response : undefined,
      };
    }
  }
}

// For a failed process, a final error event takes precedence over stale retry logs.
function failedAttempt(diagnostic: unknown, stdout: string, stderr: string): Attempt {
  const log = failure(stderr);
  if (!stdout.trim() || log.status === "auth" || log.status === "billing") return log;
  if (typeof diagnostic !== "string") return { status: "invalid" };
  const final = failure(diagnostic);
  return final.status === "transient" && log.status === "unsupported" ? log : final;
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
    const trace = inspect(candidate, run.stdout ?? "");
    if (!trace) return { status: "invalid" };
    if (run.error) {
      const code = (run.error as NodeJS.ErrnoException).code;
      if (code === "ETIMEDOUT" && !run.stdout?.trim() && !run.stderr?.trim()) {
        return { status: "transient" };
      }
      return { status: code === "ENOENT" ? "unsupported" : "unknown" };
    }
    if (run.signal) return { status: "unknown" };
    if (run.status !== 0) return failedAttempt(trace.diagnostic, run.stdout, run.stderr);
    const text = trace.reply;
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
