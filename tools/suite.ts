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

export type Selection = "all" | "docs" | "same" | string[];
export function planned(selection: Selection) {
  if (selection === "docs" || selection === "same") return ["check"];
  const ui = ["check", "ui-1/3", "ui-2/3", "ui-3/3"];
  if (
    selection !== "all" &&
    selection.includes("apps/web") &&
    selection.every((dir) => dir === "apps/web" || dir === "packages/api-client")
  )
    return ui;
  return [...ui, "integration-1/2", "integration-2/2", "dev-verify"];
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
export function parseSelection(raw: string): Selection {
  const value = JSON.parse(raw);
  if (
    value === "all" ||
    value === "docs" ||
    value === "same" ||
    (Array.isArray(value) &&
      value.length &&
      value.every((p) => typeof p === "string" && /^(apps|packages)\/[a-z0-9-]+$/.test(p)))
  )
    return value;
  throw Error("検査計画が不正です");
}
