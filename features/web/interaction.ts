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

// The open screen follows saved changes by itself. A scenario about a screen that is still behind
// leaves the question about changes unanswered from here on.
export const holdChanges = (page: Page) => page.route("**/api/changes", () => {});

export async function holdResponse(page: Page, url: string) {
  let resume!: () => void;
  let captured!: () => void;
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const ready = new Promise<void>((resolve) => {
    captured = resolve;
  });
  let cancelled = false;
  let finished!: () => void;
  const handled = new Promise<void>((resolve) => {
    finished = resolve;
  });
  await page.route(
    url,
    async (route) => {
      try {
        const response = await route.fetch();
        captured();
        await gate;
        try {
          await route.fulfill({ response });
        } catch (error) {
          if (!cancelled) throw error;
        }
      } finally {
        finished();
      }
    },
    { times: 1 },
  );
  return {
    ready,
    async releaseAfterFailure() {
      cancelled = true;
      resume();
      await handled;
    },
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
