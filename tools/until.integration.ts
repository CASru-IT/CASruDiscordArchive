import { setTimeout as delay } from "node:timers/promises";

// Resolves on the condition alone. The limit only stops a stuck run and never judges speed.
export async function until(condition: () => boolean | Promise<boolean>, reason: string) {
  const stuck = Date.now() + 300000;
  while (!(await condition())) {
    if (Date.now() > stuck) throw Error("待っている状態になりません: " + reason);
    await delay(200);
  }
}
