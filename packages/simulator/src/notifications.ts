import { randomUUID } from "node:crypto";
import type postgres from "postgres";

// Development only. Notifications carry routing IDs, never message text. There is no replay.
export type Simulate = (guildId: string, channelId: string) => Promise<boolean>;
const input = "mock_gateway";
const output = "mock_result";

export async function openSimulator(sql: postgres.Sql): Promise<Simulate> {
  const pending = new Map<string, (response: string) => void>();
  await sql.listen(output, (data) => {
    const [id, result] = data.split("/");
    if (id && result) pending.get(id)?.(result);
  });

  // LISTEN reconnects independently on each side. Only the side-effect-free probe may repeat.
  async function exchange(payload: string) {
    const id = randomUUID();
    const probe = payload === "ping";
    let retry: NodeJS.Timeout | undefined;
    let timeout: NodeJS.Timeout | undefined;
    try {
      return await new Promise<string>((resolve, reject) => {
        pending.set(id, resolve);
        timeout = setTimeout(
          () => reject(new Error("模擬イベントの応答がありません")),
          probe ? 25000 : 5000,
        );
        async function send() {
          try {
            await sql.notify(input, `${id}/${payload}`);
            if (probe && pending.has(id)) retry = setTimeout(send, 250);
          } catch (error) {
            reject(error);
          }
        }
        void send();
      });
    } finally {
      pending.delete(id);
      clearTimeout(timeout);
      clearTimeout(retry);
    }
  }
  return async (guildId, channelId) => {
    if ((await exchange("ping")) !== "pong") throw Error("模擬Gatewayの応答が不正です");
    const result = await exchange(`${guildId}/${channelId}`);
    if (result !== "new" && result !== "skipped") throw Error("模擬イベントを処理できませんでした");
    return result === "new";
  };
}
export async function listenMock(sql: postgres.Sql, deliver: Simulate) {
  await sql.listen(input, (data) => {
    const [id, guildId, channelId] = data.split("/");
    if (!id || !guildId) return;
    const reply = async (result: string) => {
      try {
        await sql.notify(output, `${id}/${result}`);
      } catch {
        console.error("模擬イベントの応答に失敗しました");
      }
    };
    if (guildId === "ping" && !channelId) return void reply("pong");
    if (!channelId) return;
    void deliver(guildId, channelId).then(
      (saved) => reply(saved ? "new" : "skipped"),
      () => reply("error"),
    );
  });
}
