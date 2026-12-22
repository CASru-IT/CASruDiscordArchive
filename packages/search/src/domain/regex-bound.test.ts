import { describe, expect, it } from "vitest";
import * as regex from "./regex.js";

describe("正規表現の照合上限", () => {
  it("共有期限と計算予算の超過は専用エラーにする", () => {
    const b = regex.parse("a");
    expect(() => regex.test(b, "a", { deadline: 10, now: () => 10 })).toThrow(
      regex.RegexTimeoutError,
    );
    expect(() => regex.test(b, "a", { budget: 0 })).toThrow(regex.RegexTimeoutError);
  });
  it("全Unicodeを否定する空集合を候補に変換し、空文字を含め一致させない", () => {
    const b = regex.parse(`[^\u0000-\u{10ffff}]`);
    expect(() => regex.query(b)).not.toThrow();
    expect(regex.test(b, "")).toBe(false);
    expect(regex.test(b, "😀")).toBe(false);
    expect(regex.test(regex.parse(`[^\u0000-\u{10ffff}]?`), "")).toBe(true);
  });
});

describe("NFA展開の上限", () => {
  const nested = (depth: number) => `${"(".repeat(depth)}a${")+".repeat(depth)}`;
  it("短い深い入れ子を展開前に拒否し、構築APIでも専用エラーにする", () => {
    const b = regex.parse(nested(12));
    expect(regex.positions(b[0]!.node)).toBe(1);
    expect(regex.states(b, 256)).toBe(Infinity);
    expect(() => regex.nfa(b)).toThrow(regex.NfaLimitError);
  });
  it("上限内の入れ子とUnicode、空文字の照合を維持する", () => {
    expect(regex.states(regex.parse(nested(3)), 256)).toBeLessThanOrEqual(256);
    expect(regex.test(regex.parse("((😀?)+)+"), "")).toBe(true);
    expect(regex.test(regex.parse("((😀?)+)+"), "😀")).toBe(true);
  });
});

describe("検証と正本照合のNFA構築量", () => {
  it("グループ化後だけ上限内の式も検証で拒否する", () => {
    const b = regex.parse("((((((((a)+)+)+)+)+)+)+)+|((((((((a{0})+)+)+)+)+)+)+)+a{124}");
    expect(b.reduce((sum, branch) => sum + regex.positions(branch.node), 0)).toBe(126);
    expect(regex.nfa(regex.groups(b)).size).toBe(4091);
    expect(() => regex.nfa(b)).toThrow(regex.NfaLimitError);
    expect(regex.states(b, 256)).toBe(Infinity);
  });
});
