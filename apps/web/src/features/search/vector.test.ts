import { expect, it, vi } from "vitest";
import { buildSearchCriteria, searchGateway } from "./gateway";
import { createSearchNavigation } from "./navigation";

const request = (text: string) => ({
  draft: {
    query: text,
    mode: "plain" as const,
    history: true,
    includeThreads: true,
    roots: [{ guildId: "1", nodeId: "11" }],
  },
  places: [{ guildId: "1", channelId: "11" }],
  cursor: null,
});
it("検索式の検索語・絞り込み・表示順をそろえ、履歴の条件は通常検索にだけ渡す", () => {
  const text = 'semantic:"学祭 の予算" from:佐藤 limit:50 sort:newest';
  const criteria = buildSearchCriteria(request(text));
  expect(criteria).toMatchObject({
    vector: { kind: "conversation", text: "学祭 の予算", limit: 50, order: "newest" },
    includeHistory: false,
    condition: { type: "author", value: "佐藤" },
  });
  const image = text.replace("semantic:", "image:");
  expect(buildSearchCriteria(request(image))).toEqual({
    ...criteria,
    vector: { kind: "image", text: "学祭 の予算", limit: 50, order: "newest" },
  });
  expect(buildSearchCriteria(request('"学祭 の予算" from:佐藤'))).toMatchObject({
    includeHistory: true,
    condition: { type: "and" },
  });
  expect(buildSearchCriteria(request('image:"空"'))).toMatchObject({ condition: null });
  for (const bad of [
    'image:""',
    "semantic:a image:b",
    "image:a limit:101",
    "semantic:a sort:bad",
    "(image:a OR b)",
  ])
    expect(() => buildSearchCriteria(request(bad))).toThrow();
});
it("同じ投稿の画像を両方残し元投稿に戻り、消去でどちらも取り除く", async () => {
  const hit = {
    id: "9",
    author: "合成",
    content: "青",
    createdAt: "2020-04-01T00:00:00Z",
    deletedAt: null,
    edited: false,
    guildId: "1",
    channelId: "11",
    files: [
      { id: "1", name: "a.png", size: 1 },
      { id: "2", name: "b.png", size: 1 },
    ],
  };
  const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
    Response.json({
      ok: true,
      hits: [hit],
      groups: ["1", "2"].map((id) => ({
        id: "unit" + id,
        attachmentId: id,
        messageIds: ["9"],
        matchedIds: ["9"],
        replyIds: [],
      })),
      nextCursor: null,
      indexPending: false,
    }),
  );
  try {
    const nav = createSearchNavigation({
      guilds: [
        {
          id: "1",
          name: "A",
          enabledSince: null,
          nodes: [
            {
              id: "11",
              name: "一般",
              parentId: null,
              kind: "channel",
              rule: "inherit",
              accessible: true,
            },
          ],
        },
      ],
      current: { guildId: "1", nodeId: "11" },
      gateway: { search: searchGateway },
    });
    nav.updateDraft(request("image:海").draft);
    await nav.submit();
    expect(nav.snapshot().result).toMatchObject({ hits: [{ id: "unit1" }, { id: "unit2" }] });
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toMatchObject({
      vector: { kind: "image", text: "海" },
    });
    expect(nav.openHit("unit2", 125)).toMatchObject({ messageId: "9" });
    expect(nav.returnToResults()).toEqual({ focusedHitId: "unit2", scrollTop: 125 });
    nav.removeMessage("9");
    expect(nav.snapshot().result).toMatchObject({ hits: [] });
  } finally {
    fetcher.mockRestore();
  }
});

it("引用内の指定を本文として扱い、通常検索でも条件に変えない", () => {
  expect(buildSearchCriteria(request('image:"hello limit:90" limit:15')).vector).toMatchObject({
    text: "hello limit:90",
    limit: 15,
  });
  expect(buildSearchCriteria(request('"from:佐藤"')).condition).toEqual({
    type: "text",
    value: "from:佐藤",
  });
});
