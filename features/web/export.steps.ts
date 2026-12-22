/// <reference lib="dom" />
import { execFileSync } from "node:child_process";
import { expect, type Page } from "@playwright/test";
import type { Message, Revision } from "../../packages/api-client/src/index.js";
import type { Demo } from "../deployment.ts";
import { Given, Then, When } from "../fixtures.ts";
import { button, expectReducedMotion } from "./interaction.ts";
import { choose, settings } from "./settings.steps.ts";

const check = (page: Page, name: string, action: "取得" | "書き出す") =>
  page.getByRole("checkbox", {
    name: action === "取得" ? `${name}を取得` : `${name}を書き出す`,
    exact: true,
  });
const targets = (page: Page) =>
  settings(page).getByRole("list", { name: "書き出す対象" }).getByRole("listitem");
const save = (page: Page) => button(page, "ZIPを保存");
async function mode(page: Page, name: "手動取得" | "書き出し") {
  await expect(button(page, name)).toBeVisible();
  await button(page, name).click();
}

// Names follow apps/bot/src/gateway/servers.ts. Every server has the same channels.
const names: Record<string, string> = {
  1: "CASる",
  2: "学祭準備室",
  3: "制作スタジオ",
  4: "OB・OG交流会",
};
const channels: Record<string, string> = { "01": "雑談", 11: "議事録", 12: "春の展示会" };
const inside = ["101", "111", "112", "201", "301", "412"];
const outside = ["211", "311", "411"];
const unsaved = "301";
const guildOf = (channel: string) => channel.slice(0, 1);
const path = (demo: Demo, channel: string) =>
  `${demo.url}/api/guilds/${guildOf(channel)}/channels/${channel}`;
const headers = { "x-casru": "1" };

async function read<T>(page: Page, url: string): Promise<T> {
  const response = await page.request.get(url);
  expect(response.status()).toBe(200);
  return response.json();
}
const saved = (page: Page, demo: Demo, channel: string) =>
  read<Message[]>(page, `${path(demo, channel)}/messages`);
async function savedIds(page: Page, demo: Demo, places: string[]) {
  const rows = await Promise.all(places.map((place) => saved(page, demo, place)));
  return rows.flat().map((row) => row.id);
}
const openServer = (page: Page, channel: string) =>
  button(page, names[guildOf(channel)] as string).click();

// #68 owns the format. Only the parts agreed in docs/search-export.md are read, all of them here.
type Archive = {
  messages: { id: string; versions: { content: string }[] }[];
  manifest: string;
  entries: string[];
  file: (name: string) => Buffer;
};
function openArchive(file: string): Archive {
  const unzip = (...args: string[]) => execFileSync("unzip", args, { maxBuffer: 2 ** 26 });
  const entry = (name: string) => unzip("-p", file, name);
  unzip("-tq", file);
  return {
    messages: JSON.parse(entry("messages.json").toString("utf8")),
    manifest: entry("manifest.json").toString("utf8"),
    entries: unzip("-Z1", file).toString("utf8").trim().split("\n"),
    file: entry,
  };
}
async function saveArchive(page: Page) {
  await expect(save(page)).toBeEnabled();
  const download = page.waitForEvent("download");
  await save(page).click();
  return openArchive(await (await download).path());
}
const ids = (archive: Archive) => archive.messages.map((message) => message.id).sort();

const archives = new WeakMap<Page, Archive>();
function archiveOf(page: Page) {
  const archive = archives.get(page);
  if (!archive) throw Error("先にZIPを保存してください");
  return archive;
}
const jobs = new WeakMap<Page, string[]>();

When(
  "手動取得で「議事録」を選んでから、書き出しで「お知らせ」と別のサーバーの「雑談」を選ぶ",
  async ({ page }) => {
    const sent: string[] = [];
    jobs.set(page, sent);
    page.on("request", (request) => {
      if (request.method() !== "GET") sent.push(`${request.method()} ${request.url()}`);
    });
    await mode(page, "手動取得");
    await check(page, "議事録", "取得").check();
    await mode(page, "書き出し");
    await expect(check(page, "議事録", "書き出す")).not.toBeChecked();
    await expect(check(page, "議事録", "取得")).toHaveCount(0);
    await check(page, "お知らせ", "書き出す").check();
    await openServer(page, "201");
    await check(page, "雑談", "書き出す").check();
  },
);
async function expectTargets(page: Page) {
  await expect(targets(page)).toHaveCount(2);
  await expect(targets(page).filter({ hasText: /CASる.*コミュニティ.*お知らせ/s })).toHaveCount(1);
  await expect(targets(page).filter({ hasText: /学祭準備室.*コミュニティ.*雑談/s })).toHaveCount(1);
  await expect(save(page)).toBeEnabled();
}
Then(
  "書き出す対象には選んだ2か所だけが所属つきで並び、横スクロールは要らない",
  async ({ page }) => {
    await expectTargets(page);
    await expect(save(page)).toBeInViewport();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true);
  },
);
Then(
  "手動取得に戻ると「議事録」だけが選ばれていて、取得の依頼は送られていない",
  async ({ page }) => {
    await mode(page, "手動取得");
    await expect(settings(page)).toContainText("2か所を選択");
    await expect(check(page, "雑談", "取得")).not.toBeChecked();
    await openServer(page, "101");
    await expect(check(page, "議事録", "取得")).toBeChecked();
    await expect(check(page, "お知らせ", "取得")).not.toBeChecked();
    expect(jobs.get(page)).toEqual([]);
  },
);
Then("動きを減らす設定で切り替えても演出が残らず、書き出す対象も保たれている", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await mode(page, "書き出し");
  await expectTargets(page);
  await expectReducedMotion(settings(page));
});

Given(
  "4つのサーバーの9か所に編集済みの模擬投稿が1件ずつあり、Cの添付は未保存である",
  async ({ page, demo }) => {
    const { request } = page;
    const limit = async (maxBytes: number | null) => {
      const data = { maxBytes, excludedExtensions: [] };
      const response = await request.put(`${demo.url}/api/attachment-policy`, { headers, data });
      expect(response.status()).toBe(200);
    };
    for (const guild of Object.keys(names)) {
      const data = { enabled: true };
      const response = await request.put(`${demo.url}/api/guilds/${guild}`, { headers, data });
      expect(response.status()).toBe(200);
    }
    for (const place of [...inside, ...outside]) {
      if (place === unsaved) await limit(1);
      const response = await request.post(`${path(demo, place)}/simulate`, { headers });
      expect(await response.json()).toEqual({ saved: true });
      if (place === unsaved) await limit(null);
    }
    expect(new Set(await savedIds(page, demo, [...inside, ...outside])).size).toBe(9);
  },
);
When(
  "A全体、Aの「雑談」、Bのカテゴリ、Cの「雑談」、Dの1スレッドを選んでZIPを保存する",
  async ({ page }) => {
    await mode(page, "書き出し");
    await openServer(page, "101");
    await check(page, "雑談", "書き出す").check();
    await check(page, "CASる全体", "書き出す").check();
    await openServer(page, "201");
    await check(page, "コミュニティ", "書き出す").check();
    await openServer(page, "301");
    await check(page, "雑談", "書き出す").check();
    await openServer(page, "412");
    await check(page, "春の展示会", "書き出す").check();
    archives.set(page, await saveArchive(page));
  },
);
Then("選んだ6か所の投稿IDが、API、画面、ZIPで過不足なく一致する", async ({ page, demo }) => {
  const expected = (await savedIds(page, demo, inside)).sort();
  expect(expected).toHaveLength(6);
  const seen: string[] = [];
  for (const place of inside) {
    await openServer(page, place);
    await choose(page, channels[place.slice(1)] as string);
    const visible = () =>
      page
        .getByRole("article")
        .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-message-id")));
    await expect.poll(visible).toEqual(await savedIds(page, demo, [place]));
    seen.push(...((await visible()) as string[]));
  }
  expect(seen.sort()).toEqual(expected);
  // Compared as lists, so a post written twice fails too.
  expect(ids(archiveOf(page))).toEqual(expected);
});
Then(
  "編集前の版と添付をZIPから読め、未保存の添付があることを画面とZIPで確かめられる",
  async ({ page, demo }) => {
    const archive = archiveOf(page);
    for (const place of ["101", unsaved]) {
      const [id] = await savedIds(page, demo, [place]);
      const url = `${path(demo, place)}/messages/${id}`;
      const versions = await read<Revision[]>(page, url);
      expect(versions).toHaveLength(2);
      const written = archive.messages.find((message) => message.id === id)?.versions ?? [];
      const contents = (list: { content: string }[]) => list.map((v) => v.content).sort();
      expect(contents(written)).toEqual(contents(versions));
      const [file] = versions.flatMap((version) => version.attachments);
      const name = `files/${id}/${file?.id}`;
      if (place === unsaved) {
        expect(file?.status).toBe("oversize");
        expect(archive.entries).not.toContain(name);
        expect(archive.manifest).toContain(id);
        continue;
      }
      expect(file?.status).toBe("saved");
      expect(archive.entries.filter((entry) => entry === name)).toHaveLength(1);
      const body = await page.request.get(`${url}/attachments/${file?.id}`);
      expect(archive.file(name).equals(await body.body())).toBe(true);
    }
    // The screen either counts what is missing or points to the list in the ZIP.
    await expect(settings(page)).toContainText(/添付\D*1件|manifest\.json/);
  },
);
When(
  "別の管理者が書き出した投稿を1件消去してから、同じ対象をもう一度保存する",
  async ({ page, demo }) => {
    const [id] = await savedIds(page, demo, ["101"]);
    demo.messageId = id ?? null;
    expect(ids(archiveOf(page))).toContain(id);
    const response = await page.request.post(`${path(demo, "101")}/messages/${id}/erasure`, {
      headers,
    });
    expect(response.status()).toBe(200);
    demo.jobId = ids(archiveOf(page)).join();
    archives.set(page, await saveArchive(page));
  },
);
Then("消去した投稿だけがZIPからなくなる", ({ page, demo }) => {
  const archive = archiveOf(page);
  const erased = demo.messageId as string;
  const before = (demo.jobId as string).split(",");
  expect(ids(archive)).toEqual(before.filter((id) => id !== erased));
  expect(archive.manifest).not.toContain(erased);
  expect(archive.entries.filter((entry) => entry.includes(erased))).toEqual([]);
});
