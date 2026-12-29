import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { type Demo, query } from "../deployment.ts";
import { button } from "./interaction.ts";
import { settings } from "./settings.steps.ts";

export const exportRoute = "**/api/exports";
export const targets = (page: Page) =>
  settings(page).getByRole("list", { name: "書き出す対象" }).getByRole("listitem");
export const outcome = (page: Page) =>
  settings(page).getByRole("region", { name: "書き出しの結果" });
export async function confirmExport(page: Page) {
  await save(page).click();
  await button(page, "保存先を選ぶ").click();
}
export const save = (page: Page) => button(page, "ZIPを保存");

// #68 defines the format in docs/search-export.md. Everything the scenarios read from it is here.
export type Archive = {
  messages: { id: string; versions: { content: string }[] }[];
  manifest: Record<string, unknown>;
  entries: string[];
  text: string;
  file: (name: string) => Buffer;
  // What the screen sent. Replaying it avoids fixing the undecided form for search results.
  sent: unknown;
};
function openArchive(file: string, sent: unknown): Archive {
  const unzip = (...args: string[]) => execFileSync("unzip", args, { maxBuffer: 2 ** 26 });
  const entry = (name: string) => unzip("-p", file, name);
  unzip("-tq", file);
  const messages = entry("messages.json").toString("utf8");
  const manifest = entry("manifest.json").toString("utf8");
  const names = unzip("-Z1", file).toString("utf8").trim();
  return {
    messages: JSON.parse(messages),
    manifest: JSON.parse(manifest),
    entries: names.split("\n"),
    text: [messages, manifest, names].join("\n"),
    file: entry,
    sent,
  };
}
export const ids = (archive: Archive) => archive.messages.map((message) => message.id).sort();

const archives = new WeakMap<Page, Archive>();
export async function installSavePicker(page: Page) {
  await page.evaluate(() => {
    const state = { bytes: [] as number[], committed: false, aborted: false, opened: false };
    Object.assign(window, {
      __archivePicker: state,
      showSaveFilePicker: async () => ({
        createWritable: async () => {
          state.opened = true;
          return {
            write: async (chunk: Uint8Array) => {
              state.bytes.push(...chunk);
            },
            close: async () => {
              state.committed = true;
            },
            abort: async () => {
              state.bytes = [];
              state.aborted = true;
            },
          };
        },
        getFile: async () => {
          if (!state.committed) throw new DOMException("Not found", "NotFoundError");
          return new File([new Uint8Array(state.bytes)], "archive.zip", {
            type: "application/zip",
          });
        },
      }),
    });
  });
}
export async function saveArchive(page: Page) {
  await installSavePicker(page);
  await expect(save(page)).toBeEnabled();
  const [sent] = await Promise.all([page.waitForRequest(exportRoute), confirmExport(page)]);
  await expect
    .poll(() => page.evaluate(() => (window as any).__archivePicker.committed))
    .toBe(true);
  const bytes = await page.evaluate(() => (window as any).__archivePicker.bytes as number[]);
  const file = join(mkdtempSync(join(tmpdir(), "casru-export-")), "archive.zip");
  writeFileSync(file, Buffer.from(bytes));
  const archive = openArchive(file, sent.postDataJSON());
  archives.set(page, archive);
  return archive;
}
export function archiveOf(page: Page) {
  const archive = archives.get(page);
  if (!archive) throw Error("先にZIPを保存してください");
  return archive;
}

export function expectNoSecrets(demo: Demo, { text, entries }: Archive) {
  const keys = query(
    demo,
    "select storage_key from attachments where storage_key is not null",
  ).split("\n");
  expect(keys[0], "保存キーのある添付が用意されていない").toBeTruthy();
  const password = readFileSync(demo.env.adminSecret, "utf8").trim();
  for (const secret of [...keys, password, "/attachments/", "cdn.discordapp.com", "ENOENT"])
    expect(text.includes(secret), "ZIPに保存キー、秘密情報、内部のパスのいずれかがある").toBe(
      false,
    );
  for (const name of entries)
    expect(name).toMatch(/^(?:messages\.json|manifest\.json|files\/\d+\/\d+)$/);
}

// #68 verifies actual server-side interruption. Exercise the resulting network failure in the UI.
export async function eraseDuringExport(page: Page, erase: () => Promise<void>) {
  const downloads: string[] = [];
  const onDownload = (download: import("@playwright/test").Download) =>
    downloads.push(download.suggestedFilename());
  page.on("download", onDownload);
  let captured!: () => void;
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    captured = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    exportRoute,
    async (route) => {
      captured();
      await gate;
      await route.abort("failed");
    },
    { times: 1 },
  );
  try {
    const failed = page.waitForEvent("requestfailed", (request) =>
      request.url().endsWith("/api/exports"),
    );
    await confirmExport(page);
    await ready;
    try {
      await erase();
    } finally {
      release();
    }
    await failed;
    await expect(outcome(page)).toContainText(/失敗|中断|通信できません/);
    await expect(outcome(page)).not.toContainText(/完全に保存|保存が完了/);
    expect(downloads).toEqual([]);
  } finally {
    release();
    page.off("download", onDownload);
  }
}

export async function holdSavePicker(page: Page) {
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
}
