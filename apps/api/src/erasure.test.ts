import { expect, it } from "vitest";
import { buildApp } from "./app.js";

it("両方の削除に認証と書き込み用ヘッダーを要求する", async () => {
  const app = await buildApp();
  try {
    await app.ready();
    const path = "/api/guilds/{guildId}/channels/{channelId}/messages/{messageId}";
    const spec = app.swagger().paths;
    for (const operation of [spec?.[path]?.delete, spec?.[path + "/erasure"]?.post]) {
      expect(operation?.responses).toMatchObject({
        401: expect.anything(),
        403: expect.anything(),
      });
      expect(operation?.parameters).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ in: "header", name: "x-casru", required: true }),
        ]),
      );
    }
  } finally {
    await app.close();
  }
});
