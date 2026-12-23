import { expect, it } from "vitest";
import { missed } from "./gap.js";

const last = new Date("2026-01-01T00:00:00.000Z");
const after = (ms: number) => new Date(last.getTime() + ms);

it("記録が続いていれば9秒ちょうどまで区間にせず、1ミリ秒でも超えたら区間にする", () => {
  expect(missed(last, after(3000), false)).toBeUndefined();
  expect(missed(last, after(9000), false)).toBeUndefined();
  expect(missed(last, after(9001), false)).toEqual({ from: last, to: after(9001) });
});
it("記録の失敗や再起動の後は、短くても長くても最後の記録から復帰までを区間にする", () => {
  for (const ms of [1, 9000, 60000, 86400000])
    expect(missed(last, after(ms), true)).toEqual({ from: last, to: after(ms) });
});
it("初回と、時計が進んでいないか戻ったときは区間にしない", () => {
  expect(missed(undefined, last, true)).toBeUndefined();
  for (const ms of [0, -1, -60000]) expect(missed(last, after(ms), true)).toBeUndefined();
});

it("通信断を検知するまでDBの記録が進んでも、最後の応答から復帰までを含める", () => {
  const beforeDetection = after(84000);
  const restored = after(90000);
  expect(missed(beforeDetection, restored, false, last)).toBeUndefined();
  expect(missed(beforeDetection, restored, true, last)).toEqual({ from: last, to: restored });
  expect(missed(beforeDetection, after(95000), false, last)?.from).toEqual(last);
  expect(missed(beforeDetection, restored, true, after(87000))?.from).toEqual(beforeDetection);
});
