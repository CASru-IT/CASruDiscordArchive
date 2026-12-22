import { SearchError } from "../../application/search.js";
import type { ResolvedSearchQuery } from "../../domain/query.js";
import { buildVersionQuery } from "./query.js";

type Position = readonly [number, string];
type Options = { request?: typeof fetch };
export function searchIndex(
  base: string,
  name: () => Promise<string>,
  { request = fetch }: Options = {},
) {
  async function call(path: string, method: string, body?: unknown, expired = false) {
    try {
      const response = await request(new URL(path, base), {
        method,
        redirect: "error",
        signal: AbortSignal.timeout(15000),
        ...(body === undefined
          ? {}
          : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      });
      if (!response.ok)
        throw new SearchError(expired && response.status === 404 ? "expired" : "unavailable");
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
    async open() {
      let index: string;
      try {
        index = await name();
        if (!/^[a-z0-9][a-z0-9_-]*$/.test(index)) throw Error();
      } catch {
        throw new SearchError("unavailable");
      }
      const refreshed = await call(`/${index}/_refresh`, "POST");
      shards(refreshed);
      const data = await call(`/${index}/_search/point_in_time?keep_alive=2m`, "POST");
      try {
        shards(data);
        if (typeof data.pit_id !== "string") throw new SearchError("unavailable");
        return data.pit_id as string;
      } catch (error) {
        if (typeof data.pit_id === "string") await release(data.pit_id);
        throw error;
      }
    },
    async read(snapshot: string, query: ResolvedSearchQuery, after: Position | null, size: number) {
      const built = buildVersionQuery(query);
      if (!built.ok) throw new SearchError("unavailable");
      const data = await call(
        "/_search",
        "POST",
        {
          ...built.body,
          pit: { id: snapshot, keep_alive: "2m" },
          size,
          sort: [{ createdAt: "desc" }, { id: "desc" }],
          ...(after ? { search_after: after } : {}),
          timeout: "10s",
          _source: false,
        },
        true,
      );
      try {
        if (data.timed_out === true) throw new SearchError("timeout");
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
        if (typeof data.pit_id === "string") await release(data.pit_id);
        throw error;
      }
    },
    async close(snapshot: string) {
      await call("/_search/point_in_time", "DELETE", { pit_id: [snapshot] });
    },
  };
}
