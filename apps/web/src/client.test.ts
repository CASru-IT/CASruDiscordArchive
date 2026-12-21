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
    expect.objectContaining({ method, headers: { "x-casru": "1" } }),
  );
});
it("他の管理者が削除した記録を通信エラーと区別する", () => {
  expect(new ApiError(404).message).toContain("見つかりません");
});
