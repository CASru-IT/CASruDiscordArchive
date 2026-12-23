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
    shard: part ? [`--shard=${part[2]}/${part[3]}`] : [],
  };
}

export type Selection = "all" | "docs" | "same" | string[];
export function planned(selection: Selection) {
  if (selection === "docs" || selection === "same") return ["check"];
  return [
    "check",
    "ui-1/3",
    "ui-2/3",
    "ui-3/3",
    "integration-1/2",
    "integration-2/2",
    "dev-verify",
  ];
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
