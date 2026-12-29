import { expect } from "@playwright/test";
import { Then, When } from "../fixtures.ts";
import { button } from "./interaction.ts";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const files = [
  { id: "1", name: "photo.PNG", size: 70, status: "saved" },
  { id: "2", name: "notes.txt", size: 12, status: "saved" },
  { id: "3", name: "big.jpg", size: 9000, status: "oversize" },
  { id: "4", name: "SPOILER_end.png", size: 70, status: "saved" },
];

When("画像とほかのファイルと保存できなかった添付のある投稿を開く", async ({ page }) => {
  // Served as the API serves a download, under the page's own security policy.
  await page.route(/\/attachments\/[14]$/, (route) =>
    route.fulfill({
      body: png,
      headers: {
        "content-type": "application/octet-stream",
        "content-disposition": "attachment",
        "x-content-type-options": "nosniff",
      },
    }),
  );
  await page.route("**/messages", async (route) => {
    const response = await route.fetch();
    const rows = (await response.json()) as object[];
    await route.fulfill({ response, json: rows.map((row) => ({ ...row, attachments: files })) });
  });
  await page
    .getByRole("navigation", { name: "チャンネル" })
    .getByRole("button", { name: "議事録", exact: true })
    .click();
  await page.getByRole("switch", { name: "新着を保存" }).click();
  await button(page, "模擬投稿を送る").click();
});
Then("画像が表示され、ほかのファイルは受け取れて、失敗した添付は理由が分かる", async ({ page }) => {
  const post = page.getByRole("article");
  const image = post.getByRole("img", { name: "photo.PNG" });
  await expect.poll(() => image.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBe(1);
  const downloads: string[] = [];
  page.on("download", (d) => downloads.push(d.suggestedFilename()));
  const id = await post.getAttribute("data-message-id");
  await expect(post.getByRole("link", { name: "Discordで開く" })).toHaveAttribute(
    "href",
    new RegExp("/111/" + id + "$"),
  );
  await image.click();
  const preview = page.getByRole("dialog", { name: "photo.PNG" });
  await expect(preview.getByRole("link", { name: "ダウンロード" })).toHaveAttribute(
    "download",
    "photo.PNG",
  );
  await page.keyboard.press("Escape");
  await expect(preview).toBeHidden();
  expect(downloads).toEqual([]);
  await expect(post.getByRole("link", { name: /notes\.txt/ })).toHaveAttribute(
    "download",
    "notes.txt",
  );
  await expect(post).toContainText("big.jpg");
  await expect(post).toContainText("サイズ超過");
  await expect(post.getByRole("link", { name: /big\.jpg/ })).toHaveCount(0);
  // A spoiler is covered until the reader asks for it.
  const spoiler = post.getByRole("img", { name: "SPOILER_end.png" });
  const cover = post.getByRole("button", { name: "ネタバレを表示" });
  await expect(spoiler).toHaveCSS("filter", /blur/);
  await cover.click();
  await expect(spoiler).toHaveCSS("filter", "none");
  await expect(cover).toHaveCount(0);
  await expect(spoiler.locator("..")).toHaveCSS("pointer-events", "auto");
  await spoiler.click();
  await expect(page.getByRole("dialog", { name: "SPOILER_end.png" })).toBeVisible();
});

Then("画像がまだない間は名前を表示し、次の反映で画像に変わる", async ({ page }) => {
  let saved = false;
  await page.route("**/api/emojis/5", (route) =>
    saved
      ? route.fulfill({ body: png, contentType: "image/png" })
      : route.fulfill({ status: 404, body: "" }),
  );
  await page.route("**/messages", async (route) => {
    const response = await route.fetch();
    const rows = (await response.json()) as object[];
    await route.fulfill({ response, json: rows.map((row) => ({ ...row, content: "<:ok:5>" })) });
  });
  await page
    .getByRole("navigation", { name: "チャンネル" })
    .getByRole("button", { name: "議事録", exact: true })
    .click();
  await page.getByRole("switch", { name: "新着を保存" }).click();
  await button(page, "模擬投稿を送る").click();
  const posts = page.getByRole("article");
  await expect(posts).toContainText(":ok:");
  saved = true;
  await button(page, "模擬投稿を送る").click();
  await expect(posts).toHaveCount(2);
  await expect(posts.getByRole("img", { name: ":ok:" })).toHaveCount(2);
});
