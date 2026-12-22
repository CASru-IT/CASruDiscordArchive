import type { Database } from "@casru/db";
import { afterEach, expect, it, vi } from "vitest";
import { beginRebuild } from "./rebuild.ts";

const catalog = vi.hoisted(() => ({ reserve: vi.fn(), abandon: vi.fn(), prepared: vi.fn() }));
vi.mock("@casru/archive/postgres", () => ({ indexCatalog: () => catalog }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});
const db = {} as Database;
it.each([404, 200, 503])("構築先の応答が %i の場合の進捗管理", async (status) => {
  const existing = { name: "building", initialized: true };
  catalog.reserve
    .mockResolvedValueOnce(existing)
    .mockResolvedValueOnce({ name: "next", initialized: true });
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ building: { mappings: {} } }, { status }))
    .mockRejectedValueOnce(Error("replacement"));
  vi.stubGlobal("fetch", request);
  await expect(beginRebuild(db, "http://search:9200")).rejects.toThrow();
  if (status === 503) {
    expect(catalog.abandon).not.toHaveBeenCalled();
    expect(catalog.reserve).toHaveBeenCalledOnce();
  } else {
    expect(catalog.abandon).toHaveBeenCalledWith("building");
    expect(catalog.reserve).toHaveBeenCalledTimes(2);
  }
});
