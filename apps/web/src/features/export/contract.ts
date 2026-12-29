import type { Revision } from "@casru/api-client";
import type { CapturePlace, Guild, Selection } from "@casru/scope";

type Attachment = Revision["attachments"][number];

// Boundary for #69. #67 supplies the confirmed search. #84 owns the shape of its condition, so
// it only passes through here, together with whether earlier versions are searched. The gateway hides the HTTP route and wire format of #68.
export type ConfirmedSearch = {
  selection: Selection[];
  condition: unknown;
  vector?: import("../search/query.js").VectorOptions;
  places: CapturePlace[];
  includeThreads: boolean;
  includeHistory: boolean;
  indexPending: boolean;
};
export type ExportRequest =
  | { kind: "places"; selection: Selection[] }
  | ({ kind: "search" } & Omit<ConfirmedSearch, "indexPending">);

export type MissingFile = {
  messageId: string;
  attachmentId: string;
  name: string;
  status: Exclude<Attachment["status"], "saved"> | "missing";
};
export type ExportOutcome =
  // Same facts as the manifest of the saved ZIP. How they reach the screen is open with #68, but
  // an adapter that cannot tell must not report a complete export.
  | { status: "saved"; missingFiles: MissingFile[]; indexPending: boolean }
  | { status: "unverified" | "interrupted" | "unknown" | "unavailable" | "unauthorized" };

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
  clearSearch: () => void;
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
