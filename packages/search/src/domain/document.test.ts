import { expect, it } from "vitest";
import { project } from "../index.js";

const at = new Date("2026-01-01T00:00:00Z");
const file = { id: "7", name: "a.png", size: 10, key: "private", status: "stored" };
const message = {
  id: "1",
  guildId: "2",
  channelId: "3",
  author: "4",
  createdAt: at,
  deletedAt: new Date(3000000000000),
  current: 2,
  versions: [
    { revision: 1, at, content: "初版", files: [file] },
    { revision: 2, at: new Date(at.getTime() + 1), content: "編集", files: [] },
  ],
};
it("Discord削除後も投稿者、日時と各版を残し、保存先と転送状態を除く", () => {
  expect(project(message)).toEqual({
    ...message,
    createdAt: at.toISOString(),
    deletedAt: message.deletedAt.toISOString(),
    erased: false,
    versions: [
      {
        revision: 1,
        at: at.toISOString(),
        content: "初版",
        files: [{ id: "7", name: "a.png", size: 10 }],
      },
      { revision: 2, at: new Date(at.getTime() + 1).toISOString(), content: "編集", files: [] },
    ],
  });
});
it("管理者が消去した投稿には識別子と消去状態だけを残す", () => {
  expect(project({ id: "1", erased: true })).toEqual({ id: "1", erased: true });
});
