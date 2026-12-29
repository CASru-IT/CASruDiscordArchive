import type { Plan, Scope } from "./impact.ts";

// CLI arguments match the generated spec path, never a scenario title.
// The complement owns every new file until measurements justify moving it.
function partition(name: string) {
  const pattern = (group: string) => String.raw`/features/${group}\.feature\.spec\.js$`;
  const search = pattern("web/search");
  const output = pattern("web/export-search");
  const heavy = pattern("(?:search/(?:switch|lookup)|backfill/capture)");
  switch (name) {
    case "ui-1/3":
      return output;
    case "ui-2/3":
      return search;
    case "ui-3/3":
      return `^(?!.*(?:${output}|${search})).*`;
    case "integration-1/2":
      return `^(?!.*${heavy}).*`;
    case "integration-2/2":
      return heavy;
    default:
      throw Error("未定義の分割です");
  }
}
export function suite(name: string | undefined) {
  const part = name?.match(/^(ui|integration)-([1-9]\d*)\/([1-9]\d*)$/);
  if (
    name !== undefined &&
    name !== "check" &&
    name !== "integration" &&
    name !== "dev-verify" &&
    (!part || Number(part[2]) > Number(part[3]))
  )
    throw Error("検査の指定が不正です");
  return {
    check: name === undefined || name === "check",
    ui: name === undefined || part?.[1] === "ui",
    integration: name === undefined || name === "integration" || part?.[1] === "integration",
    verify: name === undefined || name === "dev-verify",
    shard: part && name ? [partition(name)] : [],
  };
}

export type Selection = "all" | "docs" | "direct" | "same" | Plan;
/** Playwright file filters for one runner. A narrowed scope with none needs no runner. */
export function targets(scope: Scope, name: string | undefined) {
  const [shard] = suite(name).shard;
  if (scope === "all") return shard ? [shard] : [];
  return scope
    .map((feature) => `/${feature}.spec.js`)
    .filter((spec) => !shard || new RegExp(shard).test(spec))
    .map((spec) => `${spec.replaceAll(".", "\\.")}$`);
}
/** What one runner executes. No name means every job in one place, as ci:verify does. */
export function work(selection: Selection, name: string | undefined) {
  const run = suite(name);
  const plan = typeof selection === "string" ? undefined : selection;
  const files = (project: "ui" | "integration") => {
    const scope = plan?.[project] ?? "all";
    const found = targets(scope, name);
    return scope === "all" || found.length ? found : undefined;
  };
  return {
    check: run.check,
    ui: run.ui ? files("ui") : undefined,
    integration: run.integration ? files("integration") : undefined,
    verify: run.verify && (!plan || plan.verify),
  };
}
export function planned(selection: Selection) {
  if (selection === "docs" || selection === "direct" || selection === "same") return [];
  const all = selection === "all";
  const ui = ["ui-1/3", "ui-2/3", "ui-3/3"];
  const integration = ["integration-1/2", "integration-2/2"];
  return [
    "check",
    ...ui.filter((name) => all || targets(selection.ui, name).length),
    ...integration.filter((name) => all || targets(selection.integration, name).length),
    ...(all || selection.verify ? ["dev-verify"] : []),
  ];
}
/** The scenario record only means something when every scenario reaches the changed server code. */
export function measured(selection: Selection) {
  return selection === "all" || (typeof selection === "object" && selection.coverage);
}
export function recording(selection: Selection, event?: string, ref?: string) {
  const pull = event === "pull_request";
  const records =
    (pull || (event === "push" && ref === "branch")) &&
    (selection === "all" ||
      (typeof selection === "object" &&
        selection.coverage &&
        selection.ui === "all" &&
        selection.integration === "all"));
  return { records, coverage: records || (pull && measured(selection)) };
}
export function complete(selection: Selection, jobs: unknown[]) {
  const expected = planned(selection).map((s) => `validate (${s})`);
  const results = jobs.filter(
    (j): j is { name: string; conclusion: string } =>
      !!j &&
      typeof j === "object" &&
      "name" in j &&
      typeof j.name === "string" &&
      j.name.startsWith("validate ("),
  );
  return (
    results.length === expected.length &&
    expected.every((name) => results.some((r) => r.name === name && r.conclusion === "success"))
  );
}
function isPlan(value: unknown): value is Plan {
  if (!value || typeof value !== "object") return false;
  const { check, tools, bdd, ui, integration, verify, coverage, ...rest } = value as Record<
    string,
    unknown
  >;
  const list = (item: unknown, pattern: RegExp) =>
    Array.isArray(item) && item.every((p) => typeof p === "string" && pattern.test(p));
  const scope = (item: unknown) => item === "all" || list(item, /^features\/[\w/-]+\.feature$/);
  return (
    !Object.keys(rest).length &&
    (check === null ? tools === "all" : list(tools, /^tools\/[\w.-]+\.test\.ts$/)) &&
    (check === null || list(check, /^(apps|packages)\/[a-z0-9-]+$/)) &&
    scope(ui) &&
    scope(integration) &&
    [bdd, verify, coverage].every((flag) => typeof flag === "boolean")
  );
}
export function parseSelection(raw: string): Selection {
  const value = JSON.parse(raw);
  if (
    value === "all" ||
    value === "docs" ||
    value === "direct" ||
    value === "same" ||
    isPlan(value)
  )
    return value;
  throw Error("検査計画が不正です");
}
