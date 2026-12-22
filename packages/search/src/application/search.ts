import { createHash } from "node:crypto";
import { type Guild, type Selection, searchScope } from "@casru/scope";
import type { Snapshot } from "../domain/document.js";
import type {
  ResolvedSearchQuery,
  SearchCondition,
  SearchValidationIssue,
} from "../domain/query.js";
import { parse, RegexTimeoutError, test as regexTest } from "../domain/regex.js";
import { project } from "./project.js";
import { matchPosts, validateSearchCondition } from "./query.js";
import { versionFingerprint } from "./version-fingerprint.js";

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
  source?: Snapshot;
};
export type SearchScope = { selection: Selection[]; includeThreads?: boolean };
export type SearchCriteria = {
  scope: SearchScope;
  condition: SearchCondition;
  includeHistory?: boolean;
};
type Position = readonly [number, string];
export type SearchIndex = {
  open(regex?: boolean, signal?: AbortSignal): Promise<string>;
  read(
    snapshot: string,
    query: ResolvedSearchQuery,
    after: Position | null,
    size: number,
    deadline?: number,
    signal?: AbortSignal,
  ): Promise<{ snapshot: string; candidates: { id: string; position: Position }[] }>;
  verifyVersions?(
    snapshot: string,
    query: ResolvedSearchQuery,
    versions: {
      id: string;
      revision: number;
      regexValue: boolean;
      fingerprint?: string;
      known?: Readonly<Record<string, boolean>>;
    }[],
    deadline?: number,
    signal?: AbortSignal,
  ): Promise<{ snapshot: string; results: { exists: boolean; matches: boolean }[] }>;

  close(snapshot: string): Promise<void>;
};
export type SearchPorts = {
  guilds(): Promise<Guild[]>;
  pending(): Promise<boolean>;
  posts(ids: string[], includeVersions?: boolean): Promise<SearchPost[]>;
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
const usesRegex = (condition: SearchCondition): boolean =>
  condition.type === "regex" ||
  (condition.type === "not" && usesRegex(condition.clause)) ||
  ((condition.type === "and" || condition.type === "or") && condition.clauses.some(usesRegex));
const fingerprint = (value: unknown) =>
  createHash("sha256").update("search-v2:").update(JSON.stringify(value)).digest("base64url");
const failure = (error: unknown): SearchFailure => ({
  ok: false,
  code:
    error instanceof RegexTimeoutError
      ? "timeout"
      : error instanceof SearchError
        ? error.code
        : "unavailable",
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
  async function read(
    snapshot: string,
    query: ResolvedSearchQuery,
    after: Position | null,
    deadline?: number,
    signal?: AbortSignal,
  ) {
    const result = await ports.index.read(snapshot, query, after, pageSize, deadline, signal);
    return result;
  }
  async function posts(
    ids: string[],
    query: ResolvedSearchQuery,
    getSnapshot: () => string,
    setSnapshot: (value: string) => void,
    deadline?: number,
    snapshotPosts?: SearchPorts["posts"],
    signal?: AbortSignal,
  ) {
    const regex = (c: SearchCondition): string | undefined =>
      c.type === "regex"
        ? c.value
        : c.type === "not"
          ? regex(c.clause)
          : c.type === "and" || c.type === "or"
            ? c.clauses.map(regex).find((x) => x !== undefined)
            : undefined;
    const analyzed = (c: SearchCondition): boolean =>
      c.type === "text" ||
      c.type === "attachmentName" ||
      (c.type === "not" && analyzed(c.clause)) ||
      ((c.type === "and" || c.type === "or") && c.clauses.some(analyzed));
    const pattern = regex(query.condition);
    const rows = await (snapshotPosts ?? ports.posts)(ids, pattern !== undefined);
    if (deadline !== undefined && Date.now() >= deadline) throw new SearchError("timeout");
    const byId = new Map<string, SearchPost>();
    const pending: {
      id: string;
      revision: number;
      regexValue: boolean;
      fingerprint: string;
      known: Record<string, boolean>;
    }[] = [];
    const awaiting = new Map<string, SearchPost>();
    const compiled = pattern ? parse(pattern) : undefined;
    for (const p of rows) {
      if (
        !query.places.some(
          (place) => place.guildId === p.guildId && place.channelId === p.channelId,
        )
      )
        continue;
      const { source, ...post } = p;
      if (!compiled || !source) {
        byId.set(p.id, post);
        continue;
      }
      const document = project(source);
      if (document.erased) continue;
      if (analyzed(query.condition) && ports.index.verifyVersions) {
        const undecided: typeof pending = [];
        let found = false;
        for (const version of document.versions) {
          if (!query.includeHistory && !version.current) continue;
          const regexValue = regexTest(
            compiled,
            version.content,
            deadline === undefined ? undefined : { deadline },
          );
          const known: Record<string, boolean> = {};
          const evaluate = (condition: SearchCondition): boolean | undefined => {
            if (condition.type === "text" || condition.type === "attachmentName") return undefined;
            if (condition.type === "not") {
              const value = evaluate(condition.clause);
              return value === undefined ? undefined : !value;
            }
            if (condition.type === "and" || condition.type === "or") {
              const values = condition.clauses.map(evaluate);
              if (condition.type === "and" && values.includes(false)) return false;
              if (condition.type === "or" && values.includes(true)) return true;
              return values.includes(undefined) ? undefined : condition.type === "and";
            }
            const result = matchPosts(
              [{ ...document, versions: [version] }],
              {
                ...query,
                condition,
                includeHistory: true,
              },
              deadline === undefined ? undefined : { deadline },
            );
            const value = result.ok && result.hits.length > 0;
            if (condition.type !== "regex") {
              const normalized = validateSearchCondition(condition);
              if (normalized.ok) known[JSON.stringify(normalized.condition)] = value;
            }
            return value;
          };
          const value = evaluate(query.condition);
          if (value === true) {
            found = true;
            break;
          }
          if (value === undefined)
            undecided.push({
              id: p.id,
              revision: version.revision,
              regexValue,
              fingerprint: versionFingerprint(version),
              known,
            });
        }
        if (found) byId.set(p.id, post);
        else if (undecided.length) {
          awaiting.set(p.id, post);
          pending.push(...undecided);
        }
      } else {
        const result = matchPosts(
          [document],
          query,
          deadline === undefined ? undefined : { deadline },
        );
        if (result.ok && result.hits.length) byId.set(p.id, post);
      }
    }
    if (pending.length && ports.index.verifyVersions) {
      const result = await ports.index.verifyVersions(
        getSnapshot(),
        query,
        pending,
        deadline,
        signal,
      );
      setSnapshot(result.snapshot);
      const missing = new Set<string>();
      for (let i = 0; i < pending.length; i++) {
        const item = result.results[i];
        const id = pending[i]!.id;
        if (!item?.exists) missing.add(id);
        if (item?.exists && item.matches) {
          const post = awaiting.get(id);
          if (post) byId.set(id, post);
        }
      }
      if ([...missing].some((id) => !byId.has(id))) throw new SearchError("unavailable");
    }
    return ids.flatMap((id) => {
      const post = byId.get(id);
      byId.delete(id);
      return post ? [post] : [];
    });
  }
  async function scan(
    query: ResolvedSearchQuery,
    canonical: boolean,
    signal?: AbortSignal,
    snapshotPosts?: SearchPorts["posts"],
  ): Promise<{ ok: true; ids: AsyncIterable<string>; indexPending: boolean } | SearchFailure> {
    const invalid = valid(query.condition);
    if (invalid) return invalid;
    let snapshot: string;
    let pending: boolean;
    try {
      pending = await ports.pending();
      if (signal?.aborted) throw new SearchError("timeout");
      snapshot = await ports.index.open(usesRegex(query.condition), signal);
      if (signal?.aborted) {
        await close(snapshot);
        throw new SearchError("timeout");
      }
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
          if (signal?.aborted) throw new SearchError("timeout");
          const deadline = usesRegex(query.condition) ? Date.now() + 1000 : undefined;
          const result = await read(snapshot, query, after, deadline, signal);
          snapshot = result.snapshot;
          if (signal?.aborted) throw new SearchError("timeout");
          if (!result.candidates.length) return;
          const candidateIds = result.candidates.map((c) => c.id);
          const ids =
            canonical || usesRegex(query.condition)
              ? (
                  await posts(
                    candidateIds,
                    query,
                    () => snapshot,
                    (value) => {
                      snapshot = value;
                    },
                    deadline,
                    snapshotPosts,
                    signal,
                  )
                ).map((row) => row.id)
              : candidateIds;
          for (const id of ids) yield id;
          after = result.candidates[result.candidates.length - 1]!.position;
          if (result.candidates.length < pageSize) return;
        }
      } catch (error) {
        throw error instanceof RegexTimeoutError
          ? new SearchError("timeout")
          : error instanceof SearchError
            ? error
            : new SearchError("unavailable");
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
      const deadline = usesRegex(criteria.condition) ? Date.now() + 1000 : undefined;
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
        snapshot ??= await ports.index.open(usesRegex(query.condition));
        let after: Position | null = saved?.after ?? null;
        const hits: SearchPost[] = [];
        while (hits.length < pageSize) {
          const result = await read(snapshot, query, after, deadline);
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
              () => snapshot!,
              (value) => {
                snapshot = value;
              },
              deadline,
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
    list: (query: ResolvedSearchQuery) => scan(query, true),
    candidates: (
      query: ResolvedSearchQuery,
      signal?: AbortSignal,
      snapshotPosts?: SearchPorts["posts"],
    ) => scan(query, false, signal, snapshotPosts),
  };
}
export type SearchService = ReturnType<typeof createSearch>;
