import { expect } from "@playwright/test";
import type { Demo } from "../deployment.ts";
import { query, request } from "../deployment.ts";
import { Then, When } from "../fixtures.ts";

type Reply = { status: number; body: unknown };
type State = { content: string; reply?: Reply };
const states = new WeakMap<Demo, State>();
const place = { guildId: "1", channelId: "101" };
const target = (demo: Demo) => {
  if (!demo.messageId) throw Error("対象の投稿がありません");
  return demo.messageId;
};
const indexed = (demo: Demo) =>
  JSON.parse(
    demo.env.compose(
      ...["exec", "-T", "search", "curl", "-sS"],
      `http://localhost:9200/posts-v1/_doc/${target(demo)}`,
    ),
  )._source;
function stateOf(demo: Demo): State {
  const saved = states.get(demo);
  if (saved) return saved;
  // Keep the text from before the erasure, when the archive can still tell it.
  const content = query(
    demo,
    `select content from message_revisions join messages on id=message_id and revision=current_revision where id='${target(demo)}'`,
  );
  expect(content).not.toBe("");
  const state = { content };
  states.set(demo, state);
  return state;
}

When("管理者が保存した本文で「雑談」を検索する", async ({ demo }) => {
  const state = stateOf(demo);
  const response = await request(demo, "POST", "search", {
    scope: { selection: [{ guildId: place.guildId, nodeId: place.channelId }] },
    condition: { type: "text", value: state.content },
  });
  state.reply = { status: response.status, body: await response.json() };
});
Then("その投稿が見つかり、反映待ちはない", ({ demo }) => {
  const { content, reply } = stateOf(demo);
  expect(reply).toMatchObject({
    status: 200,
    body: {
      ok: true,
      hits: [{ ...place, id: target(demo), content, edited: true, deletedAt: null }],
      nextCursor: null,
      indexPending: false,
    },
  });
});
When("検索への反映を止め、管理者がその「雑談」の投稿を本人依頼で削除する", async ({ demo }) => {
  demo.env.compose("stop", "--timeout", "5", "bot");
  const path = `guilds/${place.guildId}/channels/${place.channelId}/messages/${target(demo)}`;
  expect((await request(demo, "POST", `${path}/erasure`)).status).toBe(200);
});
Then("索引に本文が残っていても投稿は見つからず、反映待ちがあると分かる", ({ demo }) => {
  expect(indexed(demo)).toMatchObject({ id: target(demo), erased: false });
  expect(stateOf(demo).reply).toEqual({
    status: 200,
    body: { ok: true, hits: [], nextCursor: null, indexPending: true },
  });
});
Then("該当なしではなく、検索が使えないと分かる", ({ demo }) => {
  expect(stateOf(demo).reply).toEqual({
    status: 503,
    body: { ok: false, code: "unavailable" },
  });
});
