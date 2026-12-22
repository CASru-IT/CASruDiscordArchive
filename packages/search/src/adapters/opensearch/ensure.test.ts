import { afterEach, expect, it, vi } from "vitest";
import { ensureIndex } from "./index.js";
import { definition } from "./mapping.js";

afterEach(() => {
  vi.unstubAllGlobals();
});
function prepare(acknowledged: boolean, mappings: unknown) {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ acknowledged }))
      .mockResolvedValueOnce(Response.json({ posts: { mappings } })),
  );
  return ensureIndex("http://search:9200", "posts");
}
it("作成成功でも実際のマッピングが異なれば書き込みを始めない", async () => {
  await expect(prepare(true, {})).rejects.toThrow();
});
it("作成結果が不明でも既存のマッピングが一致すれば利用する", async () => {
  await expect(prepare(false, definition.mappings)).resolves.toBeUndefined();
});
