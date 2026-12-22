import { createHash } from "node:crypto";
import { type Guild, type Selection, searchScope } from "@casru/scope";
import type {
  ResolvedSearchQuery,
  SearchCondition,
  SearchValidationIssue,
} from "../domain/query.js";
import { validateSearchCondition } from "./query.js";

export class SearchError extends Error {
  readonly code: "timeout" | "unavailable" | "expired";
  constructor(code: "timeout" | "unavailable" | "expired") {
    super(code);
    this.code = code;
  }
}
export type SearchPost = {
  id: string;
  guildId: string;
  channelId: string;
  author: string;
  content: string;
  createdAt: Date;
  deletedAt: Date | null;
  edited: boolean;
};
export type SearchScope = { selection: Selection[]; includeThreads?: boolean };
export type SearchCriteria = {
  scope: SearchScope;
  condition: SearchCondition;
  includeHistory?: boolean;
};
type Position = readonly [number, string];
export type SearchIndex = {
  open(): Promise<string>;
  read(
    snapshot: string,
    query: ResolvedSearchQuery,
    after: Position | null,
    size: number,
  ): Promise<{ snapshot: string; candidates: { id: string; position: Position }[] }>;
  close(snapshot: string): Promise<void>;
};
export type SearchPorts = {
  guilds(): Promise<Guild[]>;
  pending(): Promise<boolean>;
  posts(ids: string[]): Promise<SearchPost[]>;
  index: SearchIndex;
};
export type SearchFailure =
  | { ok: false; code: "timeout" | "unavailable" | "expired" | "invalid_cursor" }
  | { ok: false; code: "invalid_condition"; issues: readonly SearchValidationIssue[] }
  | { ok: false; code: "invalid_scope"; reason: "empty" | "unknown"; unknown: Selection[] };
export type SearchPage = {
  ok: true;
  hits: SearchPost[];
  nextCursor: string | null;
  indexPending: boolean;
};
type Cursor = {
  snapshot: string;
  after: Position;
  criteria: string;
  places: string;
  pending: boolean;
};
const fingerprint = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("base64url");
const failure = (error: unknown): SearchFailure => ({
  ok: false,
  code: error instanceof SearchError ? error.code : "unavailable",
});
function decode(value: string): Cursor | undefined {
  try {
    const c = JSON.parse(Buffer.from(value, "base64url").toString()) as Cursor;
    if (
      !c ||
      typeof c.snapshot !== "string" ||
      !c.snapshot ||
      !Array.isArray(c.after) ||
      c.after.length !== 2 ||
      typeof c.after[0] !== "number" ||
      typeof c.after[1] !== "string" ||
      typeof c.criteria !== "string" ||
      typeof c.places !== "string" ||
      typeof c.pending !== "boolean"
    )
      return;
    return c;
  } catch {
    return;
  }
}
export function createSearch(ports: SearchPorts, { pageSize = 100 }: { pageSize?: number } = {}) {
  const close = async (snapshot: string) => {
    try {
      await ports.index.close(snapshot);
    } catch {}
  };
  const valid = (condition: SearchCondition) => {
    const result = validateSearchCondition(condition);
    return result.ok
      ? undefined
      : { ok: false as const, code: "invalid_condition" as const, issues: result.issues };
  };
  async function read(snapshot: string, query: ResolvedSearchQuery, after: Position | null) {
    const result = await ports.index.read(snapshot, query, after, pageSize);
    return result;
  }
  async function posts(ids: string[], query: ResolvedSearchQuery) {
    const rows = await ports.posts(ids);
    const byId = new Map(
      rows
        .filter((p) =>
          query.places.some(
            (place) => place.guildId === p.guildId && place.channelId === p.channelId,
          ),
        )
        .map((p) => [p.id, p]),
    );
    return ids.flatMap((id) => {
      const post = byId.get(id);
      byId.delete(id);
      return post ? [post] : [];
    });
  }
  return {
    async page(
      criteria: SearchCriteria,
      cursor?: string | null,
    ): Promise<SearchPage | SearchFailure> {
      const invalid = valid(criteria.condition);
      if (invalid) return invalid;
      const saved = cursor == null ? undefined : decode(cursor);
      if (cursor != null && !saved) return { ok: false, code: "invalid_cursor" };
      const key = fingerprint(criteria);
      if (saved && saved.criteria !== key) return { ok: false, code: "invalid_cursor" };
      let snapshot: string | undefined = saved?.snapshot;
      try {
        const { places, unknown } = searchScope(await ports.guilds(), criteria.scope.selection, {
          includeThreads: criteria.scope.includeThreads,
        });
        if (unknown.length || !places.length) {
          if (saved) {
            await close(saved.snapshot);
            return { ok: false, code: "expired" };
          }
          return {
            ok: false,
            code: "invalid_scope",
            reason: unknown.length ? "unknown" : "empty",
            unknown,
          };
        }
        const placesKey = fingerprint(places);
        if (saved && saved.places !== placesKey) {
          await close(saved.snapshot);
          return { ok: false, code: "expired" };
        }
        const query = {
          places,
          condition: criteria.condition,
          includeHistory: criteria.includeHistory ?? false,
        };
        const pending = saved?.pending ?? (await ports.pending());
        snapshot ??= await ports.index.open();
        let after: Position | null = saved?.after ?? null;
        const hits: SearchPost[] = [];
        while (hits.length < pageSize) {
          const result = await read(snapshot, query, after);
          snapshot = result.snapshot;
          const candidates = result.candidates;
          if (!candidates.length) {
            await close(snapshot);
            snapshot = undefined;
            break;
          }
          const remaining = pageSize - hits.length;
          // Read no more candidates than the remaining space so none are skipped.
          const selected = candidates.slice(0, remaining);
          hits.push(
            ...(await posts(
              selected.map((c) => c.id),
              query,
            )),
          );
          after = selected[selected.length - 1]!.position;
          if (candidates.length < pageSize && selected.length === candidates.length) {
            await close(snapshot);
            snapshot = undefined;
            break;
          }
        }
        const nextCursor =
          snapshot && after
            ? Buffer.from(
                JSON.stringify({ snapshot, after, criteria: key, places: placesKey, pending }),
              ).toString("base64url")
            : null;
        return { ok: true, hits, nextCursor, indexPending: pending };
      } catch (error) {
        if (snapshot) await close(snapshot);
        return failure(error);
      }
    },
    async list(
      query: ResolvedSearchQuery,
    ): Promise<{ ok: true; ids: AsyncIterable<string>; indexPending: boolean } | SearchFailure> {
      const invalid = valid(query.condition);
      if (invalid) return invalid;
      let snapshot: string;
      let pending: boolean;
      try {
        pending = await ports.pending();
        snapshot = await ports.index.open();
      } catch (error) {
        return failure(error);
      }
      let closed = false;
      const closeOnce = async () => {
        if (!closed) {
          closed = true;
          await close(snapshot);
        }
      };
      const ids = async function* () {
        let after: Position | null = null;
        try {
          while (true) {
            const result = await read(snapshot, query, after);
            snapshot = result.snapshot;
            if (!result.candidates.length) return;
            const rows = await posts(
              result.candidates.map((c) => c.id),
              query,
            );
            for (const row of rows) yield row.id;
            after = result.candidates[result.candidates.length - 1]!.position;
            if (result.candidates.length < pageSize) return;
          }
        } catch (error) {
          throw error instanceof SearchError ? error : new SearchError("unavailable");
        } finally {
          await closeOnce();
        }
      };
      const iterator = ids();
      const iterable: AsyncIterable<string> = {
        [Symbol.asyncIterator]() {
          return {
            next: () => iterator.next(),
            async return() {
              try {
                return await iterator.return(undefined);
              } finally {
                await closeOnce();
              }
            },
          };
        },
      };
      return { ok: true, ids: iterable, indexPending: pending };
    },
  };
}
export type SearchService = ReturnType<typeof createSearch>;
