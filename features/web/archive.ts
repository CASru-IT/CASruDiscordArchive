import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, type Page } from "@playwright/test";
import { type Demo, query, request } from "../deployment.ts";
import { button } from "./interaction.ts";
import { settings } from "./settings.steps.ts";

export const exportRoute = "**/api/exports";
export const targets = (page: Page) =>
  settings(page).getByRole("list", { name: "書き出す対象" }).getByRole("listitem");
export const outcome = (page: Page) =>
  settings(page).getByRole("region", { name: "書き出しの結果" });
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
export async function saveArchive(page: Page) {
  await expect(save(page)).toBeEnabled();
  const [sent, download] = await Promise.all([
    page.waitForRequest(exportRoute),
    page.waitForEvent("download"),
    save(page).click(),
  ]);
  const archive = openArchive(await download.path(), sent.postDataJSON());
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

const size = 64 * 2 ** 20;
// Far larger than every buffer on the way, so sending waits for this reader. Nothing is timed.
export async function eraseWhileSending(page: Page, demo: Demo, place: string, id: string) {
  const key = randomUUID();
  const fill = `require('node:fs').writeFileSync('/attachments/${key}',require('node:crypto').randomBytes(${size}),{mode:0o600})`;
  demo.env.compose("exec", "-T", "api", "node", "-e", fill);
  query(
    demo,
    `insert into attachments(message_id,id,name,size,status,storage_key) values ('${id}','77','記録.bin',${size},'saved','${key}');
     insert into revision_attachments(message_id,revision,attachment_id) select id,current_revision,'77' from messages where id='${id}'`,
  );
  const response = await request(demo, "POST", "exports", archiveOf(page).sent);
  expect(response.status).toBe(200);
  const reader = response.body?.getReader();
  if (!reader) throw Error("ZIPの応答に本体がありません");
  let received = Buffer.alloc(0);
  const read = async () => {
    const { done, value } = await reader.read();
    if (value) received = Buffer.concat([received, value]);
    return !done;
  };
  while (!received.includes(`files/${id}/77`))
    expect(await read(), "添付の送出が始まる前にZIPが終わった").toBe(true);
  const erased = await request(demo, "POST", `${place}/messages/${id}/erasure`);
  expect(erased.status).toBe(200);
  const rest = async () => {
    const chunks: Uint8Array[] = [];
    for (let next = await reader.read(); !next.done; next = await reader.read())
      chunks.push(next.value);
    return chunks;
  };
  await expect(rest(), "消去後もZIPが最後まで届いた").rejects.toThrow();
  expect(received.includes("manifest.json")).toBe(false);
}
