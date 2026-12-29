import { type ExportPort, ExportScopeError, exportArchive } from "@casru/archive";
import type { CapturePlace } from "@casru/scope";
import { type SearchFailure, type SearchService, validateSearchCondition } from "@casru/search";
import type { Static } from "typebox";
import type { exportRequest } from "./schemas.js";
import { type Vectors, vectorPage } from "./vector-search.js";

class SearchExportFailure extends Error {
  readonly failure: SearchFailure;
  constructor(failure: SearchFailure) {
    super("検索の出力を開始できません");
    this.failure = failure;
  }
}

export function createExportService({
  port,
  search,
  vectors,
}: {
  port: ExportPort;
  search: SearchService;
  vectors?: Vectors;
}) {
  return async (input: Static<typeof exportRequest>, signal: AbortSignal) => {
    try {
      const parsed =
        input.mode === "search" && !input.vector
          ? validateSearchCondition(input.condition)
          : undefined;
      if (parsed && !parsed.ok)
        return {
          kind: "search_error" as const,
          failure: {
            ok: false as const,
            code: "invalid_condition" as const,
            issues: parsed.issues,
          },
        };
      const request =
        input.mode === "search" && input.vector
          ? {
              mode: "search" as const,
              selection: input.selection,
              ...(input.includeThreads === undefined
                ? {}
                : { includeThreads: input.includeThreads }),
              search: async (places: CapturePlace[], signal?: AbortSignal) => {
                if (!input.vector) throw Error();
                const result = await vectorPage(
                  vectors,
                  input,
                  input.vector,
                  input.condition,
                  null,
                  places,
                  signal,
                );
                if (!result.ok) throw new SearchExportFailure(result);
                async function* ids() {
                  for (const post of posts) yield post.id;
                }
                const posts = result.hits;
                return {
                  ids: ids(),
                  candidates: true,
                  indexPending: result.indexPending,
                  groups: result.groups,
                };
              },
            }
          : input.mode === "search" && parsed?.ok
            ? {
                mode: "search" as const,
                selection: input.selection,
                ...(input.includeThreads === undefined
                  ? {}
                  : { includeThreads: input.includeThreads }),
                search: async (
                  places: CapturePlace[],
                  searchSignal?: AbortSignal,
                  snapshotRead?: (
                    id: string,
                  ) => Promise<import("@casru/archive").ExportRecord | undefined>,
                ) => {
                  const result = await search.candidates(
                    {
                      places,
                      condition: parsed.condition,
                      includeHistory: input.includeHistory ?? false,
                    },
                    searchSignal,
                    snapshotRead &&
                      (async (ids, includeVersions) => {
                        const rows = await Promise.all(ids.map(snapshotRead));
                        return rows.flatMap((row) => {
                          if (!row) return [];
                          const current = row.versions.find((version) => version.current);
                          if (!current) throw Error("現在の版がありません");
                          return [
                            {
                              id: row.id,
                              guildId: row.guildId,
                              channelId: row.channelId,
                              author: row.author,
                              content: current.content,
                              createdAt: row.createdAt,
                              deletedAt: row.deletedAt,
                              edited:
                                row.versions.length > 1 ||
                                current.at.getTime() !== row.createdAt.getTime(),
                              ...(includeVersions
                                ? {
                                    source: {
                                      id: row.id,
                                      guildId: row.guildId,
                                      channelId: row.channelId,
                                      author: row.author,
                                      createdAt: row.createdAt,
                                      deletedAt: row.deletedAt,
                                      current: current.revision,
                                      versions: row.versions.map((version) => ({
                                        revision: version.revision,
                                        at: version.at,
                                        content: version.content,
                                        files: version.attachments,
                                      })),
                                    },
                                  }
                                : {}),
                            },
                          ];
                        });
                      }),
                  );
                  if (!result.ok) throw new SearchExportFailure(result);
                  return { ids: result.ids, indexPending: result.indexPending, candidates: true };
                },
              }
            : input.mode === "hierarchy"
              ? input
              : undefined;
      if (!request)
        return {
          kind: "search_error" as const,
          failure: { ok: false as const, code: "unavailable" as const },
        };
      const { output } = await exportArchive(port, request, { signal });
      return { kind: "stream" as const, output };
    } catch (error) {
      if (input.mode === "search") {
        if (error instanceof ExportScopeError)
          return {
            kind: "search_error" as const,
            failure: {
              ok: false as const,
              code: "invalid_scope" as const,
              reason: error.code,
              unknown: error.unknown,
            },
          };
        if (error instanceof SearchExportFailure)
          return { kind: "search_error" as const, failure: error.failure };
        if (!signal.aborted)
          return {
            kind: "search_error" as const,
            failure: { ok: false as const, code: "unavailable" as const },
          };
      }
      if (error instanceof ExportScopeError && error.code === "unknown")
        return { kind: "unknown" as const, unknown: error.unknown };
      throw error;
    }
  };
}
