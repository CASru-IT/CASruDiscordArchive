import type { ExportOutcome, ExportRequest } from "./contract.js";
import { type ArchiveSink, receiveArchive } from "./download.js";

type Options = {
  fetcher?: typeof fetch;
  open: () => Promise<ArchiveSink>;
  readManifest?: (signal: AbortSignal) => Promise<ExportOutcome>;
};

export function createExportGateway({ fetcher = fetch, open, readManifest }: Options) {
  return async (request: ExportRequest, signal: AbortSignal): Promise<ExportOutcome> => {
    try {
      const response = await fetcher("/api/exports", {
        method: "POST",
        headers: { "content-type": "application/json", "x-casru": "1", "x-casru-export": "1" },
        body: JSON.stringify(
          request.kind === "places"
            ? { mode: "hierarchy", selection: request.selection }
            : {
                mode: "search",
                selection: request.selection,
                condition: request.condition,
                vector: request.vector,
                includeThreads: request.includeThreads,
                includeHistory: request.includeHistory,
              },
        ),
        signal,
      });
      const status = await receiveArchive(response, open, signal);
      if (status !== "saved") return { status };
      if (signal.aborted || !readManifest) return { status: "unverified" };
      try {
        const outcome = await readManifest(signal);
        return outcome.status === "interrupted" ? { status: "unverified" } : outcome;
      } catch {
        return { status: "unverified" };
      }
    } catch (error) {
      return {
        status:
          signal.aborted || (error instanceof DOMException && error.name === "AbortError")
            ? "interrupted"
            : "unavailable",
      };
    }
  };
}

// Call the picker from a user gesture and pass its handle to this factory.
export function fileArchiveSink(handle: {
  createWritable: () => Promise<ArchiveSink>;
}): () => Promise<ArchiveSink> {
  return () => handle.createWritable();
}
