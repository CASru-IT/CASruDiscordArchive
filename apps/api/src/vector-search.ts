import { createHash } from "node:crypto";
import { type CapturePlace, searchScope } from "@casru/scope";
import {
  type SearchCondition,
  type SearchFailure,
  type SearchScope,
  type VectorPorts,
  vectorResults,
} from "@casru/search";
import type { Static } from "typebox";
import type { vectorOptions } from "./schemas.js";

export type Vectors = VectorPorts & {
  loadModel?: () => Promise<VectorPorts["model"]>;
  pending(places: CapturePlace[], kind: "image" | "conversation"): Promise<boolean>;
};
const unavailable: SearchFailure = { ok: false, code: "unavailable" };
const invalid: SearchFailure = { ok: false, code: "invalid_cursor" };
const pageSize = 20;

export async function vectorPage(
  ports: Vectors | undefined,
  scope: SearchScope,
  options: Static<typeof vectorOptions>,
  condition: unknown,
  cursor?: string | null,
  exportPlaces?: CapturePlace[],
  signal?: AbortSignal,
) {
  if (!ports) return unavailable;
  if (cursor != null && !/^(20|40|60|80)\.[a-f0-9]{64}$/.test(cursor)) return invalid;
  try {
    signal?.throwIfAborted();
    const guilds = await ports.guilds();
    const { places } = searchScope(guilds, scope.selection, {
      includeThreads: scope.includeThreads,
    });
    if (exportPlaces && JSON.stringify(places) !== JSON.stringify(exportPlaces)) return unavailable;
    signal?.throwIfAborted();
    const indexPending = await ports.pending(places, options.kind);
    const result = await vectorResults(
      {
        ...ports,
        model: ports.loadModel ? await ports.loadModel() : ports.model,
        guilds: async () => guilds,
      },
      {
        ...options,
        scope,
        ...(condition == null ? {} : { condition: condition as SearchCondition }),
      },
      signal,
    );
    if (!result.ok) return result.code === "invalid_query" ? unavailable : result;
    const signature = createHash("sha256")
      .update(
        JSON.stringify(
          [scope, options, condition, result.hits.map((h) => [h.id, h.posts.map((p) => p.id)])],
          (_, v) =>
            v && typeof v === "object" && !Array.isArray(v)
              ? Object.fromEntries(
                  Object.keys(v)
                    .sort()
                    .map((k) => [k, v[k]]),
                )
              : v,
        ),
      )
      .digest("hex");
    if (cursor && !cursor.endsWith(signature)) return { ok: false, code: "expired" } as const;
    const offset = cursor ? Number.parseInt(cursor, 10) : 0;
    if (offset && offset >= result.hits.length) return invalid;
    const end = exportPlaces ? result.hits.length : offset + pageSize;
    const rows = result.hits.slice(offset, end);
    const hits = Array.from(
      new Map(rows.flatMap((r) => r.posts.map((p) => [p.id, p] as const))).values(),
    );
    const groups = rows.map(({ id, posts, matchedIds, replyIds, attachmentId }) => ({
      id,
      messageIds: posts.map((p) => p.id),
      matchedIds,
      replyIds,
      ...(attachmentId ? { attachmentId } : {}),
    }));
    return {
      ok: true,
      hits,
      groups,
      indexPending,
      nextCursor: end < result.hits.length ? end + "." + signature : null,
    } as const;
  } catch {
    return unavailable;
  }
}
