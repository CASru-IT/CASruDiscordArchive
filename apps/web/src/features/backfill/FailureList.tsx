import { useRef, useState } from "react";
import { ApiError, api } from "../../client";
import { PageEdge } from "../../components/PageEdge";
import { fileStates } from "../MessageHistory";
import { useBackfill } from "./Backfill";
import { location } from "./Reports";

export function FailureList() {
  const { guilds, fail } = useBackfill();
  const viewport = useRef<HTMLDivElement>(null);
  const [rows, setRows] = useState<Awaited<ReturnType<typeof api.failures>>>([]);
  const [done, setDone] = useState(false);
  const last = rows.at(-1);
  const cursor = last ? `${last.messageId}:${last.id}` : undefined;
  return (
    <section aria-label="未取得の添付" className="failures">
      <strong>未取得の添付 · 新着と手動取得</strong>
      <div className="scroll" ref={viewport} tabIndex={-1}>
        {rows.map((row) => (
          <a
            className="enter"
            key={row.messageId + ":" + row.id}
            target="_blank"
            rel="noopener noreferrer"
            href={`https://discord.com/channels/${row.guildId}/${row.channelId}/${row.messageId}`}
          >
            <span className="truncate">{row.name}</span>
            <b>{fileStates[row.status]}</b>
            <small>{location(guilds, row)} · Discordで開く ↗</small>
          </a>
        ))}
        {!done && (
          <PageEdge
            key={cursor ?? "start"}
            viewport={viewport}
            active
            load={async () => {
              try {
                const more = await api.failures(cursor);
                setRows((old) => old.concat(more));
                setDone(more.length < 30);
                return true;
              } catch (e) {
                if (e instanceof ApiError && e.status === 401) fail(e);
                return false;
              }
            }}
          />
        )}
        {done && !rows.length && (
          <small className="enter">取得失敗・転送中断・空き容量不足はありません</small>
        )}
      </div>
    </section>
  );
}
