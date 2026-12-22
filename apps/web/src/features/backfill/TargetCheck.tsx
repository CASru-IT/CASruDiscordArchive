import type { Channel, Guild } from "@casru/api-client";
import { TargetCheck as ControlledTargetCheck } from "../TargetCheck";
import { useBackfill } from "./Backfill";

export function TargetCheck({ guild, node }: { guild: Guild; node?: Channel }) {
  const { summary, visible, toggle, busy } = useBackfill();
  const tree = summary.tree.get(guild.id);
  const id = node?.id ?? null;
  const inherited = id !== null && tree?.inherited.has(id) === true;
  return (
    <ControlledTargetCheck
      label={`${node?.name ?? `${guild.name}全体`}を取得`}
      visible={visible}
      inherited={inherited}
      checked={inherited || !!tree?.selected.has(id)}
      disabled={inherited || !!busy}
      toggle={() => toggle(guild.id, id)}
    />
  );
}
