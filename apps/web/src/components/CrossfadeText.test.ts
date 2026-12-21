import { expect, it } from "vitest";
import { crossfadeLayers } from "./CrossfadeText";

it("切り替わらない文字には新しい演出を作らない", () => {
  const layers = ["議事録"];
  expect(crossfadeLayers(layers, "議事録")).toBe(layers);
});

it("切り替え中の再選択では同じ文字を重ねず最後に選んだものが手前になる", () => {
  const layers = crossfadeLayers(["議事録"], "運営相談");
  expect(layers).toEqual(["議事録", "運営相談"]);
  expect(crossfadeLayers(layers, "議事録")).toEqual(["運営相談", "議事録"]);
});
