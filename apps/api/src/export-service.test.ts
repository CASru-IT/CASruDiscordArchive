import { createSearch, type SearchCriteria, SearchError, type SearchPorts } from "@casru/search";
import { expect, it } from "vitest";
import * as api from "./app.js";

const guild = {
  id: "1",
  name: "合成",
  enabledSince: null,
  nodes: [
    {
      id: "10",
      name: "空",
      kind: "category" as const,
      parentId: null,
      rule: "inherit" as const,
      accessible: true,
    },
    {
      id: "11",
      name: "一般",
      kind: "channel" as const,
      parentId: null,
      rule: "inherit" as const,
      accessible: true,
    },
  ],
};
const input = {
  mode: "search",
  selection: [{ guildId: "1", nodeId: "11" }],
  condition: { type: "text", value: "学祭" },
};

it.each(["invalid", "empty", "no-selection", "db", "pending", "timeout"] as const)(
  "検索ZIPは実検索サービスと同じ失敗を返す: %s",
  async (failure) => {
    const guilds = async () => {
      if (failure === "db") throw Error("private database address");
      return [guild];
    };
    const ports: SearchPorts = {
      guilds,
      pending: async () => {
        if (failure === "pending") throw Error("private database");
        return false;
      },
      posts: async () => [],
      index: {
        open: async () => {
          if (failure === "timeout") throw new SearchError("timeout");
          return "pit";
        },
        read: async (snapshot) => ({ snapshot, candidates: [] }),
        close: async () => {},
      },
    };
    const search = createSearch(ports);
    const port = {
      listGuilds: guilds,
      async *listPlaceMessageIds() {},
      readMessage: async () => undefined,
      exists: async () => true,
      openFile: async () => undefined,
      zipper: {
        open() {
          throw Error("ZIP must not start");
        },
      },
    };
    const create = (
      api as unknown as {
        createExportService?: (deps: {
          port: unknown;
          search: unknown;
        }) => (input: unknown, signal: AbortSignal) => Promise<unknown>;
      }
    ).createExportService;
    expect(create).toEqual(expect.any(Function));
    if (!create) throw Error("出力サービスがありません");
    const request =
      failure === "invalid"
        ? { ...input, condition: { type: "not-a-condition" } }
        : failure === "empty"
          ? { ...input, selection: [{ guildId: "1", nodeId: "10" }] }
          : failure === "no-selection"
            ? { ...input, selection: [] }
            : input;
    const criteria = {
      scope: { selection: request.selection },
      condition: request.condition,
    } as SearchCriteria;
    const expected = await search.page(criteria);
    expect(expected.ok).toBe(false);
    const runtime = create({ port, search });
    const app = await api.buildApp({
      db: {
        select: () => ({
          from: () => ({ where: async () => [{ expires: new Date(Date.now() + 60000) }] }),
        }),
      },
      exportArchive: runtime,
    } as unknown as Parameters<typeof api.buildApp>[0]);
    try {
      const options = {
        method: "POST" as const,
        url: "/api/exports",
        headers: { host: "127.0.0.1:8123", "x-casru": "1" },
        cookies: { casru_session_8123: "synthetic" },
        payload: request,
      };
      const denied = await app.inject({
        ...options,
        headers: { ...options.headers, "x-casru-export": "0" },
      });
      expect(denied.statusCode).toBe(400);
      const response = await app.inject({
        ...options,
        headers: { ...options.headers, "x-casru-export": "1" },
      });
      expect(response.statusCode).toBe(
        failure === "timeout" ? 504 : failure === "db" || failure === "pending" ? 503 : 422,
      );
      expect(response.json()).toEqual(expected);
    } finally {
      await app.close();
    }
  },
);
