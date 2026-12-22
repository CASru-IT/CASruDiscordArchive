/// <reference lib="dom" />
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { Message, Revision } from "../../packages/api-client/src/index.js";
import type { Demo } from "../deployment.ts";
import { Given, Then, When } from "../fixtures.ts";
import {
  archiveOf,
  eraseDuringExport,
  expectNoSecrets,
  exportRoute,
  ids,
  installSavePicker,
  outcome,
  save,
  saveArchive,
  targets,
} from "./archive.ts";
import { button, expectReducedMotion, holdResponse } from "./interaction.ts";
import { choose, settings } from "./settings.steps.ts";

const check = (page: Page, name: string, action: "取得" | "書き出す") =>
  page.getByRole("checkbox", {
    name: action === "取得" ? `${name}を取得` : `${name}を書き出す`,
    exact: true,
  });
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
async function attached(page: Page, demo: Demo, place: string) {
  const [id] = await savedIds(page, demo, [place]);
  if (!id) throw Error("模擬投稿がありません");
  const url = `${path(demo, place)}/messages/${id}`;
  const versions = await read<Revision[]>(page, url);
  expect(versions).toHaveLength(2);
  const [file] = versions.flatMap((version) => version.attachments);
  if (!file) throw Error("模擬投稿に添付がありません");
  return { id, url, versions, file };
}
const openServer = (page: Page, channel: string) =>
  button(page, names[guildOf(channel)] as string).click();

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
    await saveArchive(page);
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
  const archive = archiveOf(page);
  expect(ids(archive)).toEqual(expected);
  const selection = archive.manifest.selection as { guildId: string; nodeId: string | null }[];
  const required = [
    { guildId: "1", nodeId: null },
    { guildId: "2", nodeId: "200" },
    { guildId: "3", nodeId: "301" },
    { guildId: "4", nodeId: "412" },
  ];
  expect(selection).toEqual(expect.arrayContaining(required));
  expect(selection.filter((item) => !(item.guildId === "1" && item.nodeId === "101"))).toHaveLength(
    required.length,
  );
  expect(new Set(selection.map((item) => `${item.guildId}:${item.nodeId}`)).size).toBe(
    selection.length,
  );
  expect(archive.manifest).toMatchObject({ version: 1, source: "hierarchy", includeThreads: true });
});
Then("編集前の版と保存済みの添付をZIPから読め、秘密情報は含まれない", async ({ page, demo }) => {
  const archive = archiveOf(page);
  const { id, url, versions, file } = await attached(page, demo, "101");
  const written = archive.messages.find((message) => message.id === id)?.versions ?? [];
  const contents = (list: { content: string }[]) => list.map((v) => v.content).sort();
  expect(contents(written)).toEqual(contents(versions));
  const name = `files/${id}/${file.id}`;
  expect(file.status).toBe("saved");
  expect(archive.entries.filter((entry) => entry === name)).toHaveLength(1);
  const body = await page.request.get(`${url}/attachments/${file.id}`);
  expect(archive.file(name).equals(await body.body())).toBe(true);
  expectNoSecrets(demo, archive);
});
Then(
  "サイズ超過で保存していない添付が1件あると、画面とZIPのどちらでも分かる",
  async ({ page, demo }) => {
    const { manifest, entries } = archiveOf(page);
    const { id, file } = await attached(page, demo, unsaved);
    expect(file.status).toBe("oversize");
    expect(entries).not.toContain(`files/${id}/${file.id}`);
    expect(manifest).toMatchObject({
      version: 1,
      source: "hierarchy",
      complete: false,
      missingAttachments: [
        { messageId: id, attachmentId: file.id, name: file.name, status: "oversize" },
      ],
    });
    await expect(outcome(page)).toContainText(/添付/);
    await expect(outcome(page)).toContainText(/サイズ超過\D*1件|1件\D*サイズ超過/);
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
    await saveArchive(page);
  },
);
Then("消去した投稿だけがZIPからなくなる", ({ page, demo }) => {
  const archive = archiveOf(page);
  const erased = demo.messageId as string;
  const before = (demo.jobId as string).split(",");
  expect(ids(archive)).toEqual(before.filter((id) => id !== erased));
  expect(archive.text).not.toContain(erased);
});

When("書き出し中に投稿が消去され、通信が中断する", async ({ page, demo }) => {
  const [id] = await savedIds(page, demo, ["111"]);
  expect(id).toBeTruthy();
  await eraseDuringExport(page, async () => {
    const response = await page.request.post(`${path(demo, "111")}/messages/${id}/erasure`, {
      headers,
    });
    expect(response.status()).toBe(200);
  });
});
Then("失敗が表示され、消去した投稿は次の書き出しに含まれない", async ({ page, demo }) => {
  expect(await savedIds(page, demo, ["111"])).toEqual([]);
  const again = await saveArchive(page);
  expect(ids(again)).toEqual((await savedIds(page, demo, inside)).sort());
});

type Late = {
  settle: () => Promise<unknown>;
  downloads: string[];
};
const pending = new WeakMap<Page, Late>();
const login = (page: Page) => page.getByRole("heading", { name: "管理画面にログイン" });
When("「議事録」を書き出し、応答が届く前にログアウトする", async ({ page }) => {
  const downloads: string[] = [];
  page.on("download", (download) => downloads.push(download.suggestedFilename()));
  await mode(page, "書き出し");
  await check(page, "議事録", "書き出す").check();
  await expect(targets(page)).toHaveCount(2);
  await installSavePicker(page);
  const cancelled = page.waitForEvent("requestfailed", (r) => r.url().endsWith("/api/exports"));
  const held = await holdResponse(page, exportRoute);
  await save(page).click();
  await held.ready;
  await button(page, "ログアウト").click();
  await expect(login(page)).toBeVisible();
  expect(await targets(page).count()).toBe(0);
  expect(await outcome(page).count()).toBe(0);
  expect(downloads).toEqual([]);
  pending.set(page, {
    downloads,
    settle: async () => {
      await cancelled;
      await held.releaseAfterFailure();
    },
  });
});
async function expectNothingLeft(page: Page) {
  await expect(login(page)).toBeVisible();
  await expect(page.getByText("春の展示会")).toHaveCount(0);
  await expect(page.getByText("書き出す対象")).toHaveCount(0);
}
Then("直ちに書き出す対象が消え、遅れて応答が届いても対象もZIPも現れない", async ({ page }) => {
  const late = pending.get(page);
  if (!late) throw Error("応答を保留していません");
  await late.settle();
  await expectNothingLeft(page);
  await expect(targets(page)).toHaveCount(0);
  await expect(outcome(page)).toHaveCount(0);
  expect(late.downloads).toEqual([]);
  expect(await page.evaluate(() => (window as any).__archivePicker)).toMatchObject({
    committed: false,
    bytes: [],
  });
});
Then("ログインし直しても、前の対象と結果は残っていない", async ({ page, demo }) => {
  // Reloading would clear any leftover by itself.
  await page.getByLabel("パスワード").fill(readFileSync(demo.env.adminSecret, "utf8").trim());
  await button(page, "ログイン").click();
  await mode(page, "書き出し");
  await expect(check(page, "議事録", "書き出す")).not.toBeChecked();
  await expect(targets(page)).toHaveCount(0);
  await expect(outcome(page)).toHaveText("");
  await expect(save(page)).toBeDisabled();
  expect(pending.get(page)?.downloads).toEqual([]);
});

When("「議事録」の書き出しで通信が失敗する", async ({ page }) => {
  await mode(page, "書き出し");
  await check(page, "議事録", "書き出す").check();
  await installSavePicker(page);
  await page.route(exportRoute, (route) => route.abort("failed"), { times: 1 });
  const failed = page.waitForEvent("requestfailed", (request) =>
    request.url().endsWith("/api/exports"),
  );
  await save(page).click();
  await failed;
});
Then("書き出しの失敗が分かり、完全保存とは表示されない", async ({ page }) => {
  await expect(outcome(page)).toContainText(/失敗|中断|通信/);
  await expect(outcome(page)).not.toContainText(/完全に保存|保存が完了|保存しました/);
  expect(await page.evaluate(() => (window as any).__archivePicker)).toMatchObject({
    committed: false,
    bytes: [],
  });
});

When("「議事録」の書き出しで欠損情報のないmanifestを含むZIPを受け取る", async ({ page }) => {
  const directory = mkdtempSync(join(process.cwd(), ".export-fixture-"));
  let zip: Buffer;
  try {
    writeFileSync(join(directory, "messages.json"), "[]");
    writeFileSync(
      join(directory, "manifest.json"),
      JSON.stringify({
        version: 1,
        source: "hierarchy",
        exportedAt: "2026-01-01T00:00:00.000Z",
        selection: [{ guildId: "1", nodeId: "111" }],
        includeThreads: true,
        places: [],
        messageCount: 0,
        fileCount: 0,
      }),
    );
    zip = execFileSync("zip", ["-q", "-", "manifest.json", "messages.json"], { cwd: directory });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  await mode(page, "書き出し");
  await check(page, "議事録", "書き出す").check();
  await page.route(
    exportRoute,
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/zip",
        headers: { "content-disposition": 'attachment; filename="archive.zip"' },
        body: zip,
      }),
    { times: 1 },
  );
  const response = page.waitForResponse((result) => result.url().endsWith("/api/exports"));
  const archive = await saveArchive(page);
  expect((await response).status()).toBe(200);
  expect(archive.manifest).not.toHaveProperty("complete");
  expect(archive.manifest).not.toHaveProperty("missingAttachments");
  expect(archive.manifest).not.toHaveProperty("indexPending");
  expect(archive.messages).toEqual([]);
});
Then("ZIPを保存でき、欠損の有無は不明と分かりmanifestの確認を案内する", async ({ page }) => {
  await expect(outcome(page)).toContainText(/不明|分から|わから|判別でき|確認でき/);
  await expect(outcome(page)).toContainText(/manifest\.json/);
  await expect(outcome(page)).toContainText(/確認/);
  await expect(outcome(page)).not.toContainText(/完全に保存|保存が完了|欠損なし|欠けなし/);
});

When("保存先の選択を保留する", async ({ page }) => {
  await mode(page, "書き出し");
  await check(page, "議事録", "書き出す").check();
  await installSavePicker(page);
  await page.evaluate(() => {
    const original = (window as any).showSaveFilePicker;
    (window as any).__pickerRequests = 0;
    (window as any).showSaveFilePicker = () =>
      new Promise((resolve, reject) => {
        (window as any).__pickerRequests++;
        (window as any).__pickerRelease = async (cancel: boolean) =>
          cancel ? reject(new DOMException("cancel", "AbortError")) : resolve(await original());
      });
  });
  await save(page).click();
  await expect.poll(() => page.evaluate(() => (window as any).__pickerRequests)).toBe(1);
});
Then("別の対象を変更できない", async ({ page }) => {
  await expect(check(page, "お知らせ", "書き出す")).toBeDisabled();
  await expect(button(page, "書き出し中…")).toBeDisabled();
});
When("保存先の選択をキャンセルする", async ({ page }) => {
  await page.evaluate(() => (window as any).__pickerRelease(true));
});
Then("別の対象を変更できる", async ({ page }) => {
  await expect(check(page, "お知らせ", "書き出す")).toBeEnabled();
  await check(page, "お知らせ", "書き出す").check();
  await expect(check(page, "お知らせ", "書き出す")).toBeChecked();
});
When("保存先の選択中にログアウトして選択を返す", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/api/exports")) requests.push(request.url());
  });
  (pending as any).set(page, { requests });
  await button(page, "ログアウト").click();
  await expect(login(page)).toBeVisible();
  await page.evaluate(() => (window as any).__pickerRelease(false));
});
Then("書き出しの通信も保存も行われない", async ({ page }) => {
  expect((pending as any).get(page).requests).toEqual([]);
  expect(await page.evaluate(() => (window as any).__archivePicker)).toMatchObject({
    committed: false,
    bytes: [],
    opened: false,
  });
});

When("書き出しで閉じたカテゴリを選び、右設定を閉じて再び開く", async ({ page }) => {
  await mode(page, "書き出し");
  await button(page, "コミュニティを閉じる").click();
  await check(page, "コミュニティ", "書き出す").check();
  await button(page, "保存設定を閉じる").click();
  await expect(
    page
      .locator(".target-check")
      .filter({ has: page.locator('input[aria-label="コミュニティを書き出す"]') }),
  ).toHaveAttribute("inert", "");
  await button(page, "コミュニティ").click();
});
Then("カテゴリの選択は保たれ、閉じた右設定ではチェックを操作できない", async ({ page }) => {
  await expect(check(page, "コミュニティ", "書き出す")).toBeChecked();
});
Then(
  "3つのモードを連続して切り替えても選択とフォーカスを保ち、動きの軽減時にも操作できる",
  async ({ page }) => {
    for (const name of ["保存設定", "手動取得", "書き出し"] as const) {
      await button(page, name).focus();
      await page.keyboard.press("Enter");
      await expect(button(page, name)).toBeFocused();
      await expect(button(page, name)).toHaveAttribute("aria-pressed", "true");
    }
    await expect(check(page, "コミュニティ", "書き出す")).toBeChecked();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await button(page, "手動取得").click();
    await button(page, "書き出し").click();
    await expect(check(page, "コミュニティ", "書き出す")).toBeChecked();
    await expectReducedMotion(settings(page));
  },
);

When("書き出し画面の切替を途中で停止して状態を測り、切替を割り込む", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await mode(page, "書き出し");
  const panel = page.locator(".management-pane.export");
  const samples = await panel.evaluate(async (element) => {
    const animations = element.getAnimations({ subtree: false });
    if (!animations.length) throw new Error("書き出しパネルのアニメーションがない");
    animations.forEach((animation) => {
      animation.pause();
    });
    await Promise.all(animations.map((animation) => animation.ready));
    const sample = (fraction: number) => {
      for (const animation of animations) {
        const duration = Number(animation.effect?.getComputedTiming().duration);
        animation.currentTime = duration * fraction;
      }
      const rect = element.getBoundingClientRect();
      return {
        x: rect.x,
        opacity: Number(getComputedStyle(element).opacity),
        inert: element.hasAttribute("inert"),
        hidden: element.getAttribute("aria-hidden"),
      };
    };
    return [sample(0), sample(0.5), sample(1)];
  });
  expect(samples[0]!.x).not.toBe(samples[2]!.x);
  expect(samples[1]!.x).not.toBe(samples[0]!.x);
  expect(samples[1]!.x).not.toBe(samples[2]!.x);
  expect(samples.every((sample) => !sample.inert && sample.hidden === "false")).toBe(true);
  await test
    .info()
    .attach("panel-samples", { body: JSON.stringify(samples), contentType: "application/json" });
  await panel.evaluate((element) =>
    element.getAnimations({ subtree: false }).forEach((animation) => {
      animation.currentTime = Number(animation.effect?.getComputedTiming().duration) / 2;
    }),
  );
  await page.screenshot({ path: test.info().outputPath("export-panel-transition.png") });
  await panel.evaluate((element) =>
    element.getAnimations({ subtree: false }).forEach((animation) => {
      animation.finish();
    }),
  );
  await button(page, "手動取得").click();
  await button(page, "書き出し").click();
});
Then("表示中だけが操作可能で、軽減設定でも書き出しに復帰できる", async ({ page }) => {
  await expect(page.locator(".management-pane.export")).not.toHaveAttribute("inert", "");
  await expect(page.locator(".management-pane.manual")).toHaveAttribute("inert", "");
  await button(page, "書き出し").focus();
  await expect(button(page, "書き出し")).toBeFocused();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await button(page, "手動取得").click();
  await button(page, "書き出し").click();
  await expectReducedMotion(settings(page));
});
