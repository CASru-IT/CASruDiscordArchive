import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { eachMapping, type SourceMapInput, TraceMap } from "@jridgewell/trace-mapping";
import { folders, incomplete } from "./coverage-record.ts";
import { inScope } from "./coverage-report.ts";

// [line, column, reached] in the original TypeScript. One layout exists per compiled form.
export type Point = [line: number, column: number, reached: boolean];
export type Pack = {
  suite: string;
  records: number;
  killed: number;
  files: Record<string, Record<string, Point[]>>;
};
type Block = { startOffset: number; endOffset: number; count: number };
type Script = { url: string; functions: { ranges: Block[] }[] };
type Cached = { lineLengths: number[]; data: SourceMapInput | null };
type Raw = { result: Script[]; "source-map-cache"?: Record<string, Cached> };

function relative(url: string, roots: string[]) {
  if (!url.startsWith("file:")) return;
  const path = fileURLToPath(url);
  const root = roots.find((r) => path.startsWith(`${r}/`));
  return root && path.slice(root.length + 1);
}

// V8 nests ranges, so the narrowest block that contains an offset decides its count.
function reachedAt({ functions }: Script, size: number) {
  const counts = new Uint8Array(size + 1);
  const blocks = functions
    .flatMap((f) => f.ranges)
    .sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset);
  for (const { startOffset, endOffset, count } of blocks)
    counts.fill(count ? 1 : 0, startOffset, endOffset);
  return (offset: number) => counts[offset] === 1;
}

function add(files: Pack["files"], script: Script, map: Cached, roots: string[]) {
  if (!map.data) return false;
  const starts = [0];
  for (const length of map.lineLengths) starts.push((starts.at(-1) ?? 0) + length + 1);
  const reached = reachedAt(script, starts.at(-1) ?? 0);
  const found = new Map<string, Point[]>();
  eachMapping(new TraceMap(map.data, script.url), (m) => {
    const path = m.source && relative(m.source, roots);
    if (!path || !inScope(path) || m.originalLine === null) return;
    const points = found.get(path) ?? [];
    const offset = (starts[m.generatedLine - 1] ?? 0) + m.generatedColumn;
    points.push([m.originalLine, m.originalColumn, reached(offset)]);
    found.set(path, points);
  });
  for (const [path, points] of found) {
    const shape = points.map(([line, column]) => `${line}:${column}`).join();
    const form = createHash("sha256").update(shape).digest("hex").slice(0, 12);
    files[path] ??= {};
    const known = files[path][form];
    if (known) for (const [i, point] of known.entries()) point[2] ||= points[i]?.[2] ?? false;
    else files[path][form] = points;
  }
  return found.size > 0;
}

// Give the containers' root when the suite uses them: records from the host alone are not whole.
export function pack(raw: string, suite: string, roots: string[], container?: string): Pack {
  const files: Pack["files"] = {};
  const dirs = folders(raw);
  const names = dirs.flatMap((dir) => readdirSync(dir).map((name) => ({ dir, name })));
  let records = 0;
  let contained = !container;
  for (const { dir, name } of names.filter((n) => /^coverage-.*\.json$/.test(n.name))) {
    const { result, "source-map-cache": maps = {} } = JSON.parse(
      readFileSync(join(dir, name), "utf8"),
    ) as Raw;
    let used = false;
    if (container && result.some((s) => s.url.startsWith(`file://${container}/`))) contained = true;
    for (const script of result) {
      const map = maps[script.url];
      if (map && relative(script.url, roots) && add(files, script, map, roots)) used = true;
    }
    if (used) records++;
  }
  if (dirs.some(incomplete) || !contained) records = 0;
  const killed = names.filter((n) => n.name.startsWith("killed-")).length;
  return { suite, records, killed, files };
}
