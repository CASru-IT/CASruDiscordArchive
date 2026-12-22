import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect } from "@playwright/test";
import { parse } from "yaml";
import { Then } from "../fixtures.ts";

const directory = "packages/search";
const name = "@casru/search";

Then("pnpm が検索パッケージをワークスペースの一員として認識する", () => {
  const members = JSON.parse(
    execFileSync("pnpm", ["-r", "list", "--depth", "-1", "--json"], { encoding: "utf8" }),
  );
  expect(members).toContainEqual(expect.objectContaining({ name, path: resolve(directory) }));
});
Then("コンテナと共通のロックファイルに検索パッケージの依存が登録されている", () => {
  const lock = parse(readFileSync("pnpm-lock.yaml", "utf8"));
  expect(lock.importers[directory]).toBeDefined();
});
Then("検索パッケージの公開入口から投影関数と型定義を利用できる", () => {
  execFileSync("pnpm", ["--filter", name, "build"]);
  const entry = JSON.parse(readFileSync(resolve(directory, "package.json"), "utf8")).exports["."];
  const types = readFileSync(resolve(directory, entry.replace(/\.js$/, ".d.ts")), "utf8");
  expect(types).toContain("Snapshot");
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import {project} from "${name}"; if(typeof project!=="function")process.exit(1)`,
    ],
    { cwd: directory },
  );
});
