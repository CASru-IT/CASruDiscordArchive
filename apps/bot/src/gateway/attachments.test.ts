import { expect, it } from "vitest";
import { normalize } from "./normalize.js";

const message = { id: "42", guildId: "1", channelId: "2", content: "発表資料" };
it("添付を除いた編集と添付が省略された編集を区別する", () => {
  const info = { ...message, editedTimestamp: 4567 };
  expect(normalize("edit", { ...info, attachments: [] })).toHaveProperty("attachments", []);
  expect(normalize("edit", info)).not.toHaveProperty("attachments");
});

it("添付のURLや転送元の添付を公開せず、取得元の差し替えを拒む", async () => {
  const input = {
    ...message,
    createdTimestamp: 1000,
    author: { username: "テスト" },
    attachments: [
      { id: "52", name: "試験", size: 20, url: "https://example.invalid/attachments/1?ex=secret" },
    ],
    messageSnapshots: [{ attachments: [{ name: "元投稿の添付" }] }],
  };
  const event = normalize("create", input);
  if (event?.kind !== "create") throw Error("作成を期待");
  expect(JSON.stringify(event)).not.toMatch(/secret|元投稿|example.invalid/);
  expect(event.attachments).toHaveLength(1);
  await expect(event.attachments?.[0]?.open()).rejects.toThrow("取得先");
});
