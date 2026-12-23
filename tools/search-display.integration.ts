/// <reference lib="dom" />
import { strict as assert } from "node:assert";
import { chromium } from "@playwright/test";

export async function display(
  url: string,
  cookie: string,
  count: number,
  rounds: number,
  save: () => Promise<void>,
) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const split = cookie.indexOf("=");
    await page
      .context()
      .addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url }]);
    const input = page.getByRole("combobox", { name: "投稿を検索" });
    const reports = [];
    for (const [query, stride, targetMs] of [
      ["学祭", 2, 1000],
      ["学祭 from:担当0", 4, 2000],
      ["花見 history:true", 5, 3000],
    ] as const) {
      const expected = Array.from({ length: 100 }, (_, i) => String(count - i * stride));
      const times: number[] = [];
      let warmupTimeout = false;
      for (let i = 0; i <= rounds; i++) {
        // Each sample starts without hits from a previous search.
        await page.goto(url);
        await input.fill(query);
        if (await page.getByRole("listbox", { name: "検索候補" }).isVisible())
          await input.press("Escape");
        await input.evaluate((el) =>
          el.addEventListener(
            "keydown",
            () => {
              performance.mark("submit");
            },
            { once: true },
          ),
        );
        const [response] = await Promise.all([
          page.waitForResponse(
            (r) => r.url() === `${url}/api/search` && r.request().method() === "POST",
            { timeout: 30000 },
          ),
          input.press("Enter"),
        ]);
        if (response.status() === 504) {
          if (i === 0) warmupTimeout = true;
          continue;
        }
        assert.equal(response.status(), 200);
        const measured = await page.waitForFunction(() => {
          const list = document.querySelector('.search-results[data-open="true"]');
          const rows = Array.from(list?.querySelectorAll<HTMLElement>("[data-hit]") ?? []);
          const first = rows[0];
          if (!first || rows.length < 100 || !first.checkVisibility({ opacityProperty: true }))
            return false;
          const rect = first.getBoundingClientRect();
          if (
            !first.contains(
              document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2),
            )
          )
            return false;
          return new Promise((resolve) =>
            requestAnimationFrame(() =>
              resolve({
                ms: performance.measure("display", "submit").duration,
                ids: rows.slice(0, 100).map((r) => r.dataset.hit),
              }),
            ),
          );
        });
        const result = (await measured.jsonValue()) as { ms: number; ids: string[] };
        assert.deepEqual(result.ids, expected, query);
        if (i > 0) times.push(result.ms);
      }
      const p95 = times.toSorted((a, b) => a - b)[Math.ceil(rounds * 0.95) - 1];
      reports.push({
        query,
        targetMs,
        warmupTimeout,
        successes: times.length,
        timeouts: rounds - times.length,
        p95Ms: p95 === undefined ? null : Number(p95.toFixed(2)),
        withinTarget: times.filter((t) => t <= targetMs).length,
      });
    }
    const posts = 100;
    const start = performance.now();
    for (let i = 0; i < posts; i++) await save();
    const elapsedMs = performance.now() - start;
    return {
      chromium: browser.version(),
      reports,
      ingestion: { posts, elapsedMs, postsPerSecond: (posts * 1000) / elapsedMs },
    };
  } finally {
    await browser.close();
  }
}
