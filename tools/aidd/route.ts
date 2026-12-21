import type { Candidate } from "./config.ts";

type Next =
  | { action: "delegate" | "decide"; candidate: Candidate }
  | { action: "native" }
  | { action: "finish"; reason: "findings" | "complete" }
  | { action: "stop"; reason: "auth" | "unknown" | "billing" | "invalid" };

// The caller owns the observations. Replaying them here never invokes a harness.
export function nextAction(candidates: readonly Candidate[], events: readonly string[]): Next {
  let index = 0;
  let awaitingDecision = false;
  for (const [position, event] of events.entries()) {
    if (!candidates[index]) break;
    if (awaitingDecision) {
      if (event !== "skip") break;
      awaitingDecision = false;
      index++;
    } else if (event === "transient") {
      index++;
    } else if (event === "unsupported") {
      awaitingDecision = true;
    } else if (position === events.length - 1) {
      if (event === "findings" || event === "complete") return { action: "finish", reason: event };
      if (event === "auth" || event === "unknown" || event === "billing" || event === "invalid")
        return { action: "stop", reason: event };
      break;
    } else break;
    if (position !== events.length - 1) continue;
    return select(candidates[index], awaitingDecision);
  }
  if (events.length) throw Error("委任の経過が不正です");
  return select(candidates[index], false);
}

function select(candidate: Candidate | undefined, decide: boolean): Next {
  if (!candidate) return { action: "native" };
  return { action: decide ? "decide" : "delegate", candidate };
}
