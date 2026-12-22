#!/usr/bin/env node
import { appendFileSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

const name = basename(process.argv[1] ?? "");
const args = process.argv.slice(2);
const model = args[args.indexOf("--model") + 1] ?? "";
const input = readFileSync(0, "utf8");
appendFileSync(
  join(import.meta.dirname, "..", "received.jsonl"),
  `${JSON.stringify({
    name,
    args,
    input,
    cwd: process.cwd(),
    nested: process.env.CASRU_DELEGATED,
    secret: Object.values(process.env).includes("private-probe"),
  })}\n`,
);
const log = (row: unknown) => console.log(JSON.stringify(row));
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
// Leave the caller time to read the output, so a mark proves it was sent well before the timeout.
async function settle() {
  await wait(300);
  appendFileSync(join(import.meta.dirname, "..", "settled"), `${name}\n`);
}
if (model.startsWith("timeout-")) {
  if (model === "timeout-auth")
    log({ type: "result", is_error: true, result: "HTTP 401 Unauthorized" });
  if (model === "timeout-billing") console.error("billing limit exceeded");
  if (model === "timeout-incomplete") log({ type: "system", subtype: "init" });
  if (model !== "timeout-changes") {
    await settle();
    await wait(10000);
  }
}
if (model.startsWith("nested-")) {
  if (name === "agy") {
    log({
      event: "step_update",
      step_update: {
        step_type: "tool",
        tool_name: "invoke_subagent",
        subagent_info: { subagents: [{ type_name: "self" }] },
      },
    });
  } else if (name === "codex") {
    log({ type: "item.started", item: { type: "command_execution", command: "echo test" } });
  } else if (args.includes("stream-json")) {
    log({ type: "assistant", message: { content: [{ type: "tool_use", name: "Agent" }] } });
  }
}
const failures = new Map([
  ["transient", "HTTP 503 Service Unavailable"],
  ["auth", "HTTP 401 Unauthorized"],
  ["unknown", "unrecognized error"],
  ["unsupported", "unsupported effort"],
  ["quota", "HTTP 429 insufficient_quota"],
  ["mixed", "HTTP 503 authentication failed"],
]);
if (model === "quoted") {
  console.log("HTTP 503");
  process.exit(0);
}
if (failures.has(model)) {
  console.error(failures.get(model));
  process.exit(1);
}
if (model.startsWith("diagnostic-") || model === "nested-error") {
  const diagnostic = {
    "diagnostic-ambiguous": "HTTP 429 Too Many Requests",
    "diagnostic-spending": "HTTP 429: Your monthly spending limit has been exceeded",
    "diagnostic-month": "HTTP 429: Monthly rate limit exceeded, retry next month",
    "diagnostic-conflict": "HTTP 429 monthly rate limit exceeded. Retry-After: 30",
    "diagnostic-long": "HTTP 429 rate_limit_exceeded. Retry-After: 86400",
    "diagnostic-unknown-window": "HTTP 429 rate_limit_exceeded",
    "diagnostic-edge": "HTTP 429 rate_limit_exceeded. Retry-After: 60",
    "diagnostic-past-edge": "HTTP 429 rate_limit_exceeded. Retry-After: 61",
    "diagnostic-rate": "HTTP 429 rate_limit_exceeded. Retry after 30 seconds.",
    "nested-error": "HTTP 503 Service Unavailable",
    "diagnostic-temporary": "HTTP 503 Service Unavailable",
    "diagnostic-unknown": "The request was rejected",
    "diagnostic-auth": "HTTP 401 Unauthorized",
    "diagnostic-quota": "HTTP 429 insufficient_quota",
  }[model];
  if (model !== "diagnostic-temporary") console.error("HTTP 503");
  if (name === "codex")
    console.log(JSON.stringify({ type: "turn.failed", error: { message: diagnostic } }));
  if (name === "claude")
    console.log(
      JSON.stringify({ type: "result", subtype: "success", is_error: true, result: diagnostic }),
    );
  if (name === "agy")
    console.log(
      JSON.stringify({ event: "result", result: { status: "ERROR", error: diagnostic } }),
    );
  process.exit(1);
}
const result = {
  target: "PR #17",
  sha: "a".repeat(40),
  decision: "approve",
  reason: "要件の例と単体テストの結果が一致",
};
if (model === "stale") result.sha = "b".repeat(40);
if (model === "wrong") result.target = "PR #18";
if (model === "empty") result.reason = "   ";
if (model === "changes" || model === "timeout-changes") result.decision = "changes";
if (model === "review-text") {
  result.decision = "changes";
  result.reason = "HTTP 503 の事例をテストで確認できない";
}
if (model === "report") result.decision = "report";
const text = model === "invalid" ? "approved" : JSON.stringify(result);
if (name === "codex") {
  log({ type: "item.completed", item: { type: "agent_message", text } });
  if (model !== "incomplete") log({ type: "turn.completed" });
}
if (name === "claude")
  log({ type: "result", subtype: "success", is_error: model === "incomplete", result: text });
if (name === "agy") {
  log({ event: "init", init: { model: model === "substituted" ? "unknown" : model } });
  log({
    event: "result",
    result: { status: model === "incomplete" ? "ERROR" : "SUCCESS", response: text },
  });
}
if (model === "timeout-changes" || model === "settled") await settle();
if (model === "timeout-changes") await wait(10000);
