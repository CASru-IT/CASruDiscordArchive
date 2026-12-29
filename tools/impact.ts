// Chooses what a change has to be tested with. It runs before any install, so Node built-ins only.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { posix } from "node:path";
import { type Change, type Records, reach } from "./reach.ts";

export type Reader = (path: string) => string | undefined;
export type Scope = "all" | string[];
export type Plan = {
  /** Workspaces for the narrowed common check. null runs the whole of it. */
  check: string[] | null;
  tools: Scope;
  /** Whether the narrowed check needs the scenarios without services. */
  bdd: boolean;
  ui: Scope;
  integration: Scope;
  verify: boolean;
  coverage: boolean;
};

export const documents =
  /^(README\.md|CLAUDE\.md|docs\/.+\.md|(?:apps\/web\/|features\/)?AGENTS\.md|\.agents\/skills\/casru-(?:development|preview)\/SKILL\.md|\.github\/(?:pull_request_template\.md|ISSUE_TEMPLATE\/[\w.-]+))$/;
// Read only by the common check or by a developer's own tools.
const commonOnly =
  /^(\.devcontainer\/|\.vscode\/|\.dependency-cruiser\.cjs$|biome\.json$|tools\/tsconfig[\w.]*\.json$)/;
// Followed to their users file by file. Everything else outside the workspaces runs everything.
const traced =
  /^(tools\/|features\/|compose\.(?:trial|discord)\.yaml$|deploy\.sh$|\.github\/workflows\/release\.yml$)/;
const workspaceRoot =
  /^(apps\/(api|bot|web)|packages\/(archive|api-client|backfill|scope|search|simulator))$/;
const webOnly = new Set(["apps/web", "packages/api-client"]);
// The image and the services every screen, scenario and disposable verification runs on.
const runtime = new Set([
  "compose.yaml",
  "compose.coverage.yaml",
  "Dockerfile",
  "playwright.config.ts",
  ".github/workflows/pr.yml",
]);
const planners = ["tools/ci.ts", "tools/aggregate.ts", "tools/coverage.ts", "tools/record.ts"];
// local.ts also starts these, but dev:verify never does.
const otherCommands = new Set(["tools/preview.ts", "tools/trial.ts", "tools/rebuild.ts"]);
// Started by hand as the procedures say (reviews, recovery drills, load measurements).
// Nothing in CI calls them.
const manual = [
  "tools/review.ts",
  "tools/ci-report.ts",
  "tools/restore.integration.ts",
  "tools/search-load.integration.ts",
];
const specifiers =
  /(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+|\bnew URL\(\s*)["']([^"'\n]+)["']/gm;
// Scripts that installing or publishing runs by itself.
const lifecycle =
  /^(?:(?:pre|post)?(?:install|publish|pack|prepare|prepublish|prepublishOnly)|dependencies|pnpm:devPreinstall)$/;

/** package.json may gain a command of its own without changing anything that already runs. */
export function onlyAddsScripts(before: string | undefined, after: string | undefined) {
  if (before === undefined || after === undefined) return false;
  try {
    const { scripts: old = {}, ...rest } = JSON.parse(before);
    const { scripts: next = {}, ...others } = JSON.parse(after);
    const added = Object.keys(next).filter((name) => !(name in old));
    return (
      JSON.stringify(rest) === JSON.stringify(others) &&
      Object.keys(old).every((name) => old[name] === next[name]) &&
      added.every(
        (name) =>
          !lifecycle.test(name) &&
          !Object.keys(next).some((other) => name === `pre${other}` || name === `post${other}`),
      )
    );
  } catch {
    return false;
  }
}

function read(path: string) {
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}
function workspaces() {
  return ["apps", "packages"]
    .flatMap((base) => readdirSync(base).map((dir) => `${base}/${dir}`))
    .filter((dir) => existsSync(`${dir}/package.json`))
    .map((dir) => {
      const pkg = JSON.parse(readFileSync(`${dir}/package.json`, "utf8"));
      const uses = Object.keys({
        ...pkg.dependencies,
        ...pkg.devDependencies,
        ...pkg.peerDependencies,
        ...pkg.optionalDependencies,
      });
      return { dir, name: String(pkg.name), uses, exports: pkg.exports };
    });
}

function code(path: string, source: string) {
  if (!path.endsWith(".ts")) return source;
  try {
    // Type-only imports would otherwise look like something that runs.
    return stripTypeScriptTypes(source);
  } catch {
    return source;
  }
}

/** Reverse references: which files use each file. */
function references(tracked: string[]) {
  const known = new Set(tracked);
  const users = new Map<string, Set<string>>();
  const imports = new Map<string, string[]>();
  // Named only for their types: the type check covers them and nothing runs them.
  const typed = new Set<string>();
  const packages = new Map(workspaces().map((w) => [w.name, w]));
  function resolve(from: string, specifier: string) {
    let target: string;
    if (specifier.startsWith(".")) target = posix.join(posix.dirname(from), specifier);
    else {
      const [, name = "", sub] = specifier.match(/^(@casru\/[\w-]+)(?:\/(.+))?$/) ?? [];
      const pkg = packages.get(name);
      const entry = pkg?.exports?.[sub ? `./${sub}` : "."];
      if (!pkg || typeof entry !== "string") return undefined;
      target = posix.join(pkg.dir, entry.replace("./dist/", "./src/"));
    }
    const stem = target.replace(/\.js$/, "");
    return [target, `${stem}.ts`, `${stem}.tsx`, `${target}/index.ts`].find((p) => known.has(p));
  }
  function add(target: string, user: string) {
    if (target === user) return;
    users.set(target, (users.get(target) ?? new Set()).add(user));
  }
  const namesOnly = (path: string) => /^tools\/(ci|policy|cycle|history|impact)\.ts$/.test(path);
  for (const file of tracked) {
    const script = /^(tools|features|apps|packages)\/.*\.(mjs|tsx?)$/.test(file);
    const definition =
      /^(compose[\w.]*\.yaml|deploy\.sh|Dockerfile|playwright\.config\.ts)$|^\.github\/workflows\//.test(
        file,
      );
    if (!script && !definition) continue;
    const source = read(file);
    if (source === undefined) continue;
    const body = code(file, source);
    const specified = (text: string) =>
      [...text.matchAll(specifiers)]
        .map(([, specifier = ""]) => resolve(file, specifier))
        .filter((target): target is string => !!target)
        .filter((target) => file !== "tools/local.ts" || !otherCommands.has(target));
    const found = specified(body);
    for (const target of found) add(target, file);
    for (const target of specified(source)) if (!found.includes(target)) typed.add(target);
    imports.set(file, found);
    // Product code never starts the tools, and the planner only names them.
    if (/^(apps|packages)\//.test(file) || namesOnly(file)) continue;
    const text = definition ? body.replace(/:\?[^}]*\}/g, "}") : body;
    for (const [mention] of text.matchAll(
      /tools\/[\w.-]+\.(?:ts|mjs)|compose[\w.]*\.yaml|deploy\.sh|\.github\/workflows\/[\w.-]+\.yml/g,
    )) {
      if (file === "tools/local.ts" && otherCommands.has(mention)) continue;
      // Planner examples name test files as data. Real imports were recorded above.
      if (file === "tools/impact.test.ts" && mention.endsWith(".test.ts")) continue;
      if (known.has(mention)) add(mention, file);
    }
    // A name assembled at run time, such as tools/${suite}.integration.ts.
    for (const [, suffix = ""] of text.matchAll(/tools\/\$\{[^}]+\}([\w.-]*\.(?:ts|mjs))/g)) {
      const family = tracked.filter((p) => p.startsWith("tools/") && p.endsWith(suffix));
      const named = family.filter((p) =>
        new RegExp(`["'\`]${p.slice("tools/".length, -suffix.length)}["'\`]`).test(text),
      );
      for (const target of named.length ? named : family) add(target, file);
    }
  }
  return { users, imports, typed };
}

function closure(start: string[], next: (file: string) => Iterable<string>) {
  const seen = new Set(start);
  // Set iteration also visits what gets added while it runs.
  for (const file of seen) for (const other of next(file)) seen.add(other);
  return seen;
}

function unquote(value: string) {
  return value.replace(/\\(.)/g, "$1");
}
/** Step texts a file defines. Patterns may match too much, never too little. */
function definitions(source: string) {
  const patterns: RegExp[] = [];
  let dynamic = false;
  for (const call of source.matchAll(/(?<![.\w])(?:Given|When|Then)\s*\(\s*/g)) {
    const rest = source.slice(call.index + call[0].length);
    const quoted = rest.match(/^(["'`])((?:\\.|(?!\1)[^\\])*)\1/);
    const regex = rest.match(/^\/((?:\\.|\[(?:\\.|[^\]\\])*\]|[^/\\[\n])+)\/([a-z]*)/);
    if (quoted && !(quoted[1] === "`" && quoted[2]?.includes("${"))) {
      // An escaped bracket or slash becomes "any character", which cannot miss a line.
      const text = unquote(quoted[2] ?? "")
        .replace(/\\[(){}/]/g, "\u0000")
        .replace(/[.*+?^$|[\]\\]/g, "\\$&")
        .replace(/\\?\{[^{}]*\\?\}/g, ".*")
        .replace(/\(([^()]*)\)/g, "(?:$1)?")
        .replace(/\S*\/\S*/g, ".+")
        .replaceAll("\u0000", ".");
      try {
        patterns.push(new RegExp(`^${text}$`, "u"));
      } catch {
        dynamic = true;
      }
    } else if (regex) patterns.push(new RegExp(regex[1] ?? "", regex[2]));
    else dynamic = true;
  }
  return { patterns, dynamic, source };
}

/** Hooks and further entries reach scenarios that no step links to the file. */
export function declaresHooks(path: string, source: string) {
  return (
    /(?<![.\w])(?:Before|After)(?:All|Worker|Scenario|Step)?\s*\(/.test(source) ||
    /\{[^{}]*\b(?:Before|After)\w*\b[^{}]*\}\s*=\s*createBdd\b/.test(source) ||
    (!/^features\/(server-)?fixtures\.ts$/.test(path) && /\bcreateBdd\s*\(/.test(source))
  );
}

/** Step lines of a feature, with every row of an outline filled in. */
function steps(feature: string) {
  const lines: string[] = [];
  let outline: string[] = [];
  let header: string[] | undefined;
  let collecting = false;
  let examples = false;
  let quoted = false;
  let rows = 0;
  const flush = () => {
    // Without rows the placeholders stay, match nothing and count as unresolved.
    if (!rows) lines.push(...outline);
    outline = [];
    rows = 0;
  };
  for (const raw of feature.split("\n")) {
    const line = raw.trim();
    if (/^("""|```)/.test(line)) {
      quoted = !quoted;
      continue;
    }
    if (quoted || !line || line.startsWith("#") || line.startsWith("@")) continue;
    if (/^(例|例題|サンプル|Examples):/.test(line)) {
      examples = true;
      header = undefined;
    } else if (/^(シナリオ[^:]*|テンプレ[^:]*|背景|機能|ルール):/.test(line)) {
      flush();
      examples = false;
      collecting = !/^(機能|ルール):/.test(line);
    } else if (line.startsWith("|")) {
      if (!examples) continue;
      const cells = line
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim());
      if (!header) header = cells;
      else {
        rows++;
        const names = header;
        lines.push(
          ...outline.map((step) =>
            step.replace(/<([^<>]+)>/g, (all, name) => cells[names.indexOf(name)] ?? all),
          ),
        );
      }
    } else if (collecting) {
      const step = line.match(/^(?:前提|もし|ならば|かつ|しかし|但し|ただし|\*)\s*(.+)$/)?.[1];
      if (!step) continue;
      if (step.includes("<")) outline.push(step);
      else lines.push(step);
    }
  }
  flush();
  return lines;
}

const tags = (feature: string) =>
  new Set([...feature.matchAll(/(?:^|\s)@(domain|api|ui|integration)\b/g)].map((m) => m[1] ?? ""));

/** Which features use each step file. A feature with an unexplained step may use any of them. */
export function stepUsers(tracked: string[]) {
  const files = tracked
    .filter((p) => p.startsWith("features/") && p.endsWith(".ts"))
    .map((path) => ({ path, ...definitions(read(path) ?? "") }))
    .filter((f) => f.patterns.length || f.dynamic);
  const used = new Map<string, Set<string>>(files.map((f) => [f.path, new Set()]));
  const unresolved: string[] = [];
  for (const feature of tracked.filter((p) => p.endsWith(".feature"))) {
    for (const line of steps(read(feature) ?? "")) {
      let matched = files.filter((f) => f.patterns.some((p) => p.test(line)));
      if (!matched.length)
        matched = files.filter((f) => f.dynamic && f.source.includes(JSON.stringify(line)));
      if (!matched.length) unresolved.push(feature);
      for (const f of matched) used.get(f.path)?.add(feature);
    }
  }
  return { used, unresolved };
}

type Targets = { features: Set<string>; verify: boolean } | string;

/** Follows test-side files to what runs them. A string explains why everything must run. */
function tracer(tracked: string[], { users, imports, typed }: ReturnType<typeof references>) {
  const planner = closure(planners, (file) => imports.get(file) ?? []);
  const scripts = [...(read("package.json") ?? "").matchAll(/tools\/[\w.-]+\.(?:ts|mjs)/g)].map(
    (m) => m[0],
  );
  const developer = new Set([...scripts, ...manual, ...otherCommands]);
  developer.delete("tools/local.ts");
  const steps = stepUsers(tracked);
  return (file: string): Targets => {
    if (planner.has(file)) return "判定や集約の仕組み";
    const reached = closure([file], (f) => users.get(f) ?? []);
    const features = new Set<string>();
    let verify = false;
    let rooted = false;
    for (const node of reached) {
      if (runtime.has(node)) return `実行環境（${node}）から参照`;
      if (node.startsWith("features/") && declaresHooks(node, read(node) ?? ""))
        return `全シナリオに効くフックや定義の入口（${node}）`;
      if (node === "tools/local.ts" || node === "tools/verify.ts") verify = rooted = true;
      if (/^tools\/.*\.test\.ts$/.test(node) || developer.has(node)) rooted = true;
      if (node === ".github/workflows/release.yml" || commonOnly.test(node)) rooted = true;
      const defined = steps.used.get(node);
      const found = node.endsWith(".feature")
        ? [node]
        : node === "features/fixtures.ts"
          ? tracked.filter((p) => p.endsWith(".feature"))
          : defined
            ? [...defined, ...(defined.size ? steps.unresolved : [])]
            : [];
      for (const feature of found) {
        features.add(feature);
        rooted = true;
      }
    }
    rooted ||= !users.has(file) && typed.has(file);
    return rooted ? { features, verify } : "呼び出し元を特定できない";
  };
}

function loadedBy(imports: Map<string, string[]>, files: string[]) {
  const importers = new Map<string, string[]>();
  for (const [file, targets] of imports)
    for (const target of targets) importers.set(target, [...(importers.get(target) ?? []), file]);
  const reached = [...closure(files, (file) => importers.get(file) ?? [])];
  return { reached, tools: reached.filter((f) => /^tools\/.*\.test\.ts$/.test(f)).sort() };
}

/** Features whose steps load the module in the test process, where no container records it. */
export function loaders(tracked: string[], files: string[], imports = references(tracked).imports) {
  const { reached, tools } = loadedBy(imports, files);
  const { used } = stepUsers(tracked);
  return {
    tools,
    features: [...reached].flatMap((file) => [...(used.get(file) ?? [])]),
    screens: [...reached].some((file) => file.startsWith("apps/web/")),
  };
}

// One invocation plans against a single checkout. Multiple selections share its read-only index.
function once<T>(build: () => T) {
  let value: T | undefined;
  return () => (value ??= build());
}
const list = once(() =>
  execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean),
);
const refs = once(() => references(list()));
const trace = once(() => tracer(list(), refs()));
type Runtime = { records: Records; change: (path: string) => Change };
export function impact(
  files: string[],
  unsafe = false,
  base: Reader = () => undefined,
  input?: Runtime | (() => Runtime | undefined),
): "all" | "docs" | Plan {
  const everything = (reason: string) => {
    console.log("全体を選択", reason);
    return "all" as const;
  };
  if (unsafe || !files.length) return everything("削除・改名、mainの取り込み、古い分岐、差分なし");
  const inputs = files.filter((file) => !documents.test(file));
  if (!inputs.length) return "docs";
  if (inputs.every((file) => /^tools\/[\w.-]+\.test\.ts$/.test(file) && !refs().users.has(file))) {
    return {
      check: [],
      tools: inputs,
      bdd: false,
      ui: [],
      integration: [],
      verify: false,
      coverage: false,
    };
  }
  const changed = new Set<string>();
  const unitOnly = new Set<string>();
  const sources: string[] = [];
  const ui = new Set<string>();
  const integration = new Set<string>();
  let full = false;
  let bdd = false;
  let verify = false;
  const ran = new Set<string>();
  for (const file of inputs) {
    const root = file.match(/^((?:apps|packages)\/[a-z0-9-]+)\/src\//)?.[1];
    const web = /^apps\/web\/(index\.html|vite\.config\.ts|public\/)/.test(file);
    if (root || web) {
      const dir = root ?? "apps/web";
      if (/\.test\.tsx?$/.test(file) && !refs().users.get(file)) {
        if (!workspaceRoot.test(dir)) return everything(`${file} 未知のワークスペース`);
        unitOnly.add(dir);
        console.log(file, "→ 単体テストのみ");
      } else {
        changed.add(dir);
        sources.push(file);
        console.log(file, "→ 製品コード", dir);
      }
      continue;
    }
    if (commonOnly.test(file)) {
      full = true;
      console.log(file, "→ 通常検査のみ（開発用の設定）");
      continue;
    }
    if (file === "package.json") {
      if (!onlyAddsScripts(base(file), read(file)))
        return everything("package.json の依存か既存コマンドの変更");
      full = true;
      console.log(file, "→ 通常検査のみ（コマンドの追加）");
      continue;
    }
    if (!traced.test(file)) return everything(`${file} 影響を限定する規則がない`);
    const targets = trace()(file);
    if (typeof targets === "string") return everything(`${file} ${targets}`);
    full = true;
    const added: string[] = [];
    for (const feature of targets.features) {
      const found = tags(read(feature) ?? "");
      if (!found.size) return everything(`${feature} 実行先のタグがない`);
      if (found.has("ui")) ui.add(feature);
      if (found.has("integration")) integration.add(feature);
      if (found.has("ui") || found.has("integration")) added.push(feature);
    }
    verify ||= targets.verify;
    console.log(file, "→ 通常検査", targets.verify ? "保存先の分離検査" : "", ...added);
  }
  // Set iteration also visits newly added consumers, including transitive ones.
  const roots = new Set(changed);
  if (roots.size) {
    const all = workspaces();
    for (const root of roots) {
      const name = all.find((w) => w.dir === root)?.name;
      if (!name || !workspaceRoot.test(root)) return everything(`${root} 未知のワークスペース`);
      for (const w of all) if (w.uses.includes(name)) roots.add(w.dir);
    }
    if (![...roots].some((dir) => dir.startsWith("apps/")))
      return everything("利用するアプリを特定できない共有パッケージ");
    console.log("変更した製品コードの推移的な利用側", [...roots]);
  }
  const server = [...roots].some((dir) => !webOnly.has(dir));
  const runtime = !server ? undefined : typeof input === "function" ? input() : input;
  let unrecorded = runtime ? undefined : "実行記録がない";
  if (server && runtime) {
    for (const file of sources) {
      if (webOnly.has(file.split("/").slice(0, 2).join("/"))) continue;
      const found = reach(runtime.records, file, runtime.change(file));
      console.log(file, "→ 実行記録", found);
      if (typeof found === "string") {
        unrecorded = found;
        break;
      }
      for (const feature of found) ran.add(feature);
    }
  }
  let tools: Scope = full ? "all" : [];
  if (roots.size && !server) {
    const { users } = refs();
    const reached = [...closure(sources, (f) => users.get(f) ?? [])];
    bdd = reached.some((f) => f.startsWith("features/"));
  }
  let screens = [...changed].some((dir) => webOnly.has(dir));
  if (server && !unrecorded) {
    const loaded = loaders(list(), sources, refs().imports);
    if (!full) tools = loaded.tools;
    screens ||= loaded.screens;
    const known = new Set(runtime?.records.features);
    const unknown = list().filter((path) => path.endsWith(".feature") && !known.has(path));
    for (const feature of [...ran, ...loaded.features, ...unknown]) {
      const found = tags(read(feature) ?? "");
      if (found.has("ui")) ui.add(feature);
      if (found.has("integration")) integration.add(feature);
    }
    console.log("実行記録で絞る", { ui: screens ? "all" : ui.size, integration: integration.size });
  } else {
    if (server) console.log("実行記録で絞らない", unrecorded);
    if (!full && sources.length) tools = loadedBy(refs().imports, sources).tools;
  }
  const whole = server && !!unrecorded;
  const plan: Plan = {
    tools,
    check: full ? null : [...new Set([...roots, ...unitOnly])].sort(),
    bdd: bdd || server,
    ui: whole || screens || (roots.size && !server) ? "all" : [...ui].sort(),
    integration: whole ? "all" : [...integration].sort(),
    verify: verify || server,
    // Narrowed runs still hold every scenario that ran the changed lines, so the report stands.
    coverage: server,
  };
  return plan;
}
