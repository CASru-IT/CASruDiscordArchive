import type { Guild } from "@casru/scope";
import type { ArchiveSink } from "./download";
import { createExporter } from "./exporter";
import { createExportGateway } from "./gateway";

type Options = { guilds: () => Guild[]; onChange: () => void; onUnauthorized: () => void; open: () => Promise<ArchiveSink>; fetcher?: typeof fetch };
export function createExportController({ guilds, onChange, onUnauthorized, open, fetcher }: Options) {
  const exporter = createExporter({ guilds, onUnauthorized, gateway: createExportGateway({ open, ...(fetcher ? { fetcher } : {}) }) });
  return {
    snapshot: exporter.snapshot,
    toggle(guildId: string, nodeId: string | null) { exporter.toggle(guildId, nodeId); onChange(); },
    async start() { const task = exporter.start(); onChange(); try { return await task; } finally { onChange(); } },
    invalidateSession() { exporter.invalidateSession(); onChange(); },
  };
}
