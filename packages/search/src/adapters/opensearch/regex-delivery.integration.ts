import { createSearch, type SearchCriteria } from "../../application/search.js";
import type { ResolvedSearchQuery } from "../../domain/query.js";
import { searchIndex } from "./search.js";

export const condition = { type: "regex", value: "学祭" };
export const criteria = {
  scope: { selection: [{ guildId: "1", nodeId: "11" }] },
  condition,
} as unknown as SearchCriteria;
export const query = {
  places: [{ guildId: "1", channelId: "11" }],
  condition,
  includeHistory: false,
} as unknown as ResolvedSearchQuery;
export function setup(failFirst: boolean, failure: "partial" | "http" = "partial") {
  const closed: string[] = [];
  let reads = 0;
  const shards = { total: 1, successful: 1, skipped: 0, failed: 0 };
  const request: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    if (init?.method === "DELETE") {
      closed.push(JSON.parse(String(init.body)).pit_id[0]);
      return Response.json({});
    }
    if (path.endsWith("_refresh")) return Response.json({ _shards: shards });
    if (path.endsWith("point_in_time")) return Response.json({ pit_id: "pit-1", _shards: shards });
    if (path !== "/_search") throw Error("想定外の通信です");
    if (failFirst || reads++ > 0) {
      if (failure === "http")
        return Response.json(
          {
            error: {
              type: "search_phase_execution_exception",
              root_cause: [{ type: "time_exceeded_exception" }],
            },
            status: 500,
          },
          { status: 500 },
        );
      return Response.json({
        pit_id: "pit-2",
        timed_out: true,
        _shards: shards,
        hits: { hits: [{ _id: "2", sort: [0, "2"] }] },
      });
    }
    return Response.json({
      pit_id: "pit-2",
      timed_out: false,
      _shards: shards,
      hits: { hits: [{ _id: "1", sort: [1, "1"] }] },
    });
  };
  const service = createSearch(
    {
      guilds: async () => [
        {
          id: "1",
          name: "合成",
          enabledSince: null,
          nodes: [
            {
              id: "11",
              name: "合成",
              kind: "channel",
              parentId: null,
              rule: "inherit",
              accessible: true,
            },
          ],
        },
      ],
      pending: async () => false,
      posts: async (ids) =>
        ids.map((id) => ({
          id,
          guildId: "1",
          channelId: "11",
          author: "合成",
          content: "学祭",
          createdAt: new Date(0),
          deletedAt: null,
          edited: false,
        })),
      index: searchIndex("http://search.invalid:9200", async () => "posts-v2", { request }),
    },
    { pageSize: 1 },
  );
  return {
    service,
    closed,
  };
}
