import { expect, it } from "vitest";
import { suite } from "./suite.ts";

it("ローカルの一括検証ではUIを分割せず全工程を有効にする", () => {
  expect(suite(undefined)).toEqual({
    check: true,
    ui: true,
    integration: true,
    verify: true,
    shard: [],
  });
});
it("専用ランナーでは担当分だけを実行する", () => {
  expect(suite("check")).toEqual({
    check: true,
    ui: false,
    integration: false,
    verify: false,
    shard: [],
  });
  expect(suite("dev-verify")).toEqual({
    check: false,
    ui: false,
    integration: false,
    verify: true,
    shard: [],
  });
  expect(suite("integration")).toEqual({
    check: false,
    ui: false,
    integration: true,
    verify: false,
    shard: [],
  });
  expect(suite("integration-2/2")).toEqual({
    check: false,
    ui: false,
    integration: true,
    verify: false,
    shard: ["--shard=2/2"],
  });
  expect(suite("ui-2/3")).toEqual({
    check: false,
    ui: true,
    integration: false,
    verify: false,
    shard: ["--shard=2/3"],
  });
});
it("未知の検査を空の成功にしない", () => {
  for (const name of ["", "other", "ui-0/3", "ui-4/3", "ui-1/0", "integration-3/2", "check-1/2"])
    expect(() => suite(name)).toThrow();
});
