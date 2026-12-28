// Chooses the scenarios that ran the changed lines. Node built-ins only: the plan installs nothing.
import { createHash } from "node:crypto";
import { stripTypeScriptTypes } from "node:module";

export type Hunk = { base: [number, number]; head: [number, number] };
export type Change = { before?: string | undefined; after?: string | undefined; hunks: Hunk[] };
/** A function by its first and last source line, with the features that ran it. */
export type Code = [start: number, end: number, features: string[]];
export type Records = {
  features: string[];
  incomplete: string[];
  files: Record<string, { hash: string; loaded: string[]; functions: Code[] }>;
};

export const digest = (source: string) => createHash("sha256").update(source).digest("hex");

export function hunks(diff: string): Hunk[] {
  return [...diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)].map(
    ([, a, removed = "1", b, added = "1"]) => ({
      base: [Number(a), Number(removed)],
      head: [Number(b), Number(added)],
    }),
  );
}

// Types, comments and layout do not reach the compiled code.
function compiled(source: string) {
  try {
    return stripTypeScriptTypes(source, { mode: "transform" });
  } catch {
    return source;
  }
}

const declaration = /^(export\s+)?(default\s+)?(async\s+)?function\b/;
const numbers = (start: number, length: number) =>
  Array.from({ length }, (_, index) => start + index);
const imported = /^import\s+(?:([^"']*?)\s*from\s+)?["']([^"']+)["'];?\s*/;

/** The imports at the top, one entry per name taken, and the rest of the compiled module. */
function split(source: string) {
  let rest = compiled(source);
  const names = new Set<string>();
  const modules = new Set<string>();
  const effects = new Set<string>();
  for (let match = imported.exec(rest); match; match = imported.exec(rest)) {
    const [statement, clause, from = ""] = match;
    modules.add(from);
    if (clause === undefined) effects.add(from);
    else {
      const [, outside = "", inside = ""] = clause.match(/^([^{]*)(?:\{([^}]*)\})?/) ?? [];
      for (const name of outside.split(",")) if (name.trim()) names.add(`${from} ${name.trim()}`);
      for (const name of inside.split(",")) if (name.trim()) names.add(`${from} {${name.trim()}}`);
    }
    rest = rest.slice(statement.length);
  }
  return { names, modules, effects, rest };
}

/** Whether nothing that ran before now runs differently. More names may be taken from the same modules. */
function silent(before: string, after: string) {
  const old = split(before);
  const next = split(after);
  return (
    old.rest === next.rest &&
    [...old.names].every((name) => next.names.has(name)) &&
    // A module that starts or stops being loaded runs or skips its top level.
    old.modules.size === next.modules.size &&
    [...next.modules].every((from) => old.modules.has(from)) &&
    old.effects.size === next.effects.size
  );
}

const named = /\bfunction\s*\*?\s*([\w$]+)/;

/** Lines of new top-level functions written entirely within the added ones. Nothing calls them yet. */
function added(before: string, lines: string[], start: number, length: number) {
  const found = new Set<number>();
  const end = start + length - 1;
  for (let line = start; line <= end; line++) {
    const text = lines[line - 1] ?? "";
    if (!declaration.test(text)) continue;
    // A name already in use would now reach this function instead.
    const name = text.match(named)?.[1]?.replaceAll("$", "\\$");
    if (!name || new RegExp(`(?<![\\w$.])${name}(?![\\w$])`).test(before)) continue;
    let last = line;
    while (last <= end && !/^\}/.test(lines[last - 1] ?? "")) last++;
    if (last > end) continue;
    for (const inside of numbers(line, last - line + 1)) found.add(inside);
    line = last;
  }
  return found;
}

/** The features to run for one changed module, or why the record cannot tell. */
export function reach(
  records: Records,
  path: string,
  { before, after, hunks: changed }: Change,
): string[] | string {
  // A new module runs only through files that change to import it.
  if (before === undefined) return [];
  if (after === undefined) return `${path} の削除`;
  if (compiled(before) === compiled(after)) return [];
  const file = records.files[path];
  if (!file) return `${path} の実行記録がない`;
  if (file.hash !== digest(before)) return `${path} の実行記録の版が違う`;
  const old = before.split("\n");
  const next = after.split("\n");
  const found = new Set(records.incomplete);
  for (const { base, head } of changed) {
    const [from, removed] = base;
    const unused = added(before, next, ...head);
    // The file with this change alone, without the functions that nothing calls yet.
    const alone = [...old];
    const kept = numbers(...head).filter((line) => !unused.has(line));
    alone.splice(removed ? from - 1 : from, removed, ...kept.map((line) => next[line - 1] ?? ""));
    if (silent(before, alone.join("\n"))) continue;
    // An insertion sits between its line and the next one.
    const to = from + (removed || 2) - 1;
    const enclosing = file.functions
      .filter(([start, end]) =>
        // The first and last lines of an expression also run where it is written.
        !removed || declaration.test(old[start - 1] ?? "")
          ? start <= from && to <= end
          : start < from && to < end,
      )
      .sort((a, b) => a[1] - a[0] - (b[1] - b[0]));
    for (const feature of enclosing[0]?.[2] ?? file.loaded) found.add(feature);
  }
  return [...found].sort();
}
