import { CrossfadeText } from "../../components/CrossfadeText";
import type { ExportView } from "./contract";
import { useExport } from "./ExportContext";

type Props = {
  view: ExportView;
  start: () => void;
  active?: boolean;
};

function ClearSelection({ pending }: { pending: boolean }) {
  const { exporter } = useExport();
  return (
    <button type="button" disabled={pending} onClick={() => exporter.clearSelection()}>
      選択を解除
    </button>
  );
}

export function ExportPanel({ view, start, active = true }: Props) {
  return (
    <div className="scroll management-pane export" inert={!active} aria-hidden={!active}>
      <section>
        <div className="target-summary">
          <strong>
            <CrossfadeText>書き出す対象</CrossfadeText>
          </strong>
        </div>
        <ul aria-label="書き出す対象">
          {view.places.map((place) => (
            <li key={`${place.guildId}/${place.channelId}`}>{place.label}</li>
          ))}
        </ul>
        {view.problem && <p>{view.problem}</p>}
        {view.problem && view.selection.length > 0 && <ClearSelection pending={view.pending} />}
        {view.caution && <p>{view.caution}</p>}
        <button type="button" disabled={view.pending || !!view.problem} onClick={start}>
          <CrossfadeText>{view.pending ? "書き出し中…" : "ZIPを保存"}</CrossfadeText>
        </button>
        <section aria-label="書き出しの結果">
          <p role="status">
            <CrossfadeText>{view.result?.message ?? ""}</CrossfadeText>
          </p>
        </section>
      </section>
    </div>
  );
}
