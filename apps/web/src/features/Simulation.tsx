import type { Channel, Guild, Message } from "@casru/api-client";
import { FlaskConical, Send } from "lucide-react";
import { useState } from "react";
import { api } from "../client";
import { statusName } from "./Settings";

type Props = {
  guild: Guild;
  node: Channel;
  ready: boolean;
  update: (rows: Message[]) => void;
  fail: (error: unknown) => void;
};
export function Simulation({ guild, node, ready, update, fail }: Props) {
  const [pending, setPending] = useState(false);
  const [note, setNote] = useState("");
  async function simulate() {
    setPending(true);
    setNote("");
    try {
      const { saved } = await api.simulate(guild.id, node.id);
      update(await api.messages(guild.id, node.id));
      setNote(saved ? "新着を1件保存しました" : "保存対象外のため記録しませんでした");
    } catch (error) {
      fail(error);
    } finally {
      setPending(false);
    }
  }
  return (
    <footer className="simulate">
      <div className="result">
        <span className={node.decision}>
          <i />
          {statusName[node.decision]}
        </span>
        <output className="enter" key={note}>
          {note}
        </output>
      </div>
      <div className="demo-line">
        <FlaskConical size={16} />
        <span>模擬Gateway</span>
        <button type="button" className="primary" disabled={pending || !ready} onClick={simulate}>
          {pending ? "送信中…" : "模擬投稿を送る"} <Send size={13} />
        </button>
      </div>
    </footer>
  );
}
