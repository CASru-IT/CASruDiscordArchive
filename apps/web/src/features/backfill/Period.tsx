import type { Guild, Job } from "@casru/api-client";
import { CrossfadeText } from "../../components/CrossfadeText";

export type Target = Job["targets"][number];
export function activeTargets(jobs: Job[], guild: Guild) {
  const result = new Map<string, Target>();
  const nodes = new Map(guild.nodes.map((n) => [n.id, n]));
  for (const job of jobs) {
    if (job.state !== "running") continue;
    for (const t of job.targets) {
      if (t.guildId !== guild.id || t.state !== "running" || result.has(t.channelId)) continue;
      result.set(t.channelId, t);
      const node = nodes.get(t.channelId);
      const parent = node?.parentId ? nodes.get(node.parentId) : undefined;
      const category = parent?.kind === "channel" ? parent.parentId : parent?.id;
      if (category && !result.has(category)) result.set(category, t);
    }
  }
  return result;
}

export function Period({ target }: { target: Target | undefined }) {
  const percent = target?.periodPercent ?? 0;
  return (
    <span
      className="period"
      data-state={target?.state}
      aria-hidden={!target}
      title={target ? "依頼時点からチャンネル作成日までに遡った期間の割合" : undefined}
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 20 20"
        aria-hidden="true"
        fill="none"
        strokeWidth="2.3"
      >
        <circle cx="10" cy="10" r="8" stroke="currentColor" opacity=".22" />
        <circle
          cx="10"
          cy="10"
          r="8"
          stroke="currentColor"
          pathLength="100"
          strokeDasharray="100"
          strokeDashoffset={100 - percent}
          transform="rotate(-90 10 10)"
        />
      </svg>
      {target && <CrossfadeText>{`${percent}%`}</CrossfadeText>}
    </span>
  );
}
