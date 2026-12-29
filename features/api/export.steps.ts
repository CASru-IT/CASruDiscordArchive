import { createSearch, type SearchPorts } from "@casru/search";
import { expect } from "@playwright/test";
import { createExportService } from "../../apps/api/src/export-service.js";
import { Then, When } from "../fixtures.ts";
import { adminRequest, asAdministrator } from "./administrator.ts";

When("管理者が階層ZIP出力を「{word}」で要求する", async ({ archiveExport }, kind: string) => {
  const calls: unknown[] = [];
  // 多数選択は既定 bodyLimit (4096 bytes) を超えるサイズを送り、階層複数選択の上限拡張を検証する
  const manySelections = Array.from({ length: 160 }, (_, i) => ({
    guildId: "1",
    nodeId: String(100000 + i),
  }));
  const payload =
    kind === "選択なし"
      ? { mode: "hierarchy", selection: [] }
      : kind === "不正ID"
        ? { mode: "hierarchy", selection: [{ guildId: "0", nodeId: "abc" }] }
        : kind === "未知の場所"
          ? { mode: "hierarchy", selection: [{ guildId: "99", nodeId: "999" }] }
          : kind === "多数選択"
            ? { mode: "hierarchy", selection: manySelections }
            : kind === "スレッド除外"
              ? {
                  mode: "hierarchy",
                  selection: [
                    { guildId: "1", nodeId: "11" },
                    { guildId: "1", nodeId: "12" },
                  ],
                  includeThreads: false,
                }
              : {
                  mode: "hierarchy",
                  selection: [
                    { guildId: "1", nodeId: "11" },
                    { guildId: "2", nodeId: null },
                  ],
                };
  const app = await asAdministrator({
    exportArchive: async (input: unknown) => {
      calls.push(input);
      if (kind === "未知の場所") {
        return { kind: "unknown" as const, unknown: [{ guildId: "99", nodeId: "999" }] };
      }
      return {
        kind: "stream" as const,
        output: (async function* () {
          yield Buffer.from("PK\x05\x06");
        })(),
      };
    },
  });
  try {
    const res = await app.inject({
      ...adminRequest,
      method: "POST",
      url: "/api/exports",
      headers: { ...adminRequest.headers, "x-casru-export": "1" },
      payload,
    });
    archiveExport.apiStatus = res.statusCode;
    archiveExport.apiCalls = calls.length;
    if (res.statusCode === 200) {
      expect(res.headers["content-type"]).toContain("application/zip");
      expect(res.headers["x-content-type-options"]).toBe("nosniff");
      expect(res.headers["content-disposition"]).toContain("attachment");
      expect(res.headers["cache-control"]).toBe("no-store");
    }
  } finally {
    await app.close();
  }
});

Then(
  "ZIP出力の応答は{int}で、出力処理の呼び出しは{int}回である",
  ({ archiveExport }, status: number, count: number) => {
    expect(archiveExport.apiStatus).toBe(status);
    expect(archiveExport.apiCalls).toBe(count);
  },
);

When("未認証または変更ヘッダーなしでZIP出力を要求する", async ({ archiveExport }) => {
  const app = await asAdministrator({});
  try {
    const payload = { mode: "hierarchy", selection: [{ guildId: "1", nodeId: "11" }] };
    const noHeader = await app.inject({
      method: "POST",
      url: "/api/exports",
      headers: { host: "127.0.0.1:8123" },
      payload,
    });
    const unauth = await app.inject({
      method: "POST",
      url: "/api/exports",
      headers: { host: "127.0.0.1:8123", "x-casru": "1" },
      payload,
    });
    archiveExport.authStatuses = [noHeader.statusCode, unauth.statusCode];
    archiveExport.swaggerPath = app.swagger().paths?.["/api/exports"]?.post;
  } finally {
    await app.close();
  }
});

Then("変更ヘッダーなしは403で未認証は401を返す", ({ archiveExport }) => {
  expect(archiveExport.authStatuses).toEqual([403, 401]);
  expect(archiveExport.swaggerPath).toBeDefined();
});

When(
  "管理者が検索条件とスレッド除外・履歴内検索を指定してZIP出力を要求する",
  async ({ archiveExport }) => {
    const payload = {
      mode: "search",
      selection: [{ guildId: "1", nodeId: "11" }],
      includeThreads: false,
      condition: { type: "text", value: "学祭" },
      includeHistory: true,
    };
    let received: unknown;
    const app = await asAdministrator({
      exportArchive: async (input: unknown) => {
        received = input;
        return {
          kind: "stream" as const,
          output: (async function* () {
            yield Buffer.from("PK");
          })(),
        };
      },
    });
    try {
      const response = await app.inject({
        ...adminRequest,
        method: "POST",
        url: "/api/exports",
        headers: { ...adminRequest.headers, "x-casru-export": "1" },
        payload,
      });
      archiveExport.apiStatus = response.statusCode;
      expect(received).toEqual(payload);
    } finally {
      await app.close();
    }
  },
);

Then("検索ZIPの要求条件がそのまま出力処理に渡される", ({ archiveExport }) => {
  expect(archiveExport.apiStatus).toBe(200);
});

When("「{word}」の条件で通常検索と検索ZIPを要求する", async ({ archiveExport }, kind: string) => {
  const guilds = async () => {
    if (kind === "DB障害") throw Error("synthetic database failure");
    return [
      {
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
      },
    ];
  };
  const ports: SearchPorts = {
    guilds,
    pending: async () => false,
    posts: async () => [],
    index: {
      open: async () => "pit",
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
  const scope = { selection: [{ guildId: "1", nodeId: kind === "空範囲" ? "10" : "11" }] };
  const condition =
    kind === "不正条件" ? { type: "not-a-condition" } : { type: "text", value: "学祭" };
  const app = await asAdministrator({
    searchPosts: search.page,
    exportArchive: createExportService({ port, search }),
  });
  try {
    const list = await app.inject({
      ...adminRequest,
      method: "POST",
      headers: { ...adminRequest.headers, "x-casru-content": "1" },
      url: "/api/search",
      payload: { scope, condition },
    });
    const zip = await app.inject({
      ...adminRequest,
      method: "POST",
      url: "/api/exports",
      headers: { ...adminRequest.headers, "x-casru-export": "1" },
      payload: { mode: "search", ...scope, condition },
    });
    archiveExport.apiStatus = zip.statusCode;
    expect(zip.statusCode).toBe(list.statusCode);
    expect(zip.json()).toEqual(list.json());
    expect(zip.headers["content-type"]).toMatch(/^application\/json/);
    const responses = app.swagger().paths?.["/api/exports"]?.post?.responses as Record<
      string,
      { content: Record<string, unknown> }
    >;
    expect(Object.keys(responses[zip.statusCode]!.content)).toEqual(["application/json"]);
  } finally {
    await app.close();
  }
});

Then(
  "両方が{int}と同じ失敗理由を返し、ZIP出力の失敗はJSONと定義される",
  ({ archiveExport }, status: number) => {
    expect(archiveExport.apiStatus).toBe(status);
  },
);
