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
const result = {
  target: "PR #17",
  sha: "a".repeat(40),
  decision: "approve",
  reason: "要件の例と単体テストの結果が一致",
};
if (model === "stale") result.sha = "b".repeat(40);
if (model === "wrong") result.target = "PR #18";
if (model === "empty") result.reason = "   ";
if (model === "changes") result.decision = "changes";
if (model === "report") result.decision = "report";
const text = model === "invalid" ? "approved" : JSON.stringify(result);
const log = (row: unknown) => console.log(JSON.stringify(row));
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
