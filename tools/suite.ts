export function suite(name: string | undefined) {
  const part = name?.match(/^ui-([1-9]\d*)\/([1-9]\d*)$/);
  if (
    name !== undefined &&
    name !== "check" &&
    name !== "integration" &&
    name !== "dev-verify" &&
    (!part || Number(part[1]) > Number(part[2]))
  )
    throw Error("検査の指定が不正です");
  return {
    check: name === undefined || name === "check",
    ui: name === undefined || !!part,
    integration: name === undefined || name === "integration",
    verify: name === undefined || name === "dev-verify",
    shard: part ? [`--shard=${part[1]}/${part[2]}`] : [],
  };
}
