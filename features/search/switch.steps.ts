import { expect } from "@playwright/test";
import { type Demo, inBot, query, read, request } from "../deployment.ts";
import { Given, Then, When } from "../fixtures.ts";

const chat = "101";
const minutes = "111";
const place = (channel: string) => `guilds/1/channels/${channel}/messages`;
type State = {
  oldIndex: string;
  chatId: string;
  minutesId: string;
  buildingIndex?: string;
  cursor?: string;
  liveId?: string;
  erasedId?: string;
};
const states = new WeakMap<Demo, State>();

function safeName(name: string) {
  if (!/^[a-z0-9-]+$/.test(name)) throw Error(`索引名が不正です: ${name}`);
  return name;
}
function state(demo: Demo) {
  const current = states.get(demo);
  if (!current) throw Error("再構築の前提がありません");
  return current;
}
function buildingName(s: State) {
  if (!s.buildingIndex) throw Error("構築先の索引がありません");
  return safeName(s.buildingIndex);
}
const curl = (demo: Demo, ...args: string[]) =>
  demo.env.compose("exec", "-T", "search", "curl", "-sS", ...args);
const indexStatus = (demo: Demo, name: string) =>
  Number(
    curl(demo, "-o", "/dev/null", "-w", "%{http_code}", `http://localhost:9200/${safeName(name)}`),
  );
const activeIndex = (demo: Demo) =>
  safeName(query(demo, "select name from search_indexes where state='active'"));
const buildingRow = (demo: Demo) =>
  query(
    demo,
    "select name || '|' || coalesce(cursor,'') || '|' || scanned || '|' || initialized from search_indexes where state='building'",
  );
const waiting = (demo: Demo) => Number(query(demo, "select count(*) from search_outbox"));
const expectDelivered = (demo: Demo) => expect.poll(() => waiting(demo)).toBe(0);

async function simulatePost(demo: Demo, channel: string) {
  const before = new Set((await read<{ id: string }[]>(demo, place(channel))).map((m) => m.id));
  expect((await request(demo, "POST", `guilds/1/channels/${channel}/simulate`)).status).toBe(200);
  const added = (await read<{ id: string }[]>(demo, place(channel))).filter(
    (m) => !before.has(m.id),
  );
  expect(added).toHaveLength(1);
  return added[0]?.id ?? "";
}
function runRebuild(demo: Demo) {
  try {
    return { ok: true, output: inBot(demo, "node", "tools/rebuild.ts") };
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (typeof status !== "number" || status === 0) throw error;
    return { ok: false, output: "" };
  }
}
function restartBot(demo: Demo) {
  demo.env.compose("restart", "--timeout", "3", "bot");
  demo.env.compose("up", "--no-deps", "--no-build", "--wait", "--wait-timeout", "210", "bot");
}
function compareIndex(demo: Demo, name: string, ...erased: string[]) {
  return JSON.parse(
    inBot(demo, "node", "tools/rebuild-stage.integration.ts", "compare", safeName(name), ...erased),
  ) as { live: number; erased: number };
}

Given("「雑談」と「議事録」の投稿が検索索引に反映されている", async ({ demo }) => {
  const oldIndex = activeIndex(demo);
  const chatId = await simulatePost(demo, chat);
  const minutesId = await simulatePost(demo, minutes);
  await expectDelivered(demo);
  expect(compareIndex(demo, oldIndex)).toEqual({ live: 2, erased: 0 });
  states.set(demo, { oldIndex, chatId, minutesId });
});

Given("検索索引の再構築を途中まで進めている", async ({ demo }) => {
  const s = state(demo);
  const started = JSON.parse(
    inBot(demo, "node", "tools/rebuild-stage.integration.ts", "partial"),
  ) as { name: string; cursor: string };
  s.buildingIndex = safeName(started.name);
  s.cursor = started.cursor;
  await expectDelivered(demo);
  expect(activeIndex(demo)).toBe(s.oldIndex);
  expect(buildingRow(demo)).toBe(`${s.buildingIndex}|${s.cursor}|false|true`);
});

Given("新しい検索索引への全件投入が完了している", async ({ demo }) => {
  const s = state(demo);
  const started = JSON.parse(
    inBot(demo, "node", "tools/rebuild-stage.integration.ts", "scanned"),
  ) as { name: string };
  s.buildingIndex = safeName(started.name);
  await expectDelivered(demo);
  expect(activeIndex(demo)).toBe(s.oldIndex);
  expect(buildingRow(demo)).toMatch(new RegExp(`^${s.buildingIndex}\\|[^|]+\\|true\\|true$`));
});

When(
  "再構築中に「雑談」の投稿を本人依頼で削除し、「議事録」に新着が届いて編集される",
  async ({ demo }) => {
    const s = state(demo);
    expect(s.chatId).toBeTruthy();
    expect((await request(demo, "POST", `${place(chat)}/${s.chatId}/erasure`)).status).toBe(200);
    s.erasedId = s.chatId;
    s.liveId = await simulatePost(demo, minutes);
  },
);

When("検索索引の再構築を完了する", ({ demo }) => {
  const result = runRebuild(demo);
  expect(result.ok).toBe(true);
  expect(result.output).toContain("照合した索引に切り替えました");
});

Then(
  "参照先が新しい検索索引に切り替わり、消した投稿は消去済みの印だけになり、残りの投稿の全版と添付が新索引にそろう",
  async ({ demo }) => {
    const s = state(demo);
    const next = activeIndex(demo);
    expect(next).toBe(s.buildingIndex);
    expect(next).not.toBe(s.oldIndex);
    expect(buildingRow(demo)).toBe("");
    await expectDelivered(demo);
    const erasedId = s.erasedId;
    const liveId = s.liveId;
    if (!erasedId || !liveId) throw Error("再構築中の変更がありません");
    expect((await request(demo, "GET", `${place(chat)}/${erasedId}`)).status).toBe(404);
    for (const id of [s.minutesId, liveId]) {
      const revisions = await read<{ content: string; attachments: { name: string }[] }[]>(
        demo,
        `${place(minutes)}/${id}`,
      );
      expect(revisions).toHaveLength(2);
      expect(revisions.some((rev) => rev.attachments.some((f) => f.name === "メモ.txt"))).toBe(
        true,
      );
    }
    expect(compareIndex(demo, next, erasedId)).toEqual({ live: 2, erased: 1 });
  },
);

Then("猶予の間は元の索引が残り、猶予を過ぎると元の索引だけが片付く", async ({ demo }) => {
  const s = state(demo);
  const retired = safeName(s.oldIndex);
  const current = activeIndex(demo);
  expect(
    query(
      demo,
      `select state || '|' || (remove_after > now()) from search_indexes where name='${retired}'`,
    ),
  ).toBe("retired|true");
  restartBot(demo);
  expect(query(demo, `select state from search_indexes where name='${retired}'`)).toBe("retired");
  expect(indexStatus(demo, retired)).toBe(200);
  query(
    demo,
    `update search_indexes set remove_after=now() - interval '1 second' where name='${retired}'`,
  );
  restartBot(demo);
  await expect
    .poll(() => query(demo, `select count(*) from search_indexes where name='${retired}'`))
    .toBe("0");
  expect(indexStatus(demo, retired)).toBe(404);
  expect(activeIndex(demo)).toBe(current);
  expect(indexStatus(demo, current)).toBe(200);
});

When("検索が止まっている間に再構築を試みて失敗する", ({ demo }) => {
  demo.env.compose("stop", "--timeout", "5", "search");
  expect(runRebuild(demo).ok).toBe(false);
});

Then("参照先は元の索引のまま維持され、投入済みの構築先と再開位置が残る", ({ demo }) => {
  const s = state(demo);
  expect(activeIndex(demo)).toBe(s.oldIndex);
  expect(buildingRow(demo)).toBe(`${s.buildingIndex}|${s.cursor}|false|true`);
  expect(query(demo, "select count(*) from search_indexes where state='failed'")).toBe("0");
});

When("検索が復帰し、「雑談」に新着が届いて編集される", async ({ demo }) => {
  const s = state(demo);
  demo.env.compose("up", "--no-deps", "--no-build", "--wait", "--wait-timeout", "210", "search");
  s.liveId = await simulatePost(demo, chat);
  await expectDelivered(demo);
});

Then("切り替え前でも元の索引にその投稿が反映される", async ({ demo }) => {
  const s = state(demo);
  if (!s.liveId) throw Error("再構築中の投稿がありません");
  expect(activeIndex(demo)).toBe(s.oldIndex);
  const doc = JSON.parse(
    curl(demo, "-f", `http://localhost:9200/${safeName(s.oldIndex)}/_doc/${s.liveId}`),
  )._source;
  const saved = await read<{ content: string }[]>(demo, `${place(chat)}/${s.liveId}`);
  expect(saved).toHaveLength(2);
  expect(doc).toMatchObject({ id: s.liveId, erased: false, current: 2 });
  expect(doc.versions.map((v: { content: string }) => v.content).sort()).toEqual(
    saved.map((v) => v.content).sort(),
  );
});

Then("同じ構築先が新しい参照先に切り替わり、全投稿が新索引にそろう", async ({ demo }) => {
  const s = state(demo);
  const next = activeIndex(demo);
  expect(next).toBe(s.buildingIndex);
  expect(next).not.toBe(s.oldIndex);
  expect(buildingRow(demo)).toBe("");
  await expectDelivered(demo);
  expect(compareIndex(demo, next)).toEqual({ live: 3, erased: 0 });
});

When("構築先の検索索引が消える", ({ demo }) => {
  const target = buildingName(state(demo));
  expect(curl(demo, "-f", "-X", "DELETE", `http://localhost:9200/${target}`)).toContain(
    '"acknowledged":true',
  );
});

Then("参照先は元の索引のまま維持される", ({ demo }) => {
  const s = state(demo);
  expect(activeIndex(demo)).toBe(s.oldIndex);
  expect(indexStatus(demo, s.oldIndex)).toBe(200);
});

Then("別の新しい検索索引が参照先に切り替わり、全投稿が新索引にそろう", async ({ demo }) => {
  const s = state(demo);
  const next = activeIndex(demo);
  expect(next).not.toBe(s.oldIndex);
  expect(next).not.toBe(s.buildingIndex);
  expect(buildingRow(demo)).toBe("");
  await expectDelivered(demo);
  expect(compareIndex(demo, next)).toEqual({ live: 2, erased: 0 });
});

When("使用中の検索索引が消える", ({ demo }) => {
  const s = state(demo);
  expect(
    curl(demo, "-f", "-X", "DELETE", `http://localhost:9200/${safeName(s.oldIndex)}`),
  ).toContain('"acknowledged":true');
});

When("「議事録」に新着が届いて編集される", async ({ demo }) => {
  state(demo).liveId = await simulatePost(demo, minutes);
});

Then("消えた索引は自動で作られず、検索への反映待ちが残る", async ({ demo }) => {
  const s = state(demo);
  const retries = () =>
    demo.env
      .compose("logs", "--no-color", "bot")
      .split("検索更新の準備または依頼処理を再試行します").length;
  await expect
    .poll(() =>
      Number(query(demo, "select count(*) from search_outbox where last_failure='write'")),
    )
    .toBeGreaterThan(0);
  const before = retries();
  await expect.poll(retries).toBeGreaterThanOrEqual(before + 2);
  expect(indexStatus(demo, s.oldIndex)).toBe(404);
  expect(waiting(demo)).toBeGreaterThan(0);
});

Then(
  "参照先が新しい検索索引に切り替わり、反映待ちがなくなり、全投稿が新索引にそろう",
  async ({ demo }) => {
    const s = state(demo);
    const next = activeIndex(demo);
    expect(next).not.toBe(s.oldIndex);
    expect(buildingRow(demo)).toBe("");
    await expectDelivered(demo);
    expect(compareIndex(demo, next)).toEqual({ live: 3, erased: 0 });
  },
);

When("新しい検索索引に正本にない投稿が紛れ込んだ状態で再構築を終えようとする", ({ demo }) => {
  const target = buildingName(state(demo));
  expect(
    curl(
      demo,
      "-f",
      "-X",
      "PUT",
      "-H",
      "content-type: application/json",
      "-d",
      '{"id":"999","erased":false}',
      `http://localhost:9200/${target}/_doc/999`,
    ),
  ).toContain('"result":"created"');
  expect(runRebuild(demo).ok).toBe(false);
});

Then(
  "参照先は元の索引のまま維持され、失敗した構築先は猶予後に片付くが使用中の索引は残る",
  async ({ demo }) => {
    const s = state(demo);
    const failed = buildingName(s);
    const active = safeName(s.oldIndex);
    expect(activeIndex(demo)).toBe(active);
    expect(buildingRow(demo)).toBe("");
    expect(
      query(
        demo,
        `select state || '|' || (remove_after > now()) from search_indexes where name='${failed}'`,
      ),
    ).toBe("failed|true");
    expect(
      query(demo, `select remove_after is null from search_indexes where name='${active}'`),
    ).toBe("t");
    expect(indexStatus(demo, failed)).toBe(200);
    expect(indexStatus(demo, active)).toBe(200);
    query(
      demo,
      "update search_indexes set remove_after=now() - interval '1 second' where state='failed'",
    );
    restartBot(demo);
    await expect
      .poll(() => query(demo, `select count(*) from search_indexes where name='${failed}'`))
      .toBe("0");
    expect(indexStatus(demo, failed)).toBe(404);
    expect(activeIndex(demo)).toBe(active);
    expect(indexStatus(demo, active)).toBe(200);
    expect(compareIndex(demo, active)).toEqual({ live: 2, erased: 0 });
  },
);
