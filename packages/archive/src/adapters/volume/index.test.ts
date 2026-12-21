import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { expect, it } from "vitest";
import { copyFile } from "../../application/transfer.js";
import { volume } from "./index.js";

it("サイズ不一致や転送中断で部分ファイルを公開せず、名前を保存パスに使わない", async () => {
  const dir = await mkdtemp(join(tmpdir(), "casru-"));
  try {
    const storage = volume(dir);
    const key = randomUUID();
    async function* bytes() {
      yield Buffer.from("abc");
      yield Buffer.from("de");
    }
    await expect(storage.write("../escape", bytes(), 5)).rejects.toThrow();
    for (const wrong of [4, 6]) await expect(storage.write(key, bytes(), wrong)).rejects.toThrow();
    expect(await readdir(dir)).toEqual([]);
    const transfer = {
      messageId: "1",
      key,
      file: { id: "2", name: "../資料", size: 5, open: async () => bytes() },
    };
    const full = async () => {
      throw Object.assign(Error(), { code: "ENOSPC" });
    };
    expect(await copyFile({ ...storage, write: full }, transfer)).toBe("full");
    expect(await copyFile(storage, transfer)).toBe("saved");
    await expect(storage.write(key, bytes(), 5)).rejects.toThrow();
    expect((await buffer(await storage.read(key))).toString()).toBe("abcde");
    await storage.remove(key);
    await storage.remove(key);
    expect(await readdir(dir)).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
