import { expect, it } from "vitest";
import { active, cookieName, trustedRequest } from "./session.js";

it("同じブラウザーで2つの開発環境にログインできる", () => {
  expect(cookieName("127.0.0.1:4100")).not.toBe(cookieName("127.0.0.1:4101"));
});
it("ループバックかつ同一オリジンの変更要求に限定する", () => {
  expect(trustedRequest("127.0.0.1:4100", "http://127.0.0.1:4100", "1")).toBe(true);
  expect(trustedRequest("localhost:4100", "http://localhost:9000", "1")).toBe(false);
  expect(trustedRequest("localhost.attacker", "http://localhost.attacker", "1")).toBe(false);
  expect(trustedRequest("localhost", undefined, undefined)).toBe(false);
});
it("失効済みおよび期限に達したセッションを拒否する", () => {
  expect(active(undefined, 100)).toBe(false);
  expect(active(new Date(100), 100)).toBe(false);
  expect(active(new Date(101), 100)).toBe(true);
});
