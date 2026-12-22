import { expect } from "@playwright/test";
import { type Demo, inBot, query, read, request } from "../deployment.ts";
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
    expect(
      query(
        demo,
        `select (select count(*) from messages where id='${id}') + (select count(*) from message_revisions where message_id='${id}') + (select count(*) from search_outbox where message_id='${id}')`,
      ),
    ).toBe("0");
    const second = run(demo, "create-only", id);
    versions.statuses.push(...first.statuses, ...second.statuses);
    versions.times.push(...first.times, ...second.times);
  },
);
Then(
  "最初の編集通知は見送られて保存先に記録されず、作成された投稿を1版として読める",
  async ({ demo, versions }) => {
    expect(versions.statuses).toEqual(["skipped", "new"]);
    const id = demo.messageId;
    expect(await read<HistoryVersion[]>(demo, `${place}/${id}`)).toMatchObject([
      { content: "初版", current: true, at: versions.times[1] },
    ]);
    expect(await read<TimelinePost[]>(demo, place)).toMatchObject([
      { id, content: "初版", edited: false },
    ]);
  },
);

When(
  "「議事録」で編集済みの投稿が先に届き、新しい編集と同じ時刻の別本文と遅れた初版が届く",
  ({ demo, versions }) => {
    const id = "9402";
    demo.messageId = id;
    const result = run(demo, "late-create", id);
    versions.statuses.push(...result.statuses);
    versions.times.push(...result.times);
  },
);
Then(
  "一覧には同時刻の後着版が表示され、履歴に新しい順で4版とも残る",
  async ({ demo, versions }) => {
    expect(versions.statuses).toEqual(["new", "revision", "revision", "revision"]);
    const [t1, t2, t3] = versions.times;
    const id = demo.messageId;
    expect(await read<TimelinePost[]>(demo, place)).toMatchObject([
      { id, content: "同時刻の後着版", edited: true },
    ]);
    expect(await read<HistoryVersion[]>(demo, `${place}/${id}`)).toMatchObject([
      { content: "同時刻の後着版", current: true, at: t3 },
      { content: "最新の版", current: false, at: t3 },
      { content: "編集済みの版", current: false, at: t2 },
      { content: "遅れた初版", current: false, at: t1 },
    ]);
  },
);

When(
  "「議事録」の添付付き投稿で空本文と手動取得で確定した版を含めて途中の編集が遅れて届く",
  ({ demo, versions }) => {
    const id = "9403";
    demo.messageId = id;
    const result = run(demo, "late-partial", id);
    versions.statuses.push(...result.statuses);
    versions.times.push(...result.times);
  },
);
Then(
  "省略した項目だけが後の版に補正され、空本文と手動取得で確定した版と初版の添付は保たれる",
  async ({ demo, versions }) => {
    expect(versions.statuses).toEqual([
      "new",
      "revision",
      "revision",
      "revision",
      "revision",
      "revision",
      "existing",
      "revision",
      "existing",
      "revision",
      "revision",
      "revision",
      "revision",
    ]);
    const [t1, t2, t3, t35, t4, t5, t6, t65, t7, t75, t8] = versions.times;
    const id = demo.messageId;
    const saved = [{ id: "11", status: "saved" }];
    expect(await read<HistoryVersion[]>(demo, `${place}/${id}`)).toMatchObject([
      { content: "確定版", current: true, at: t8, attachments: [] },
      { content: "基準", current: false, at: t75, attachments: saved },
      { content: "基準", current: false, at: t7, attachments: [] },
      { content: "遅着本文", current: false, at: t65, attachments: [] },
      { content: "基準", current: false, at: t6, attachments: [] },
      { content: "", current: false, at: t5, attachments: [] },
      { content: "差し替え", current: false, at: t4, attachments: [] },
      { content: "差し替え", current: false, at: t35, attachments: [] },
      { content: "更新後", current: false, at: t3, attachments: [] },
      { content: "初版", current: false, at: t2, attachments: [] },
      { content: "初版", current: false, at: t1, attachments: saved },
    ]);
    const file = await request(demo, "GET", `${place}/${id}/attachments/11`);
    expect(file.status).toBe(200);
    expect(await file.text()).toBe("AB");
  },
);
