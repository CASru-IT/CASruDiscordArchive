import { expect, it, vi } from "vitest";
import * as search from "../index.js";

it("照合中に接続が切れた場合は再開できるよう公開も破棄もしない", async () => {
  const finish = vi.fn();
  await expect(
    search.rebuild({
      enqueue: async () => false,
      ids: async () => ["1"],
      read: async (id: string) => ({ id, erased: true as const }),
      documents: async () => {
        throw Error("offline");
      },
      count: async () => 0,
      finish,
    }),
  ).rejects.toThrow("offline");
  expect(finish).not.toHaveBeenCalled();
});
