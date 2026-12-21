import { expect, it } from "vitest";
import { crossfadeLayers, mixLabels } from "./CrossfadeText";

it("切り替わらない文字には新しい演出を作らない", () => {
  const layers = ["議事録"];
  expect(crossfadeLayers(layers, "議事録")).toBe(layers);
});

it("切り替え中の再選択では同じ文字を重ねず最後に選んだものが手前になる", () => {
  const layers = crossfadeLayers(["議事録"], "運営相談");
  expect(layers).toEqual(["議事録", "運営相談"]);
  expect(crossfadeLayers(layers, "議事録")).toEqual(["運営相談", "議事録"]);
});

it("中断時の濃さを引き継ぎ、さらに別の表示に変えても濃さの合計が落ちない", () => {
  const start = new Map([["議事録", 1]]);
  const first = mixLabels(start, "運営相談", 0.5);
  const second = mixLabels(first, "デザイン", 0.5);
  expect([...second.values()]).toEqual([0.25, 0.25, 0.5]);
  const back = mixLabels(second, "議事録", 0.5);
  expect([...back.values()]).toEqual([0.625, 0.125, 0.25]);
});
