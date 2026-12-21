import type { Channel, Guild } from "@casru/api-client";
import { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ApiError, api } from "./client";
import { Login } from "./features/Login";
import { Channels, Servers } from "./features/Navigation";
import { Settings } from "./features/Settings";
import { firstChannel, selectLocation } from "./features/selection";
import { Timeline } from "./features/Timeline";
import "./styles.css";

function App() {
  const [guilds, setGuilds] = useState<Guild[] | null>();
  const [selected, setSelected] = useState(() => location.hash.slice(1));
  const [open, setOpen] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const fail = useCallback((e: unknown) => {
    if (e instanceof ApiError && e.status === 401) {
      setGuilds(null);
      return;
    }
    setError(e instanceof ApiError ? e.message : "サーバーと通信できません。");
  }, []);
  const refresh = useCallback(async () => {
    setError("");
    setGuilds(await api.guilds());
  }, []);
  useEffect(() => {
    void refresh().catch(fail);
  }, [refresh, fail]);
  async function apply(action: () => Promise<unknown>) {
    setBusy(true);
    try {
      await action();
      await refresh();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }
  if (guilds === undefined && !error)
    return (
      <main className="loading" aria-busy="true">
        読み込み中…
      </main>
    );
  if (guilds === null) return <Login refresh={refresh} />;
  const { guild, node } = selectLocation(guilds ?? [], selected);
  const logout = () =>
    api
      .logout()
      .then(() => setGuilds(null))
      .catch(fail);
  const servers = guild && (
    <Servers guilds={guilds ?? []} active={guild} select={(g) => select(g, firstChannel(g))} />
  );
  if (!guild || !node)
    return (
      <div className="empty-workspace">
        {servers}
        <main className="loading">
          {error ||
            (guild ? `${guild.name} にはチャンネルがありません` : "検出済みのサーバーがありません")}
          <button type="button" onClick={() => refresh().catch(fail)}>
            再読み込み
          </button>
          {guilds && (
            <button type="button" onClick={logout}>
              ログアウト
            </button>
          )}
        </main>
      </div>
    );
  function select(g: Guild, n: Channel | undefined) {
    const path = `${g.id}/${n?.id ?? ""}`;
    history.replaceState(null, "", `#${path}`);
    setSelected(path);
    if (n?.kind === "category") setOpen(true);
  }
  return (
    <div className="workspace enter" data-panel={open}>
      {servers}
      <Channels
        key={guild.id}
        guild={guild}
        selected={node}
        select={(n) => select(guild, n)}
        logout={logout}
      />
      <Timeline
        key={`${guild.id}/${node.id}`}
        guild={guild}
        node={node}
        open={open}
        toggle={() => setOpen(!open)}
        fail={fail}
      />
      <Settings
        guild={guild}
        node={node}
        open={open}
        busy={busy}
        close={() => setOpen(false)}
        enable={(enabled) => apply(() => api.enable(guild.id, enabled))}
        change={(rule) => apply(() => api.rule(guild.id, node.id, rule))}
      />
      {error && (
        <div className="toast" role="alert">
          {error}
          <button type="button" onClick={() => refresh().catch(fail)}>
            再読み込み
          </button>
        </div>
      )}
    </div>
  );
}
const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);
