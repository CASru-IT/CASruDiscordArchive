import { CrossfadeText } from "../../components/CrossfadeText";
import { SmoothHeight } from "../../components/SmoothHeight";
import type { ExportView } from "./contract";
import { useExport } from "./ExportContext";
import "./ExportPanel.css";

type Props = {
  view: ExportView;
  start: () => void;
  active?: boolean;
};

function ClearSelection({ pending }: { pending: boolean }) {
  const { exporter } = useExport();
  return (
    <button
      className="subtle"
      type="button"
      disabled={pending}
      onClick={() => exporter.clearSelection()}
    >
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
          <span className="export-origin">
            <CrossfadeText>{view.source === "search" ? "検索結果" : "選択した場所"}</CrossfadeText>
          </span>
        </div>
        <SmoothHeight key={active ? "open" : "hidden"}>
          <ul aria-label="書き出す対象">
            {view.places.map((place) => (
              <li key={`${place.guildId}/${place.channelId}`}>{place.label}</li>
            ))}
          </ul>
          {view.problem && <p className="enter">{view.problem}</p>}
          {view.problem && view.selection.length > 0 && <ClearSelection pending={view.pending} />}
          {view.caution && <p className="enter">{view.caution}</p>}
        </SmoothHeight>
        <button
          className="primary"
          type="button"
          disabled={view.pending || !!view.problem}
          onClick={start}
        >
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
