import type { Place, Reason, TargetState } from "./history.js";

function snowflakeTime(id: string) {
  return 1420070400000 + Number(BigInt(id) >> 22n);
}

export function periodPercent(
  requestedAt: Date,
  channelId: string,
  before: string | null,
  reason: Reason | null,
) {
  if (reason === "end") return 100;
  if (!before) return 0;
  const start = requestedAt.getTime();
  const span = start - snowflakeTime(channelId);
  if (span <= 0) return 0;
  return Math.min(99, Math.max(0, Math.floor((100 * (start - snowflakeTime(before))) / span)));
}
export type Resume = { id: string } | "missing" | "conflict";
export type TargetProgress = Place & {
  state: TargetState;
  reason: Reason | null;
  scanned: number;
  periodPercent: number;
  added: number;
  // Lists of reacting people still to be read.
  reactions?: number;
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
