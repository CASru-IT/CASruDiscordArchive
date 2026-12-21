export type Target = { pr: number; sha: string };
export type Feedback = Target & {
  kind: "accepted" | "changes" | "partial";
  source: "human-chat" | "pr-comment";
};

// A human's response is classified by the local reviewer. Never infer consent from GitHub text.
export function confirmed(target: Target, history: readonly Feedback[]) {
  const last = history.findLast(
    (entry) => entry.pr === target.pr && entry.sha === target.sha && entry.source === "human-chat",
  );
  return last?.kind === "accepted";
}
