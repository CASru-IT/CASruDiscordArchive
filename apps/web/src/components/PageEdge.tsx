import { type RefObject, useEffect, useEffectEvent, useRef, useState } from "react";
import { CrossfadeText } from "./CrossfadeText";

type Props = {
  viewport: RefObject<HTMLElement | null>;
  active: boolean;
  load: () => Promise<boolean>;
};

export function PageRetry({ viewport, retry }: Pick<Props, "viewport"> & { retry: () => void }) {
  return (
    <button
      type="button"
      onClick={() => {
        viewport.current?.focus({ preventScroll: true });
        retry();
      }}
    >
      再試行
    </button>
  );
}

// Key each edge by its cursor. A short or empty page can immediately reveal the next one.
export function PageEdge({ viewport, active, load }: Props) {
  const edge = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<"ready" | "loading" | "failed">("ready");
  const fetchPage = useEffectEvent(async () => {
    if (!active || status !== "ready") return;
    setStatus("loading");
    if (!(await load())) setStatus("failed");
  });
  useEffect(() => {
    if (!active || status !== "ready" || !viewport.current || !edge.current) return;
    let live = true;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!live || !entries.some((entry) => entry.isIntersecting)) return;
        live = false;
        observer.disconnect();
        void fetchPage();
      },
      { root: viewport.current, rootMargin: "320px 0px" },
    );
    observer.observe(edge.current);
    return () => {
      live = false;
      observer.disconnect();
    };
  }, [active, status, viewport]);

  return (
    <div className="page-edge" ref={edge} role="status">
      <CrossfadeText>
        {status === "failed" ? "読み込めませんでした" : status === "loading" ? "読み込み中…" : ""}
      </CrossfadeText>
      {status === "failed" && <PageRetry viewport={viewport} retry={() => setStatus("ready")} />}
    </div>
  );
}
