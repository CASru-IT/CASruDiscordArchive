import { randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import type postgres from "postgres";

// Development only. Notifications carry routing IDs, never message text. There is no replay.
export type Simulate = (guildId: string, channelId: string) => Promise<boolean>;
const input = "mock_gateway";
const output = "mock_result";
export async function openSimulator(sql: postgres.Sql): Promise<Simulate> {
  const bus = new EventEmitter();
  await sql.listen(output, (data) => {
    const [id, result] = data.split("/");
    if (id) bus.emit(id, result);
  });
  return async (guildId, channelId) => {
    const id = randomUUID();
    const signal = AbortSignal.timeout(5000);
    const response = once(bus, id, { signal });
    const [[result]] = await Promise.all([
      response,
      sql.notify(input, [id, guildId, channelId].join("/")),
    ]);
    if (result !== "new" && result !== "skipped") throw Error("模擬イベントを処理できませんでした");
    return result === "new";
  };
}
export async function listenMock(sql: postgres.Sql, deliver: Simulate) {
  await sql.listen(input, (data) => {
    const [id, guildId, channelId] = data.split("/");
    if (!id || !guildId || !channelId) return;
    void deliver(guildId, channelId)
      .then(
        (saved) => (saved ? "new" : "skipped"),
        () => "error",
      )
      .then((result) => sql.notify(output, `${id}/${result}`))
      .catch(() => console.error("模擬イベントの応答に失敗しました"));
  });
}
