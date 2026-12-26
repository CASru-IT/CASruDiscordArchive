import type { Channel, Guild } from "@casru/api-client";
import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ApiError, api } from "./client";
import { ToastRegion } from "./components/Toast";
import { BackfillProvider } from "./features/backfill/Backfill";
import { ExportProvider } from "./features/export/ExportContext";
import { Login } from "./features/Login";
import { Channels, Servers } from "./features/Navigation";
import { Settings } from "./features/Settings";
import { firstChannel, selectLocation } from "./features/selection";
import { Timeline } from "./features/Timeline";
import { createRequestScope } from "./requestScope";
import "./styles.css";

function App() {
  const exportInvalidation = useRef<(() => void) | null>(null);
  const registerExport = useCallback((fn: (() => void) | null) => {
    exportInvalidation.current = fn;
  }, []);
  const [guilds, setGuilds] = useState<Guild[] | null>();
  const [selected, setSelected] = useState(() => location.hash.slice(1));
  const [open, setOpen] = useState(true);
  const [busy, setBusy] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState("");
  const [error, setError] = useState("");
  const [session] = useState(createRequestScope);
  const [guildRequests] = useState(createRequestScope);
  const endSession = useCallback(() => {
    exportInvalidation.current?.();
    session.invalidate();
    setBusy(false);
    setGuilds(null);
    setError("");
  }, [session]);
  const fail = useCallback(
    (e: unknown) => {
      if (e instanceof ApiError && e.status === 401) {
        endSession();
        return;
      }
      setError(e instanceof ApiError ? e.message : "サーバーと通信できません。");
    },
    [endSession],
  );
  // "keepError" is for reads the reader did not ask for, which must not hide why an action failed.
  const refresh = useCallback(
    async (keepError?: boolean) => {
      guildRequests.invalidate();
      const active = session.track();
      const latest = guildRequests.track();
      if (keepError !== true) setError("");
      try {
        const data = await api.guilds();
        if (active() && latest()) {
          setGuilds(data);
          setLogoutError("");
        }
      } catch (error) {
        if (active() && latest()) throw error;
      }
    },
    [session, guildRequests],
  );
  useEffect(() => {
    void refresh().catch(fail);
  }, [refresh, fail]);
  async function apply(action: () => Promise<unknown>) {
    const active = session.track();
    setBusy(true);
    try {
      await action();
      if (active()) await refresh();
    } catch (e) {
      if (active()) fail(e);
    } finally {
      if (active()) setBusy(false);
    }
  }
  if (guilds === undefined && !error)
    return (
      <main className="loading" aria-busy="true">
        読み込み中…
      </main>
    );
  if (guilds === null)
    return (
      <Login
        refresh={refresh}
        loggingOut={loggingOut}
        logoutError={logoutError}
        retryLogout={logout}
      />
    );
  const { guild, node } = selectLocation(guilds ?? [], selected);
  async function logout() {
    setLoggingOut(true);
    endSession();
    try {
      await api.logout();
      setLogoutError("");
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) setLogoutError("");
      else
        setLogoutError(
          "ログアウトに失敗しました。セッションが有効な可能性があります。再試行してください。",
        );
    } finally {
      setLoggingOut(false);
    }
  }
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
    <ToastRegion location={selected}>
      <BackfillProvider guilds={guilds ?? []} open={open} fail={fail} refresh={refresh}>
        <ExportProvider guilds={guilds ?? []} fail={fail} register={registerExport}>
          <div className="workspace enter" data-panel={open}>
            {servers}
            <Channels
              open={open}
              guild={guild}
              selected={node}
              select={(n) => select(guild, n)}
              logout={logout}
            />
            <Timeline
              guilds={guilds ?? []}
              select={select}
              onUnauthorized={endSession}
              guild={guild}
              node={node}
              open={open}
              toggle={() => setOpen(!open)}
              fail={fail}
            />
            <Settings
              fail={fail}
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
        </ExportProvider>
      </BackfillProvider>
    </ToastRegion>
  );
}
const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);
