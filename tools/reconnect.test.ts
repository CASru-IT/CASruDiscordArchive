import { afterEach, expect, it, vi } from "vitest";
import { connect } from "../packages/db/src/index.ts";

vi.mock("node:fs", () => ({ readFileSync: () => "synthetic" }));
afterEach(() => {
  vi.restoreAllMocks();
});

// The driver asks for this delay before each new attempt. Nothing connects until a query runs.
function delay(retries: number) {
  const { backoff } = connect().sql.options as unknown as {
    backoff: number | ((retries: number) => number);
  };
  return typeof backoff === "function" ? backoff(retries) : backoff;
}

it.each([0, 0.5, 1 - Number.EPSILON])(
  "接続に失敗し続けても、次に試すまでの待ちは0秒より長く1秒を超えない（乱数 %f）",
  (random) => {
    vi.spyOn(Math, "random").mockReturnValue(random);
    for (let retries = 1; retries <= 1000; retries++) {
      expect(delay(retries)).toBeGreaterThan(0);
      expect(delay(retries)).toBeLessThanOrEqual(1);
    }
  },
);

it("待ちは失敗を重ねると延び、長く止まっていた複数の接続は同時に試さない", () => {
  const random = vi.spyOn(Math, "random").mockReturnValue(0);
  expect(delay(1)).toBeLessThan(delay(3));
  expect(delay(3)).toBeLessThan(delay(10));
  const earliest = delay(10);
  random.mockReturnValue(0.9);
  expect(delay(10)).toBeGreaterThan(earliest);
});
