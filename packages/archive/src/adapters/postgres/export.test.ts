import { expect, it } from "vitest";
import * as postgres from "./index.js";

it("出力開始時の対象範囲を確保する公開入口がある", () => {
  expect((postgres as Record<string, unknown>).prepareExportGuard).toEqual(expect.any(Function));
});
