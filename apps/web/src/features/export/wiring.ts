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
  let picking: symbol | undefined;
  return {
    snapshot() {
      const view = exporter.snapshot();
      return { ...view, pending: !!picking || view.pending };
    },
    beginPicking() {
      const view = exporter.snapshot();
      if (picking || view.pending || view.problem) return false;
      picking = Symbol("保存先");
      onChange();
      return picking;
    },
    isPicking(ticket: symbol) {
      return ticket === picking;
    },
    cancelPicking(ticket: symbol | undefined = picking) {
      if (!picking || ticket !== picking) return;
      picking = undefined;
      onChange();
    },
    chooseSearch(search: ConfirmedSearch) {
      if (picking) return;
      exporter.chooseSearch(search);
      onChange();
    },
    clearSearch() {
      if (exporter.snapshot().source !== "search") return;
      picking = undefined;
      exporter.clearSearch();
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
    async start(ticket?: symbol) {
      if (ticket !== picking) return false;
      picking = undefined;
      const task = exporter.start();
      onChange();
      try {
        return await task;
      } finally {
        onChange();
      }
    },
    invalidateSession() {
      picking = undefined;
      exporter.invalidateSession();
      onChange();
    },
  };
}
