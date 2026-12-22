import type { Guild } from "@casru/scope";
import type { ExportOutcome } from "./contract";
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
  return {
    snapshot: exporter.snapshot,
    toggle(guildId: string, nodeId: string | null) {
      exporter.toggle(guildId, nodeId);
      onChange();
    },
    async start() {
      const task = exporter.start();
      onChange();
      try {
        return await task;
      } finally {
        onChange();
      }
    },
    invalidateSession() {
      exporter.invalidateSession();
      onChange();
    },
  };
}
