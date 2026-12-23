import { readFileSync } from "node:fs";
import { erase, pendingRemovals, recoverFiles } from "@casru/archive/postgres";
import { volume } from "@casru/archive/volume";
import { connect } from "@casru/db";

function validId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[1-9][0-9]{0,19}$/.test(value) &&
    BigInt(value) <= 18446744073709551615n
  );
}

async function apply() {
  if (!["recovery", "verify"].includes(process.env.APP_ENV ?? "")) return false;
  const entry = JSON.parse(readFileSync(0, "utf8"));
  if (!entry || Object.keys(entry).length !== 3) return false;
  const { guildId, channelId, id } = entry;
  if (!validId(guildId) || !validId(channelId) || !validId(id)) return false;
  const { sql, db } = connect();
  try {
    const storage = volume("/attachments");
    const result = await erase(db, storage, guildId, channelId, id, true, { restore: true });
    if (!result?.blocked) return false;
    // Offline only: a writer from the restored snapshot cannot still own a transfer.
    await recoverFiles(db, storage);
    return (await pendingRemovals(db)) === 0;
  } finally {
    await sql.end({ timeout: 2 });
  }
}

if (await apply().catch(() => false)) {
  console.log("再取得禁止を確認しました");
} else {
  console.error("再取得禁止を確認できません。復旧を中断してください");
  process.exitCode = 1;
}
