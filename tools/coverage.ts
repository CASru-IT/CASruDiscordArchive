import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import type { Pack } from "./coverage-pack.ts";
import { changedLines, gherkinSuites, summarize } from "./coverage-report.ts";

const raw = resolve("coverage/raw");
const packs = resolve("coverage/packs");
const [command, target, ...suites] = process.argv.slice(2);
if (command === "pack" && target) {
  if (!existsSync(raw)) console.log("この担当では計測していません");
  else {
    const { pack } = await import("./coverage-pack.ts");
    // Containers build the same tree under /app.
    const container = target === "check" ? undefined : "/app";
    const result = pack(raw, target, ["/app", process.cwd()], container);
    mkdirSync(packs, { recursive: true });
    writeFileSync(resolve(packs, `${target.replace("/", "-")}.json`), JSON.stringify(result));
    console.log(
      `${target}: ${result.records}件の記録、${Object.keys(result.files).length}ファイル`,
    );
  }
} else if (command === "report") {
  const names = existsSync(packs) ? readdirSync(packs).filter((n) => n.endsWith(".json")) : [];
  const read = (path: string) => readFileSync(path, "utf8");
  const diff = execFileSync("git", ["diff", "--no-renames", "-U0", target ?? "HEAD^1", "HEAD"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const text = summarize(
    names.map((name) => JSON.parse(read(resolve(packs, name))) as Pack),
    suites.length ? suites : gherkinSuites,
    changedLines(diff),
    read,
  );
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
} else throw Error("node tools/coverage.ts pack <担当名> または report [比較元] [担当名...]");
