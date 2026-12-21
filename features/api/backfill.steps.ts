import { expect } from "@playwright/test";
import { Then, When } from "../fixtures.ts";
import { adminRequest, asAdministrator } from "./administrator.ts";

When("管理者が2サーバーの履歴を「{word}」で依頼する", async ({ backfill }, value: string) => {
  const requestId = "bcc032fa-3771-432d-8d4f-37b146a60ecb";
  const selection =
    value === "選択なし"
      ? []
      : [
          { guildId: "1", nodeId: "110" },
          { guildId: "2", nodeId: null },
        ];
  const limit =
    value === "全期間" || value === "選択なし"
      ? null
      : value === "未指定"
        ? undefined
        : Number(value);
  const payload = { requestId, selection, limit };
  const app = await asAdministrator({
    requestJob: async (request: unknown) => {
      backfill.requests.push(request);
      return { id: requestId };
    },
  });
  try {
    const res = await app.inject({
      ...adminRequest,
      method: "POST",
      url: "/api/backup-jobs",
      payload,
    });
    backfill.status = res.statusCode;
    if (res.statusCode === 202) {
      expect(res.json()).toEqual({ id: requestId });
      expect(backfill.requests).toEqual([payload]);
    }
  } finally {
    await app.close();
  }
});
Then(
  "受付結果は{int}で、保存先に渡った依頼は{int}件である",
  async ({ backfill }, status: number, count: number) => {
    expect(backfill.status).toBe(status);
    expect(backfill.requests).toHaveLength(count);
  },
);
