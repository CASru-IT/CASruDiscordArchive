import type { CapturePlace, Guild, Selection } from "../../packages/scope/src/index.js";

// Boundary for #69. #67 supplies the confirmed search. #84 owns the shape of its condition, so
// it only passes through here. The gateway hides the HTTP route and wire format of #68.
export type ConfirmedSearch = {
  condition: unknown;
  places: CapturePlace[];
  includeThreads: boolean;
  indexPending: boolean;
};
export type ExportRequest =
  | { kind: "places"; selection: Selection[] }
  | ({ kind: "search" } & Omit<ConfirmedSearch, "indexPending">);

export type ExportOutcome =
  // null: the transfer finished, but the screen cannot tell whether anything is missing.
  | { status: "saved"; gaps: { missingFiles: number; indexPending: boolean } | null }
  | { status: "interrupted" | "unknown" | "unavailable" | "unauthorized" };

export type ExportView = {
  source: "places" | "search";
  selection: Selection[];
  places: (CapturePlace & { label: string })[];
  // Why the export cannot start, or null when it can.
  problem: string | null;
  // Something to know before starting. It does not stop the export.
  caution: string | null;
  pending: boolean;
  result: { kind: "complete" | "partial" | "unverified" | "failed"; message: string } | null;
};
export type Exporter = {
  snapshot: () => ExportView;
  toggle: (guildId: string, nodeId: string | null) => void;
  chooseSearch: (search: ConfirmedSearch) => void;
  choosePlaces: () => void;
  // Resolves once the outcome is reflected. false: nothing was started, or the result was dropped.
  start: () => Promise<boolean>;
  invalidateSession: () => void;
};
export type ExporterModule = {
  createExporter: (options: {
    guilds: () => Guild[];
    gateway: (request: ExportRequest, signal: AbortSignal) => Promise<ExportOutcome>;
    onUnauthorized: () => void;
  }) => Exporter;
};
