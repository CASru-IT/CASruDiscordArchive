import { flushSync } from "react-dom";

let active: ViewTransition | undefined;
// The outgoing server may have checked rows with the same labels as the next one.
let outgoing: HTMLElement[] = [];
function releaseControls() {
  for (const control of outgoing) {
    control.inert = false;
    control.removeAttribute("aria-hidden");
  }
  outgoing = [];
}

let finishWaiting: (() => void) | undefined;

// Let fast reads settle before the browser captures the new scroll position.
// Slow reads still show the loading status without freezing navigation.
function waitForPane(attribute: string) {
  const selector = "[" + attribute + '="true"]';
  const pane = document.querySelector(selector);
  if (!pane) return;
  return new Promise<void>((resolve) => {
    const observer = new MutationObserver(() => {
      if (!pane.matches(selector)) done();
    });
    function done() {
      observer.disconnect();
      window.clearTimeout(timer);
      finishWaiting = undefined;
      resolve();
    }
    const timer = window.setTimeout(done, 120);
    finishWaiting = done;
    observer.observe(pane, { attributeFilter: [attribute] });
  });
}

export function stopSwitch() {
  releaseControls();
  finishWaiting?.();
  // Chromium rejects ready when we supersede a transition before its first frame.
  void active?.ready.catch(() => {});
  active?.skipTransition();
  active = undefined;
  delete document.documentElement.dataset.switchView;
}

export function switchView(kind: "server" | "channel" | "search" | "results", update: () => void) {
  stopSwitch();
  if (
    !document.startViewTransition ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    update();
    return;
  }

  const root = document.documentElement;
  root.dataset.switchView = kind;
  if (kind === "server") {
    outgoing = Array.from(
      document.querySelectorAll<HTMLElement>(
        ".channels > header:not([inert]), .channels > nav:not([inert]), .settings-body:not([inert])",
      ),
    );
    for (const control of outgoing) {
      control.inert = true;
      control.setAttribute("aria-hidden", "true");
    }
  }
  const transition = document.startViewTransition(async () => {
    if (active !== transition) return;
    flushSync(update);
    releaseControls();
    if (kind === "results") await waitForPane("data-search-pending");
    else if (kind !== "search") await waitForPane("data-loading-conversation");
    if (active !== transition) return;
    // Capture the destination as one settled panel, including animated text labels.
    const target =
      kind === "server"
        ? ".channels, .timeline, .settings-body"
        : kind === "results"
          ? ".search-results"
          : kind === "search"
            ? ".timeline"
            : ".timeline, .settings-body";
    for (const panel of document.querySelectorAll(target)) {
      for (const animation of panel.getAnimations({ subtree: true })) {
        const effect = animation.effect;
        if (!(effect instanceof KeyframeEffect) || effect.getComputedTiming().endTime === Infinity)
          continue;
        if (effect.target?.matches(".tab-page, .management-pane, .attachments .media img"))
          continue;
        animation.finish();
      }
    }
  });
  active = transition;
  const cleanup = () => {
    if (active !== transition) return;
    releaseControls();
    active = undefined;
    delete root.dataset.switchView;
  };
  void transition.finished.then(cleanup, cleanup);
}
