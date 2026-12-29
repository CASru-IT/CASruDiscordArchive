// Turns the coverage of each feature's containers into "which function did which feature run".
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inScope } from "./coverage-report.ts";
import { type Change, type Code, digest, hunks, type Records } from "./reach.ts";
import { planned } from "./suite.ts";

type Script = {
  url: string;
  functions: {
    functionName: string;
    ranges: { startOffset: number; endOffset: number; count: number }[];
  }[];
};
type Cached = { lineLengths: number[]; data: object | null };
type Raw = { result: Script[]; "source-map-cache"?: Record<string, Cached> };

const sorted = (values: Iterable<string>) => [...new Set(values)].sort();

export function merge(parts: Records[]): Records {
  const files: Records["files"] = {};
  const stale = new Set<string>();
  for (const part of parts)
    for (const [path, file] of Object.entries(part.files)) {
      const known = files[path];
      if (stale.has(path)) continue;
      if (known && known.hash !== file.hash) {
        stale.add(path);
        delete files[path];
        continue;
      }
      const functions = new Map<string, Code>();
      for (const [start, end, features] of [...(known?.functions ?? []), ...file.functions]) {
        const key = `${start}-${end}`;
        const before = functions.get(key)?.[2] ?? [];
        functions.set(key, [start, end, sorted([...before, ...features])]);
      }
      files[path] = {
        hash: file.hash,
        loaded: sorted([...(known?.loaded ?? []), ...file.loaded]),
        functions: [...functions.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]),
      };
    }
  return {
    features: sorted(parts.flatMap((part) => part.features)),
    incomplete: sorted(parts.flatMap((part) => part.incomplete)),
    files,
  };
}

/** Jobs that run scenarios but left no part. Their features would look as if they ran nothing. */
export const absent = (names: string[]) =>
  planned("all").filter(
    (job) => /^(ui|integration)-/.test(job) && !names.includes(`${job.replace("/", "-")}.json`),
  );

// A container's record outside every feature folder would make its functions look unused.
function stray(raw: string, roots: string[]) {
  return (existsSync(raw) ? readdirSync(raw) : []).some((name) => {
    if (name === "failed" || name.startsWith("killed-")) return true;
    if (!/^coverage-.*\.json$/.test(name)) return false;
    const { result } = JSON.parse(readFileSync(join(raw, name), "utf8")) as Raw;
    return result.some((s) => roots.some((root) => s.url.startsWith(`file://${root}/`)));
  });
}

/** Reads raw/by/<feature>/, one folder per feature file. `roots` are where the tree was built. */
export function collect(raw: string, roots: string[], read: (path: string) => string): Records {
  // Loaded here so that merging needs no install.
  const { TraceMap, originalPositionFor } = createRequire(import.meta.url)(
    "@jridgewell/trace-mapping",
  ) as typeof import("@jridgewell/trace-mapping");
  if (stray(raw, roots)) throw Error("feature に分けられないコンテナの記録があります");
  const by = join(raw, "by");
  const parts: Records[] = [];
  for (const slug of existsSync(by) ? readdirSync(by) : []) {
    const feature = `features/${slug.replaceAll("__", "/")}.feature`;
    const names = readdirSync(join(by, slug));
    const records = names.filter((name) => /^coverage-.*\.json$/.test(name));
    if (!records.length) continue;
    const lost = names.some((name) => name === "failed" || name.startsWith("killed-"));
    for (const name of records) {
      const { result, "source-map-cache": maps = {} } = JSON.parse(
        readFileSync(join(by, slug, name), "utf8"),
      ) as Raw;
      const files: Records["files"] = {};
      for (const script of result) {
        const map = maps[script.url];
        if (!map?.data || !script.url.startsWith("file:")) continue;
        const starts = [0];
        for (const length of map.lineLengths) starts.push((starts.at(-1) ?? 0) + length + 1);
        const trace = new TraceMap(map.data as never, script.url);
        const position = (offset: number) => {
          let line = 0;
          while ((starts[line + 1] ?? Infinity) <= offset) line++;
          return originalPositionFor(trace, {
            line: line + 1,
            column: offset - (starts[line] ?? 0),
          });
        };
        for (const { functionName, ranges } of script.functions) {
          const [range] = ranges;
          if (!range) continue;
          const first = position(range.startOffset);
          if (!first.source?.startsWith("file:") || first.line === null) continue;
          const full = fileURLToPath(first.source, { windows: false });
          const root = roots.find((r) => full.startsWith(`${r}/`));
          const path = root && full.slice(root.length + 1);
          if (!path || !inScope(path)) continue;
          files[path] ??= { hash: digest(read(path)), loaded: [feature], functions: [] };
          // The unnamed range from the start is the module itself.
          if (range.startOffset === 0 && !functionName) continue;
          const last = position(Math.max(range.endOffset - 1, 0));
          if (last.line === null) continue;
          files[path].functions.push([first.line, last.line, range.count ? [feature] : []]);
        }
      }
      parts.push({ features: [feature], incomplete: lost ? [feature] : [], files });
    }
  }
  return merge(parts);
}

type Run = (program: string, ...args: string[]) => string;

/** The records of the version being compared with. Without them every scenario runs. */
export function fetchRecords(
  run: Run,
  repository: string,
  sha: string,
  dir: string,
  validatedRun?: number,
): Records | undefined {
  try {
    // What an earlier run left must not stand in for this one.
    rmSync(dir, { recursive: true, force: true });
    const runs = `repos/${repository}/actions/workflows/pr.yml/runs`;
    const query = `?event=push&branch=main&status=success&head_sha=${sha}`;
    const found = validatedRun
      ? { id: validatedRun }
      : JSON.parse(run("gh", "api", runs + query)).workflow_runs[0];
    if (!found) throw Error("比較元の成功した main の実行がありません");
    const id = String(found.id);
    run("gh", "run", "download", id, "-R", repository, "-n", "scenario-records", "-D", dir);
    return JSON.parse(readFileSync(join(dir, "records.json"), "utf8")) as Records;
  } catch (error) {
    console.log("実行記録を取得できません", error instanceof Error ? error.message : error);
    return undefined;
  }
}

/** How each file differs from the compared commit, untrimmed so that versions can be matched. */
export function changesSince(base: string, cwd = process.cwd()) {
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return (path: string): Change => {
    const file = join(cwd, path);
    return {
      before: git("ls-tree", "--name-only", base, "--", path)
        ? git("show", `${base}:${path}`)
        : undefined,
      after: existsSync(file) ? readFileSync(file, "utf8") : undefined,
      hunks: hunks(git("diff", "--no-renames", "-U0", base, "--", path)),
    };
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [command, target] = process.argv.slice(2);
  const out = resolve("coverage/records");
  mkdirSync(out, { recursive: true });
  if (command === "pack" && target) {
    const records = collect(resolve("coverage/raw"), ["/app"], (path) =>
      readFileSync(path, "utf8"),
    );
    writeFileSync(join(out, `${target.replace("/", "-")}.json`), JSON.stringify(records));
    console.log(`${target}: ${records.features.length}件の feature の実行記録`);
  } else if (command === "merge" && target) {
    const names = readdirSync(target).filter((name) => name.endsWith(".json"));
    const missing = absent(names);
    if (missing.length) throw Error(`実行記録がない担当があります: ${missing.join(", ")}`);
    const parts = names.map(
      (name) => JSON.parse(readFileSync(join(target, name), "utf8")) as Records,
    );
    const records = merge(parts);
    writeFileSync(join(out, "records.json"), JSON.stringify(records));
    console.log(
      `${records.features.length}件の feature、${Object.keys(records.files).length}ファイル`,
    );
  } else throw Error("node tools/record.ts pack <担当名> または merge <ディレクトリ>");
}
