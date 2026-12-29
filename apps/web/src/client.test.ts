import { afterEach, expect, it, vi } from "vitest";
import { ApiError, api } from "./client";

afterEach(() => vi.unstubAllGlobals());

it.each([
  ["normal", "DELETE", ""],
  ["prevent", "POST", "/erasure"],
] as const)("削除方法 %s に対応するAPIだけを呼び出す", async (mode, method, suffix) => {
  const request = vi
    .fn()
    .mockResolvedValue(Response.json({ blocked: mode === "prevent", pending: 0 }));
  vi.stubGlobal("fetch", request);
  const client: Partial<
    typeof api & {
      erase: (
        guild: string,
        channel: string,
        message: string,
        mode: "normal" | "prevent",
      ) => Promise<unknown>;
    }
  > = api;
  expect(client.erase).toBeTypeOf("function");
  await client.erase?.("1", "111", "300", mode);
  expect(request).toHaveBeenCalledExactlyOnceWith(
    `/api/guilds/1/channels/111/messages/300${suffix}`,
    expect.objectContaining({ method, headers: { "x-casru": "1", "x-casru-execute": "1" } }),
  );
});
it("他の管理者が削除した記録を通信エラーと区別する", () => {
  expect(new ApiError(404).message).toContain("見つかりません");
});
it.each([
  ["履歴", () => api.history("1", "111", "300")],
  ["削除", () => api.erase("1", "111", "300", "normal")],
] as const)("%sで対象がない場合と一時的な障害を区別する", async (_, fetchRecord) => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", request);
  await expect(fetchRecord()).resolves.toBeNull();
  await expect(fetchRecord()).rejects.toMatchObject({ status: 503 });
});
it.each([-1, 0.5, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity])(
  "無効な添付サイズ %s は通信せずに拒否する",
  async (maxBytes) => {
    const send = vi.fn().mockResolvedValue(Response.json({}));
    vi.stubGlobal("fetch", send);
    await expect(api.setPolicy({ maxBytes, excludedExtensions: [] })).rejects.toThrow(RangeError);
    expect(send).not.toHaveBeenCalled();
  },
);
it.each([null, 0, Number.MAX_SAFE_INTEGER])(
  "有効な添付サイズ %s は変更せず一度だけ送る",
  async (maxBytes) => {
    const policy = { maxBytes, excludedExtensions: [] };
    const send = vi.fn().mockResolvedValue(Response.json(policy));
    vi.stubGlobal("fetch", send);
    await expect(api.setPolicy(policy)).resolves.toEqual(policy);
    expect(send).toHaveBeenCalledExactlyOnceWith(
      "/api/attachment-policy",
      expect.objectContaining({ method: "PUT", body: JSON.stringify(policy) }),
    );
  },
);
