import { createInterface } from "node:readline";
import { planFor } from "./config.ts";
import { invoke } from "./harness.ts";
import { parseRequest, prompt } from "./protocol.ts";
import { nextAction } from "./route.ts";

function emit(value: unknown) {
  console.log(JSON.stringify(value));
}

export async function run(task: string | undefined) {
  const { candidates, verifiedHarnesses, timeoutSeconds, task: name } = planFor(task);
  if (process.env.CASRU_DELEGATED) {
    emit({ action: "stop", reason: "nested" });
    return 1;
  }
  const input = createInterface({ input: process.stdin, terminal: false });
  try {
    const lines = input[Symbol.asyncIterator]();
    const request = parseRequest((await lines.next()).value);
    if (!request) {
      emit({ action: "stop", reason: "invalid" });
      return 1;
    }
    const message = prompt(name, request);
    const events: string[] = [];
    let step = nextAction(candidates, events);
    while (step.action === "delegate") {
      const candidate = step.candidate;
      if (!verifiedHarnesses.includes(candidate.harness)) {
        emit({ action: "stop", reason: "billing", candidate });
        return 1;
      }
      const attempt = invoke(candidate, request, message, timeoutSeconds);
      events.push(attempt.status);
      step = nextAction(candidates, events);
      if ("result" in attempt) {
        emit({ ...step, candidate, result: attempt.result });
        return attempt.status === "complete" ? 0 : 2;
      }
      if (step.action === "decide") {
        emit(step);
        if ((await lines.next()).value !== "skip") return 1;
        events.push("skip");
        step = nextAction(candidates, events);
      }
    }
    emit(step);
    return 1;
  } finally {
    input.close();
  }
}
