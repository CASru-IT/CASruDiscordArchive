import { EventEmitter } from "node:events";

import { expect, it, vi } from "vitest";
import { connectDiscord } from "./connect.js";

vi.mock("discord.js", async (load) => {
  const original = await load<typeof import("discord.js")>();
  return {
    ...original,
    Client: class extends EventEmitter {
      options = { intents: { has: () => true } };
      ws = Object.assign(new EventEmitter(), { shards });
      guilds = { cache: new Map() };
      isReady = () => true;
      login = async () => this.emit(original.Events.ClientReady, this);
      destroy = async () => {};
    },
  };
});
const shards = new Map<number, { lastPingTimestamp: number }>();

it("接続済みのまま一部の応答が途絶えたら、全接続で確認できた時刻を進めない", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
  const connection = await connectDiscord(
    new Set(),
    "synthetic",
    [],
    async () => true,
    async () => {},
    async () => {},
    () => {},
  );
  try {
    clock.mockReturnValue(90000);
    expect(connection.confirmedAt().getTime()).toBe(1000);
    shards.set(0, { lastPingTimestamp: 80000 });
    shards.set(1, { lastPingTimestamp: -1 });
    expect(connection.confirmedAt().getTime()).toBe(1000);
    shards.set(1, { lastPingTimestamp: 5000 });
    expect(connection.connected()).toBe(true);
    expect(connection.confirmedAt().getTime()).toBe(5000);
    shards.set(0, { lastPingTimestamp: 90000 });
    expect(connection.confirmedAt().getTime()).toBe(5000);
  } finally {
    clock.mockRestore();
    await connection.close();
  }
});
