import type { Place, Reason, TargetState } from "./history.js";
export type Resume = { id: string } | "missing" | "conflict";
export type TargetProgress = Place & {
  state: TargetState;
  reason: Reason | null;
  scanned: number;
  added: number;
};
export type JobProgress = {
  id: string;
  requestedAt: string;
  limit: number | null;
  state: "queued" | "running" | "completed" | "partial" | "interrupted";
  targets: TargetProgress[];
};

export function progress(
  targets: TargetProgress[],
  lease: "free" | "active" | "expired",
): Pick<JobProgress, "state" | "targets"> {
  const states = new Set(targets.map((t) => t.state));
  const running = states.has("running");
  const unfinished = running || states.has("queued");
  const stopped =
    states.has("interrupted") ||
    (running && lease === "free") ||
    (unfinished && lease === "expired");
  if (stopped)
    return {
      state: "interrupted",
      targets: targets.map((t) =>
        t.state === "running" ? { ...t, state: "interrupted", reason: "interrupted" } : t,
      ),
    };
  if (unfinished) return { state: lease === "active" ? "running" : "queued", targets };
  return { state: states.has("skipped") ? "partial" : "completed", targets };
}
