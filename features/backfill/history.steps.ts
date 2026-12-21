import type { IncomingObservation } from "@casru/archive";
import type { PageCursor } from "@casru/backfill";
import { expect } from "@playwright/test";
import { Then, When } from "../fixtures.ts";

async function exercise(channelId: string, statuses: string[], limit: number, allowed = true) {
  const { consume } = await import("@casru/backfill");
  const results: string[] = [];
  const messages = statuses.map(
    (_, i): Extract<IncomingObservation, { kind: "create" }> => ({
      guildId: "1",
      channelId,
      id: String(1000 - i),
      kind: "create",
      content: "合成",
      author: "合成",
      createdAt: "2015-01-01T00:00:00.000Z",
      reference: null,
    }),
  );
  const start: PageCursor = { before: "1001", scanned: 0, added: 0 };
  const next = await consume(
    start,
    limit,
    messages,
    () => allowed,
    async () => {
      const status = statuses[results.length];
      results.push(String(status));
      return status === "new";
    },
  );
  return { next, results };
}
When(
  "チャンネルの既存・未保存・禁止・未保存の4件とスレッドの1件を各2件指定でたどる",
  async ({ historyPages }) => {
    historyPages.push(
      await exercise("111", ["existing", "new", "blocked", "new"], 2),
      await exercise("112", ["new"], 2),
    );
  },
);
Then(
  "チャンネルは4件走査して2件を追加し、スレッドは1件だけ追加して終端になる",
  async ({ historyPages }) => {
    expect(historyPages).toMatchObject([
      { next: { scanned: 4, added: 2, reason: "limit", before: "997" } },
      { next: { scanned: 1, added: 1, reason: "end", before: "1000" } },
    ]);
  },
);
When(
  "新しい版、未保存の添付、先に届いた新着を通過して未保存の1件を見つける",
  async ({ historyPages }) => {
    historyPages.push(await exercise("111", ["revision", "existing", "existing", "new", "new"], 1));
  },
);
Then("補完と同時の新着は追加件数に含まれない", async ({ historyPages }) => {
  expect(historyPages[0]).toMatchObject({
    next: { scanned: 4, added: 1, reason: "limit" },
    results: ["revision", "existing", "existing", "new"],
  });
});
When("履歴の応答を受け取った時点で閲覧権限がなくなる", async ({ historyPages }) => {
  historyPages.push(await exercise("111", ["new"], 1, false));
});
Then("その応答を保存せず権限不足を示す", async ({ historyPages }) => {
  expect(historyPages[0]).toMatchObject({
    next: { scanned: 0, added: 0, reason: "denied", before: "1001" },
    results: [],
  });
});
