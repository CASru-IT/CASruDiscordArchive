import { expect, it } from "vitest";
import { selectLocation } from "./selection";

const first = {
  id: "1",
  nodes: [
    { id: "10", kind: "category" },
    { id: "11", kind: "channel" },
  ],
};
const second = {
  id: "2",
  nodes: [
    { id: "21", kind: "channel" },
    { id: "22", kind: "thread" },
  ],
};
it("先頭が空でもチャンネルのあるサーバーへ移動できる", () => {
  const empty = { id: "3", nodes: [] };
  expect(selectLocation([empty, second], "").guild).toEqual(second);
  expect(selectLocation([empty, second], "3/").guild).toEqual(empty);
});
it("再読込後はURLのサーバーとチャンネルへ戻る", () => {
  expect(selectLocation([first, second], "2/22")).toEqual({ guild: second, node: second.nodes[1] });
});
it("無効な指定で別サーバーの同じIDを参照しない", () => {
  expect(selectLocation([first, second], "1/22")).toEqual({ guild: first, node: first.nodes[1] });
  expect(selectLocation([first, second], "9/22")).toEqual({ guild: first, node: first.nodes[1] });
  expect(selectLocation([], "")).toEqual({ guild: undefined, node: undefined });
});
