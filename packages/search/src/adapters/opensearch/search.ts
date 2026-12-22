import { SearchError } from "../../application/search.js";
import type { ResolvedSearchQuery } from "../../domain/query.js";
import { buildVerificationClause, buildVersionQuery } from "./query.js";

type Position = readonly [number, string];
type Options = { request?: typeof fetch; validateRegex?: (name: string) => Promise<void> };
export function searchIndex(
  base: string,
  name: () => Promise<string>,
  { request = fetch, validateRegex }: Options = {},
) {
  async function call(
    path: string,
    method: string,
    body?: unknown,
    expired = false,
    timeout = 15000,
    signal?: AbortSignal,
  ) {
    try {
      const response = await request(new URL(path, base), {
        method,
        redirect: "error",
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(timeout)])
          : AbortSignal.timeout(timeout),
        ...(body === undefined
          ? {}
          : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      });
      if (!response.ok) {
        const data = (await response.json().catch(() => ({}))) as { error?: unknown };
        const timedOut = JSON.stringify(data?.error ?? {}).includes("time_exceeded_exception");
        throw new SearchError(
          timedOut ? "timeout" : expired && response.status === 404 ? "expired" : "unavailable",
        );
      }
      if (method === "DELETE") {
        await response.body?.cancel();
        return {};
      }
      return (await response.json()) as Record<string, any>;
    } catch (error) {
      if (error instanceof SearchError) throw error;
      throw new SearchError(
        error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")
          ? "timeout"
          : "unavailable",
      );
    }
  }
  function shards(data: Record<string, any>) {
    const counts = data._shards;
    const count = (value: unknown): value is number =>
      typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
    if (
      !counts ||
      !count(counts.total) ||
      !count(counts.successful) ||
      !count(counts.failed) ||
      (counts.skipped !== undefined &&
        (!count(counts.skipped) || counts.skipped > counts.successful)) ||
      counts.failed !== 0 ||
      counts.successful !== counts.total
    )
      throw new SearchError("unavailable");
  }
  async function release(snapshot: string) {
    try {
      await call("/_search/point_in_time", "DELETE", { pit_id: [snapshot] });
    } catch {}
  }
  return {
    async open(regex = false, signal?: AbortSignal) {
      let index: string;
      try {
        index = await name();
        if (!/^[a-z0-9][a-z0-9_-]*$/.test(index)) throw Error();
        if (regex) await validateRegex?.(index);
      } catch {
        throw new SearchError("unavailable");
      }
      const refreshed = await call(`/${index}/_refresh`, "POST", undefined, false, 15000, signal);
      shards(refreshed);
      const data = await call(
        `/${index}/_search/point_in_time?keep_alive=2m`,
        "POST",
        undefined,
        false,
        15000,
        signal,
      );
      try {
        shards(data);
        if (typeof data.pit_id !== "string") throw new SearchError("unavailable");
        return data.pit_id as string;
      } catch (error) {
        if (typeof data.pit_id === "string") await release(data.pit_id);
        throw error;
      }
    },
    async read(
      snapshot: string,
      query: ResolvedSearchQuery,
      after: Position | null,
      size: number,
      deadline?: number,
      signal?: AbortSignal,
    ) {
      const built = buildVersionQuery(query, true);
      if (!built.ok) throw new SearchError("unavailable");
      const hasRegex = (condition: ResolvedSearchQuery["condition"]): boolean =>
        condition.type === "regex" ||
        ((condition.type === "and" || condition.type === "or") &&
          condition.clauses.some(hasRegex)) ||
        (condition.type === "not" && hasRegex(condition.clause));
      const regex = hasRegex(query.condition);
      const remaining = deadline === undefined ? undefined : deadline - Date.now();
      if (remaining !== undefined && remaining <= 0) throw new SearchError("timeout");
      const data = await call(
        "/_search",
        "POST",
        {
          ...built.body,
          pit: { id: snapshot, keep_alive: "2m" },
          size,
          sort: [{ createdAt: "desc" }, { id: "desc" }],
          ...(after ? { search_after: after } : {}),
          timeout: regex ? (remaining === undefined ? "1s" : `${remaining}ms`) : "10s",
          _source: false,
        },
        true,
        regex ? (remaining ?? 1000) + 2000 : 15000,
        signal,
      );
      try {
        if (data.timed_out === true || (deadline !== undefined && Date.now() >= deadline))
          throw new SearchError("timeout");
        shards(data);
        if (typeof data.pit_id !== "string" || !Array.isArray(data.hits?.hits))
          throw new SearchError("unavailable");
        const candidates = data.hits.hits.map((hit: any) => {
          if (
            typeof hit._id !== "string" ||
            !Array.isArray(hit.sort) ||
            hit.sort.length !== 2 ||
            typeof hit.sort[0] !== "number" ||
            typeof hit.sort[1] !== "string"
          )
            throw new SearchError("unavailable");
          return { id: hit._id as string, position: hit.sort as Position };
        });
        return { snapshot: data.pit_id as string, candidates };
      } catch (error) {
        if (typeof data.pit_id === "string" && data.pit_id !== snapshot) await release(data.pit_id);
        throw error;
      }
    },
    async verifyVersions(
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
    ) {
      const results: { exists: boolean; matches: boolean }[] = [];
      const started = Date.now();
      const initial = snapshot;
      const returned = new Set<string>();
      try {
        for (let offset = 0; offset < versions.length; offset += 64) {
          const remaining = Math.min(
            1000 - (Date.now() - started),
            deadline === undefined ? 1000 : deadline - Date.now(),
          );
          if (remaining <= 0) throw new SearchError("timeout");
          const group = versions.slice(offset, offset + 64);
          const lines: string[] = [];
          const first = group[0]!;
          const grouped =
            versions.length >= 64 &&
            group.every(
              (v) =>
                v.id === first.id &&
                v.regexValue === first.regexValue &&
                JSON.stringify(v.known ?? {}) === JSON.stringify(first.known ?? {}),
            );
          if (grouped) {
            const versionSet = {
              bool: {
                minimum_should_match: 1,
                should: group.map((v) => ({
                  bool: {
                    filter: [
                      { term: { "versions.revision": v.revision } },
                      ...(v.fingerprint
                        ? [{ term: { "versions.contentFingerprint": v.fingerprint } }]
                        : []),
                    ],
                  },
                })),
              },
            };
            const inner = (clause?: unknown) => ({
              nested: {
                path: "versions",
                query: { bool: { filter: [versionSet, ...(clause ? [clause] : [])] } },
                inner_hits: {
                  name: "verified",
                  size: group.length,
                  _source: false,
                  docvalue_fields: ["versions.revision"],
                },
              },
            });
            const built = buildVersionQuery(
              { ...query, includeHistory: true },
              false,
              first.regexValue,
              undefined,
              first.known,
            );
            const clause = buildVerificationClause(
              query.condition,
              first.regexValue,
              first.known ?? {},
            );
            if (!built.ok || !clause.ok) throw new SearchError("unavailable");
            const common = {
              pit: { id: snapshot, keep_alive: "2m" },
              size: 1,
              timeout: `${remaining}ms`,
              _source: false,
            };
            const ids = { ids: { values: [first.id] } };
            lines.push(
              JSON.stringify({}),
              JSON.stringify({ ...common, query: { bool: { filter: [ids, inner()] } } }),
            );
            lines.push(
              JSON.stringify({}),
              JSON.stringify({
                ...common,
                query: { bool: { filter: [ids, built.body.query, inner(clause.body)] } },
              }),
            );
          } else
            for (const { id, revision, regexValue, known, fingerprint } of group) {
              const built = buildVersionQuery(
                { ...query, includeHistory: true },
                false,
                regexValue,
                revision,
                known,
                fingerprint,
              );
              if (!built.ok) throw new SearchError("unavailable");
              lines.push(
                JSON.stringify({}),
                JSON.stringify({
                  query: {
                    bool: {
                      filter: [
                        { ids: { values: [id] } },
                        {
                          nested: {
                            path: "versions",
                            query: {
                              bool: {
                                filter: [
                                  { term: { "versions.revision": revision } },
                                  ...(fingerprint
                                    ? [{ term: { "versions.contentFingerprint": fingerprint } }]
                                    : []),
                                ],
                              },
                            },
                          },
                        },
                      ],
                      should: [{ bool: { must: [built.body.query], _name: "matches" } }],
                      minimum_should_match: 0,
                    },
                  },
                  pit: { id: snapshot, keep_alive: "2m" },
                  size: 1,
                  timeout: `${remaining}ms`,
                  _source: false,
                }),
              );
            }
          const response = await request(new URL("/_msearch", base), {
            method: "POST",
            redirect: "error",
            headers: { "content-type": "application/x-ndjson" },
            body: lines.join("\n") + "\n",
            signal: signal
              ? AbortSignal.any([signal, AbortSignal.timeout(remaining + 2000)])
              : AbortSignal.timeout(remaining + 2000),
          });
          if (!response.ok) {
            const body = await response.json().catch(() => ({}));
            const detail = JSON.stringify(body);
            throw new SearchError(
              response.status === 504 ||
                response.status === 408 ||
                detail.includes("time_exceeded_exception")
                ? "timeout"
                : response.status === 404 ||
                    response.status === 410 ||
                    detail.includes("search_context_missing_exception")
                  ? "expired"
                  : "unavailable",
            );
          }
          const data = (await response.json()) as { responses?: Record<string, any>[] };
          if (
            !Array.isArray(data.responses) ||
            data.responses.length !== (grouped ? 2 : group.length)
          )
            throw new SearchError("unavailable");
          for (const item of data.responses) {
            if (typeof item.pit_id === "string" && item.pit_id !== initial)
              returned.add(item.pit_id);
          }
          if (Date.now() - started >= 1000 || (deadline !== undefined && Date.now() >= deadline))
            throw new SearchError("timeout");
          for (const item of data.responses) {
            if (
              item.timed_out === true ||
              item.status === 504 ||
              item.status === 408 ||
              JSON.stringify(item.error ?? {}).includes("time_exceeded_exception")
            )
              throw new SearchError("timeout");
            if (item.error) {
              const detail = JSON.stringify(item.error);
              throw new SearchError(
                item.status === 404 ||
                  item.status === 410 ||
                  detail.includes("search_context_missing_exception")
                  ? "expired"
                  : "unavailable",
              );
            }
            shards(item);
            if (typeof item.pit_id !== "string" || !Array.isArray(item.hits?.hits))
              throw new SearchError("unavailable");
            snapshot = item.pit_id;
            if (!grouped) {
              const hit = item.hits.hits[0];
              results.push({ exists: !!hit, matches: !!hit?.matched_queries?.includes("matches") });
            }
          }
          if (grouped) {
            const collect = (item: Record<string, any>) => {
              const hit = item.hits.hits[0];
              if (!hit) return new Set<number>();
              const values = hit.inner_hits?.verified?.hits?.hits;
              if (!Array.isArray(values) || values.length > group.length)
                throw new SearchError("unavailable");
              const revisions = new Set<number>();
              for (const value of values) {
                const revision = value.fields?.["versions.revision"]?.[0];
                if (typeof revision !== "number" || !group.some((v) => v.revision === revision))
                  throw new SearchError("unavailable");
                revisions.add(revision);
              }
              return revisions;
            };
            const existing = collect(data.responses[0]!);
            const matching = collect(data.responses[1]!);
            for (const version of group)
              results.push({
                exists: existing.has(version.revision),
                matches: matching.has(version.revision),
              });
          }
        }
        return { snapshot, results };
      } catch (error) {
        await Promise.all([...returned].map(release));
        if (error instanceof SearchError) throw error;
        throw new SearchError(
          error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")
            ? "timeout"
            : "unavailable",
        );
      }
    },
    async close(snapshot: string) {
      await call("/_search/point_in_time", "DELETE", { pit_id: [snapshot] });
    },
  };
}
