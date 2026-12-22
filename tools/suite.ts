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
