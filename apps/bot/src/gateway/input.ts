export async function startInput(
  mode: string | undefined,
  ids: string | undefined,
  secret: () => string,
  mock: () => Promise<void>,
  connect: (allowed: Set<string>, token: string) => Promise<void>,
) {
  if (mode === "local" || mode === "verify") return mock();
  if (mode === "discord" && ids) {
    try {
      const allowed = new Set(ids === "auto" ? [] : ids.split(","));
      if (
        [...allowed].every(
          (id) => /^[1-9]\d{0,19}$/.test(id) && BigInt(id) <= 18446744073709551615n,
        )
      ) {
        const token = secret().trim();
        if (token && !/\s/.test(token)) return await connect(allowed, token);
      }
    } catch {
      // Login and file errors can include the credential or its location.
    }
  }
  throw Error("Discordの接続設定を確認してください");
}
