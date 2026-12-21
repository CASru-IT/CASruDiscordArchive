import type { Candidate } from "./config.ts";

type Next =
  | { action: "delegate" | "decide"; candidate: Candidate }
  | { action: "native" }
  | { action: "finish"; reason: "findings" | "complete" }
  | { action: "stop"; reason: "auth" | "unknown" | "billing" | "invalid" };

// The caller owns the observations. Replaying them here never invokes a harness.
export function nextAction(candidates: readonly Candidate[], events: readonly string[]): Next {
  const pending = events.values();
  const invalid = () => {
    throw Error("委任の経過が不正です");
  };
  for (const candidate of candidates) {
    const event = pending.next().value;
    if (event === undefined) return { action: "delegate", candidate };
    if (event === "transient") continue;
    if (event === "unsupported") {
      const decision = pending.next().value;
      if (decision === undefined) return { action: "decide", candidate };
      if (decision === "skip") continue;
      return invalid();
    }
    if (!pending.next().done) return invalid();
    if (event === "findings" || event === "complete") return { action: "finish", reason: event };
    if (event === "auth" || event === "unknown" || event === "billing" || event === "invalid")
      return { action: "stop", reason: event };
    return invalid();
  }
  if (!pending.next().done) return invalid();
  return { action: "native" };
}
