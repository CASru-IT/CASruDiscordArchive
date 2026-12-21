import type { Channel, Guild } from "@casru/api-client";
import { Check } from "lucide-react";
import { useBackfill } from "./Backfill";
export function TargetCheck({ guild, node }: { guild: Guild; node?: Channel }) {
  const { summary, visible, toggle, busy } = useBackfill();
  const tree = summary.tree.get(guild.id);
  const id = node?.id ?? null;
  const inherited = id !== null && tree?.inherited.has(id) === true;
  const label = `${node?.name ?? `${guild.name}全体`}を取得`;
  return (
    <label
      className="target-check"
      title={inherited ? "上位の選択に含まれています" : label}
      inert={!visible}
      aria-hidden={!visible}
    >
      <input
        type="checkbox"
        aria-label={label}
        checked={inherited || !!tree?.selected.has(id)}
        disabled={inherited || !!busy}
        onChange={() => toggle(guild.id, id)}
      />
      <Check size={12} strokeWidth={3} />
    </label>
  );
}
