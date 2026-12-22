import type { Guild } from "@casru/scope";
import type { ConfirmedSearch, ExportOutcome } from "./contract";
import type { ArchiveSink } from "./download";
import { createExporter } from "./exporter";
import { createExportGateway } from "./gateway";

type Options = {
  guilds: () => Guild[];
  onChange: () => void;
  onUnauthorized: () => void;
  open: () => Promise<ArchiveSink>;
  fetcher?: typeof fetch;
  readManifest?: (signal: AbortSignal) => Promise<ExportOutcome>;
};
export function createExportController({
  guilds,
  onChange,
  onUnauthorized,
  open,
  fetcher,
  readManifest,
}: Options) {
  const exporter = createExporter({
    guilds,
    onUnauthorized,
    gateway: createExportGateway({
      open,
      ...(readManifest ? { readManifest } : {}),
      ...(fetcher ? { fetcher } : {}),
    }),
  });
  let picking = false;
  return {
    snapshot: () => ({ ...exporter.snapshot(), pending: picking || exporter.snapshot().pending }),
    beginPicking() {
      if (picking || exporter.snapshot().pending || exporter.snapshot().problem) return false;
      picking = true;
      onChange();
      return true;
    },
    cancelPicking() {
      picking = false;
      onChange();
    },
    chooseSearch(search: ConfirmedSearch) {
      if (picking) return;
      exporter.chooseSearch(search);
      onChange();
    },
    clearSearch() {
      if (exporter.snapshot().source !== "search") return;
      picking = false;
      exporter.invalidateSession();
      onChange();
    },
    toggle(guildId: string, nodeId: string | null) {
      if (picking) return;
      exporter.toggle(guildId, nodeId);
      onChange();
    },
    clearSelection() {
      if (picking || exporter.snapshot().pending) return;
      for (const item of exporter.snapshot().selection) exporter.toggle(item.guildId, item.nodeId);
      onChange();
    },
    async start() {
      picking = false;
      const task = exporter.start();
      onChange();
      try {
        return await task;
      } finally {
        onChange();
      }
    },
    invalidateSession() {
      picking = false;
      exporter.invalidateSession();
      onChange();
    },
  };
}
