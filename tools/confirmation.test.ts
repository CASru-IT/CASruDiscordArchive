import { expect, it } from "vitest";
import { confirmed, type Feedback } from "./confirmation.ts";

const target = { pr: 3, sha: "a".repeat(40) };
const ok: Feedback = { ...target, source: "human-chat", kind: "accepted" };
it("別PR・別の版・一部了承・コメントを採用しない", () => {
  for (const change of [
    { pr: 4 },
    { sha: "b".repeat(40) },
    { kind: "partial" as const },
    { source: "pr-comment" as const },
  ])
    expect(confirmed(target, [{ ...ok, ...change }])).toBe(false);
});
it("明示的な了承を採用し、後からの改善依頼で保留に戻す", () => {
  expect(confirmed(target, [ok])).toBe(true);
  expect(confirmed(target, [ok, { ...ok, kind: "changes" }])).toBe(false);
  expect(confirmed(target, [ok, { ...ok, source: "pr-comment", kind: "changes" }])).toBe(true);
});
