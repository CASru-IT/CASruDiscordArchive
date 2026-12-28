import { type ReactNode, useLayoutEffect, useRef } from "react";

// Measure the new contents without keeping removed rows in the document.
// CSS can retarget an in-flight transition from the current height.
export function SmoothHeight({ children }: { children: ReactNode }) {
  const inner = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const content = inner.current;
    const frame = content?.parentElement;
    if (!content || !frame || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) frame.style.height = `${entry.contentRect.height}px`;
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="smooth-height">
      <div ref={inner}>{children}</div>
    </div>
  );
}
