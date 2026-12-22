/// <reference lib="dom" />
import { expect, type Locator, type Page, type Request } from "@playwright/test";

export const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
export const modal = (page: Page) => page.getByRole("dialog");

// Replacing containers changes the host network, and Chromium then drops requests in flight.
// A page that lost its styles looks loaded, so open it again only for that reason.
export async function open(page: Page, load: () => Promise<unknown>) {
  const reasons: string[] = [];
  const note = (request: Request) => {
    if (["document", "script", "stylesheet"].includes(request.resourceType()))
      reasons.push(request.failure()?.errorText ?? "不明");
  };
  page.on("requestfailed", note);
  try {
    do {
      reasons.length = 0;
      const shown = page.waitForEvent("framenavigated");
      shown.catch(() => {});
      await load().catch(async (error) => {
        if (!reasons.length) throw error;
        // Chromium moves to its error page first, which would interrupt the next attempt.
        await shown;
      });
      const other = reasons.find((reason) => reason !== "net::ERR_NETWORK_CHANGED");
      if (other) throw Error(`画面を読み込めません: ${other}`);
    } while (reasons.length);
  } finally {
    page.off("requestfailed", note);
  }
}

export async function aim(target: Locator) {
  // Settle initial entry before taking aim. Never retarget after the state changes.
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (!box) throw Error("操作対象が表示されていません");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const mouse = target.page().mouse;
  await mouse.move(x, y);
  // Locator.click() would follow a moving button or wait for an obstruction to disappear.
  return async () => {
    // A miss could itself dismiss a dialog. Confirm what would receive this click.
    const hitsTarget = await target.evaluateAll(
      (nodes, point) =>
        nodes.some((node) => node.contains(document.elementFromPoint(point.x, point.y))),
      { x, y },
    );
    expect(hitsTarget, "狙った位置で操作対象を押せない").toBe(true);
    await mouse.click(x, y);
  };
}

// Toasts leave by themselves. Keep what was shown, so a slow run cannot miss one.
export function recordNotices(page: Page) {
  return page.addInitScript(() => {
    const shown: string[] = [];
    Object.assign(window, { shownNotices: shown });
    new MutationObserver(() => {
      const text = document.querySelector('.toast[role="status"]')?.textContent ?? "";
      if (text !== (shown.at(-1) ?? "")) shown.push(text);
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
}
const notices = (page: Page) =>
  page.evaluate(() => (window as unknown as { shownNotices: string[] }).shownNotices);
export async function expectNotice(page: Page, text: string, act?: () => Promise<void>) {
  const from = act ? (await notices(page)).length : 0;
  await act?.();
  await expect
    .poll(async () => (await notices(page)).slice(from).some((shown) => shown.includes(text)))
    .toBe(true);
}

export async function expectReducedMotion(region: Locator) {
  const running = await region.evaluate((root) =>
    root.getAnimations({ subtree: true }).some((a) => a.playState === "running"),
  );
  expect(running, "動きを減らす設定でも演出が残っている").toBe(false);
}

// Sample at paint opportunities, including frames between Playwright assertions.
// Resolve the region afresh to catch removal as well as hidden text.
export async function watchText(page: Page, region: string, labels: string[]) {
  const watch = await page.evaluateHandle(
    ({ region, labels }) => {
      const readable = () => {
        const root = document.querySelector(region);
        if (!root) return false;
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        let text = "";
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (
            !node.parentElement?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
          )
            continue;
          range.selectNodeContents(node);
          const rect = range.getBoundingClientRect();
          if (
            rect.width &&
            rect.height &&
            rect.right > 0 &&
            rect.bottom > 0 &&
            rect.left < innerWidth &&
            rect.top < innerHeight
          )
            text += node.textContent;
        }
        return labels.some((label) => text.includes(label));
      };
      let started = false;
      let blank = false;
      let frame: number;
      function sample() {
        const visible = readable();
        if (started && !visible) blank = true;
        started ||= visible;
        frame = requestAnimationFrame(sample);
      }
      sample();
      return {
        started: () => started,
        stop() {
          cancelAnimationFrame(frame);
          return !blank && readable();
        },
      };
    },
    { region, labels },
  );
  await expect.poll(() => watch.evaluate((state) => state.started())).toBe(true);
  return async () => {
    const continuous = await watch.evaluate((state) => state.stop());
    await watch.dispose();
    expect(continuous, `${region} で表示が途切れた`).toBe(true);
  };
}

export async function holdResponse(page: Page, url: string) {
  let resume!: () => void;
  let captured!: () => void;
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const ready = new Promise<void>((resolve) => {
    captured = resolve;
  });
  await page.route(
    url,
    async (route) => {
      const response = await route.fetch();
      captured();
      await gate;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  return {
    ready,
    async release() {
      const done = page.waitForResponse(url);
      resume();
      const response = await done;
      expect(response.ok()).toBe(true);
      await response.finished();
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
    },
  };
}

// Let a paint occur before the next queued UI update even on fast machines.
export async function releaseBeforeDialogUpdate(
  page: Page,
  held: Awaited<ReturnType<typeof holdResponse>>,
) {
  const restore = await page.evaluateHandle(() => {
    const frame = window.requestAnimationFrame;
    const cancel = window.cancelAnimationFrame;
    const queued = new Set<number>();
    let next = 0;
    let painting = false;
    window.requestAnimationFrame = (paint) => {
      if (painting || !document.querySelector("dialog[open]")) return frame(paint);
      const id = --next;
      queued.add(id);
      queueMicrotask(() => {
        if (!queued.delete(id)) return;
        painting = true;
        try {
          paint(performance.now());
        } finally {
          painting = false;
        }
      });
      return id;
    };
    window.cancelAnimationFrame = (id) => {
      if (!queued.delete(id)) cancel(id);
    };
    return () => {
      window.requestAnimationFrame = frame;
      window.cancelAnimationFrame = cancel;
    };
  });
  try {
    await held.release();
    await expect(modal(page)).toHaveCount(0);
  } finally {
    await restore.evaluate((reset) => reset());
  }
}
