import { PermissionFlagsBits as flags } from "discord.js";
import { expect, it } from "vitest";
import { discordHistory, type Lookup } from "./discord.js";

const key = { guildId: "1", channelId: "111" };
const base = flags.ViewChannel | flags.ReadMessageHistory;
function make(get: Lookup["get"], permissions = base, wait: Lookup["wait"] = async () => {}) {
  return discordHistory({ get, permissions: () => permissions, intent: true, wait });
}
const thread = (id: string) => ({
  id,
  parent_id: "111",
  name: "合成",
  thread_metadata: { archive_timestamp: "2021-09-01T00:00:00Z" },
});
it.each([true, false])(
  "アクティブ・公開と権限内の非公開のページを重複なく列挙する（管理可能 %s）",
  async (manager) => {
    const paths: string[] = [];
    const source = make(
      async (path, params) => {
        const before = params?.get("before");
        paths.push(path);
        if (path.includes("active"))
          return { threads: [thread("201"), { ...thread("300"), parent_id: "999" }] };
        if (path.endsWith("public")) {
          if (before) {
            expect(before).toBe("2021-09-01T00:00:00Z");
            return { threads: [thread("198")], has_more: false };
          }
          return { threads: [thread("201"), thread("200")], has_more: true };
        }
        if (before) {
          expect(before).toBe(manager ? "2021-09-01T00:00:00Z" : "197");
          return { threads: [thread("196")], has_more: false };
        }
        return { threads: [thread("197")], has_more: true };
      },
      manager ? base | flags.ManageThreads : base,
    );
    expect((await source.threads(key)).map((t) => t.id).sort()).toEqual([
      "196",
      "197",
      "198",
      "200",
      "201",
    ]);
    expect(paths.filter((p) => p.endsWith("private"))).toEqual(
      Array(2).fill(
        manager
          ? "/channels/111/threads/archived/private"
          : "/channels/111/users/@me/threads/archived/private",
      ),
    );
  },
);
it("履歴権限がなければ空の履歴として処理しない", async () => {
  const denied = make(async () => {
    throw Error("unexpected call");
  }, flags.ViewChannel);
  expect(denied.readable(key)).toBe(false);
  await expect(denied.page(key, "500")).rejects.toThrow(/権限/);
});
it("429の待機秒数に従い同一ページを再試行し編集と添付と参照を保持する", async () => {
  const calls: string[] = [];
  const source = make(
    async (path, params) => {
      calls.push([path, params?.get("before"), params?.get("limit")].join(":"));
      if (calls.length === 1) throw { status: 429, retry_after: 0.375 };
      return [
        {
          id: "499",
          channel_id: "111",
          content: "内容",
          author: { username: "合成" },
          timestamp: "2015-01-01T00:00:00.000Z",
          edited_timestamp: "2026-02-01T00:00:00.000Z",
          message_reference: { message_id: "498" },
          attachments: [
            {
              id: "97",
              filename: "test.txt",
              size: 4,
              url: "https://cdn.discordapp.com/attachments/111/97/test.txt",
            },
          ],
        },
      ];
    },
    base,
    async (ms) => {
      calls.push(String(ms));
    },
  );
  const path = "/channels/111/messages:500:100";
  expect(await source.page(key, "500")).toMatchObject([
    {
      kind: "create",
      id: "499",
      guildId: "1",
      channelId: "111",
      content: "内容",
      author: "合成",
      editedAt: "2026-02-01T00:00:00.000Z",
      reference: { id: "498", kind: "reply" },
      attachments: [{ name: "test.txt", size: 4 }],
    },
  ]);
  expect(calls).toEqual([path, "375", path]);
});
it("IDの異なる取得元のデータを混ぜない", async () => {
  const source = make(async () => [
    {
      id: "10",
      channel_id: "112",
      content: "別の場所",
      timestamp: "2015-01-01T00:00:00.000Z",
      author: { username: "合成" },
      attachments: [],
    },
  ]);
  await expect(source.page(key, "11")).rejects.toThrow();
});
