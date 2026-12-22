import type { Guild } from "@casru/api-client";
import { coverage } from "@casru/backfill";
import { CrossfadeText } from "../../components/CrossfadeText";
import { TargetCheck } from "../TargetCheck";
import type { ExportView } from "./contract";

type Props = {
  view: ExportView;
  guilds: Guild[];
  toggle: (guildId: string, nodeId: string | null) => void;
  start: () => void;
};

export function ExportPanel({ view, guilds, toggle, start }: Props) {
  return (
    <div className="scroll management-pane">
      <section>
        <div className="target-summary"><strong><CrossfadeText>書き出す対象</CrossfadeText></strong></div>
        {guilds.map((guild) => {
          const tree = coverage(guild, view.selection.filter((item) => item.guildId === guild.id));
          const check = (id: string | null, name: string) => {
            const inherited = id !== null && tree?.inherited.has(id) === true;
            return <TargetCheck label={`${name}を書き出す`} checked={inherited || !!tree?.selected.has(id)} disabled={inherited || view.pending} visible inherited={inherited} toggle={() => toggle(guild.id, id)} />;
          };
          return <div key={guild.id}><div>{guild.name}{check(null, `${guild.name}全体`)}</div>{guild.nodes.map((node) => <div key={node.id}>{node.name}{check(node.id, node.name)}</div>)}</div>;
        })}
        <ul aria-label="書き出す対象">{view.places.map((place) => <li key={`${place.guildId}/${place.channelId}`}>{place.label}</li>)}</ul>
        {view.problem && <p>{view.problem}</p>}
        {view.caution && <p>{view.caution}</p>}
        <button type="button" disabled={view.pending || !!view.problem} onClick={start}><CrossfadeText>{view.pending ? "書き出し中…" : "書き出す"}</CrossfadeText></button>
        <p role="status"><CrossfadeText>{view.result?.message ?? ""}</CrossfadeText></p>
      </section>
    </div>
  );
}
