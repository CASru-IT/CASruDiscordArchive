import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { impact } from "./impact.ts";
import { classify, verifyFiles } from "./standalone.ts";
import { planned } from "./suite.ts";

it("新規の独立したディレクトリは事前登録せず関連するファイルだけを検査する", () => {
  const sample = new Map([
    [".dockerignore", "**\n!apps/*/src/**/*.ts\n!images/**/*.json"],
    ["apps/web/src/main.ts", 'import data from "../../../assets/meta.json";'],
    ["package.json", '{"scripts":{"run":"bash jobs/launch.sh"}}'],
    ["tools/build.ts", 'readFileSync("payload/"+name)'],
    ["new-kit/start.sh", "echo hello"],
    ["new-kit/note.md", "# Example"],
    ["new-kit/sample.json", "{}"],
    ["assets/meta.json", "{}"],
    ["images/example.json", "{}"],
    ["jobs/launch.sh", "exit"],
    ["payload/a.json", "{}"],
    ["tools/read.ts", 'readFileSync(join(root, "library", name))'],
    ["library/a.json", "{}"],
    ["new-kit/raw.unknown", ""],
  ]);
  const choose = (files: string[]) => classify(files, [...sample.keys()], (p) => sample.get(p));
  const simple = ["new-kit/start.sh", "new-kit/note.md", "new-kit/sample.json"];
  expect(choose(simple).direct).toEqual(simple);
  const web = "apps/web/src/main.ts";
  const mixed = choose([...simple, web]);
  expect(mixed.rest).toEqual([web]);
  expect(planned(impact(mixed.rest))).toContain("ui-1/3");
  for (const p of [
    "assets/meta.json",
    "images/example.json",
    "jobs/launch.sh",
    "payload/a.json",
    "library/a.json",
    "new-kit/raw.unknown",
    "apps/web/src/new.ts",
    ".github/workflows/pr.yml",
    "unknown.cfg",
  ])
    expect(choose([p]).direct, p).toEqual([]);
});
it("導入ファイルは直接検査し、破損したデータとシェルを拒否する", () => {
  const paths = ["install/mac.sh", "install/windows.ps1", "install/v0.1.0/compose.json"];
  expect(classify(paths, paths, (p) => (p === ".dockerignore" ? "**" : "")).direct).toEqual(paths);
  const dir = mkdtempSync(join(tmpdir(), "ci-files-"));
  try {
    for (const [file, body] of [
      ["bad.json", "{"],
      ["bad.sh", "if then"],
    ] as const) {
      const path = join(dir, file);
      writeFileSync(path, body);
      expect(() => verifyFiles([path])).toThrow();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
