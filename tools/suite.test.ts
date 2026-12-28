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
    shard: [expect.any(String)],
  });
  expect(suite("ui-2/3")).toEqual({
    check: false,
    ui: true,
    integration: false,
    verify: false,
    shard: [expect.any(String)],
  });
});
it("実測で重い検索を分け、新規ファイルを含めて各担当に一度ずつ割り当てる", () => {
  function owner(project: string, files: string[], count: number) {
    return files.map((file) =>
      Array.from({ length: count }, (_, i) => i + 1).filter((i) => {
        const [pattern] = suite(`${project}-${i}/${count}`).shard;
        return (
          pattern &&
          new RegExp(pattern).test(`/work/.features-gen/features/${file}.feature.spec.js`)
        );
      }),
    );
  }
  expect(owner("ui", ["web/export-search", "web/search", "web/export", "new/search"], 3)).toEqual([
    [1],
    [2],
    [3],
    [3],
  ]);
  expect(
    owner("integration", ["search/delivery", "search/switch", "backfill/capture", "new/test"], 2),
  ).toEqual([[1], [2], [2], [1]]);
});
it("未知の検査を空の成功にしない", () => {
  for (const name of [
    "",
    "other",
    "ui-1/4",
    "integration-1/3",
    "ui-0/3",
    "ui-4/3",
    "ui-1/0",
    "integration-3/2",
    "check-1/2",
  ])
    expect(() => suite(name)).toThrow();
});
it("長い画面とDBのシナリオを担当に分け、待ち時間を偏らせない", () => {
  const matches = (name: string, file: string) =>
    new RegExp(suite(name).shard[0] ?? "").test(
      `/work/.features-gen/features/${file}.feature.spec.js`,
    );
  for (const file of ["web/export-search", "web/live", "web/dialogs"])
    expect(matches("ui-1/3", file), file).toBe(true);
  for (const file of ["web/search", "web/motion"]) expect(matches("ui-2/3", file), file).toBe(true);
  for (const file of ["web/live", "web/dialogs", "web/motion"])
    expect(matches("ui-3/3", file), file).toBe(false);
  expect(matches("integration-2/2", "archive/erasure")).toBe(true);
  expect(matches("integration-1/2", "archive/erasure")).toBe(false);
});
