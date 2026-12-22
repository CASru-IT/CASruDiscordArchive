import { expect } from "@playwright/test";
import { type Demo, inBot, read, request } from "../deployment.ts";
import { Then, When } from "../fixtures.ts";

const minutes = "111";
type TimelinePost = { id: string; content: string; edited: boolean };
type HistoryVersion = {
  content: string;
  at: string;
  current: boolean;
  attachments: { id: string; status: string }[];
};
type RunResult = { statuses: string[]; times: string[] };

const place = `guilds/1/channels/${minutes}/messages`;
const run = (demo: Demo, action: string, id: string): RunResult =>
  JSON.parse(inBot(demo, "node", "tools/versions.integration.ts", action, minutes, id));

When(
  "「議事録」の未保存の投稿に編集通知が届き、その後に作成通知が届く",
  async ({ demo, versions }) => {
    const id = "9401";
    demo.messageId = id;
    const first = run(demo, "edit-only", id);
    expect((await request(demo, "GET", `${place}/${id}`)).status).toBe(404);
    const second = run(demo, "create-only", id);
    versions.statuses.push(...first.statuses, ...second.statuses);
    versions.times.push(...first.times, ...second.times);
  },
);
Then("最初の編集通知は見送られ、作成された投稿を1版として読める", async ({ demo, versions }) => {
  expect(versions.statuses).toEqual(["skipped", "new"]);
  const id = demo.messageId;
  expect(await read<HistoryVersion[]>(demo, `${place}/${id}`)).toMatchObject([
    { content: "初版", current: true, at: versions.times[1] },
  ]);
  expect(await read<TimelinePost[]>(demo, place)).toMatchObject([
    { id, content: "初版", edited: false },
  ]);
});

When(
  "「議事録」で編集済みの投稿が先に届き、その後に新しい編集と遅れた初版が届く",
  ({ demo, versions }) => {
    const id = "9402";
    demo.messageId = id;
    const result = run(demo, "late-create", id);
    versions.statuses.push(...result.statuses);
    versions.times.push(...result.times);
  },
);
Then("一覧には新しい版が表示され、履歴に新しい順で3版とも残る", async ({ demo, versions }) => {
  expect(versions.statuses).toEqual(["new", "revision", "revision"]);
  const [t1, t2, t3] = versions.times;
  const id = demo.messageId;
  expect(await read<TimelinePost[]>(demo, place)).toMatchObject([
    { id, content: "最新の版", edited: true },
  ]);
  expect(await read<HistoryVersion[]>(demo, `${place}/${id}`)).toMatchObject([
    { content: "最新の版", current: true, at: t3 },
    { content: "編集済みの版", current: false, at: t2 },
    { content: "遅れた初版", current: false, at: t1 },
  ]);
});

When(
  "「議事録」の添付付き投稿で後の編集より前に起きた添付削除と本文変更が遅れて届く",
  ({ demo, versions }) => {
    const id = "9403";
    demo.messageId = id;
    const result = run(demo, "late-partial", id);
    versions.statuses.push(...result.statuses);
    versions.times.push(...result.times);
  },
);
Then(
  "省略した項目だけが後の版に補正され、初版の添付と明示した内容は保たれる",
  async ({ demo, versions }) => {
    expect(versions.statuses).toEqual(["new", "revision", "revision", "revision", "revision"]);
    const [t1, t2, t3, t35, t4] = versions.times;
    const id = demo.messageId;
    expect(await read<HistoryVersion[]>(demo, `${place}/${id}`)).toMatchObject([
      { content: "差し替え", current: true, at: t4, attachments: [] },
      { content: "差し替え", current: false, at: t35, attachments: [] },
      { content: "更新後", current: false, at: t3, attachments: [] },
      { content: "初版", current: false, at: t2, attachments: [] },
      {
        content: "初版",
        current: false,
        at: t1,
        attachments: [{ id: "11", status: "saved" }],
      },
    ]);
    const file = await request(demo, "GET", `${place}/${id}/attachments/11`);
    expect(file.status).toBe(200);
    expect(await file.text()).toBe("AB");
  },
);
