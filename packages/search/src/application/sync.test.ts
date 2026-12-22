import { expect, it, vi } from "vitest";
import * as search from "../index.js";

const id = "1";
const job = { id, lease: "2026-04-01 01:02:03.123456+00", sequence: 9007199254740993n };
const snapshot: search.Snapshot = { id, erased: true };
function queue() {
  return {
    read: vi.fn(async (_id: string): Promise<search.Snapshot> => snapshot),
    complete: vi.fn(async (_sequence: bigint) => {}),
    retry: vi.fn(async (_job: search.Job) => {}),
  };
}
it("検索停止中の依頼を残し、復旧時に正本を読み直して該当の依頼だけ完了する", async () => {
  const source = queue();
  const write = vi
    .fn(async (_doc: search.SearchDocument, _seq: bigint) => {})
    .mockRejectedValueOnce(new Error("offline"));
  expect(await search.sync(job, source, write)).toBe("retry");
  expect(source.retry).toHaveBeenCalledWith(job, "write");
  expect(source.complete).not.toHaveBeenCalled();
  expect(await search.sync(job, source, write)).toBe("done");
  expect(source.read.mock.calls).toEqual([[id], [id]]);
  expect(write).toHaveBeenLastCalledWith(snapshot, job.sequence);
  expect(source.complete.mock.calls).toEqual([[job.sequence]]);
});
it("反映後に完了処理が失敗しても処理済みと報告しない", async () => {
  const source = queue();
  source.complete.mockRejectedValueOnce(new Error("db"));
  await expect(search.sync(job, source, async () => {})).rejects.toThrow("db");
  expect(source.retry).not.toHaveBeenCalled();
});
it("正本の取得エラーを消去と見なさない", async () => {
  const source = queue();
  source.read.mockRejectedValueOnce(new Error("db"));
  const write = vi.fn();
  expect(await search.sync(job, source, write)).toBe("retry");
  expect(write).not.toHaveBeenCalled();
  expect(source.retry).toHaveBeenCalledWith(job, "read");
});

it("不正な日時による投影失敗は本文を含めず依頼番号と処理段階で区別する", async () => {
  const source = queue();
  source.read.mockResolvedValueOnce({
    id,
    guildId: "2",
    channelId: "3",
    author: "4",
    createdAt: new Date(NaN),
    deletedAt: null,
    current: 1,
    versions: [{ revision: 1, content: "合成本文", at: new Date(0), files: [] }],
  });
  const write = vi.fn();
  expect(await search.sync(job, source, write)).toBe("retry");
  expect(write).not.toHaveBeenCalled();
  expect(source.retry.mock.calls).toEqual([[job, "project"]]);
});
