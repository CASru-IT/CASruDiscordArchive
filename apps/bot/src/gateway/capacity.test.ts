import { expect, it } from "vitest";
import { acceptLive } from "./capacity.js";

it("全停止中は新着と編集を止め、削除通知は通す", () => {
  expect(acceptLive("stop", "create")).toBe(false);
  expect(acceptLive("stop", "edit")).toBe(false);
  expect(acceptLive("stop", "delete")).toBe(true);
  expect(acceptLive("text", "edit")).toBe(true);
});
