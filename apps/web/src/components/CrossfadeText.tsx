import { useEffect, useLayoutEffect, useRef, useState } from "react";

export function crossfadeLayers(layers: string[], text: string) {
  if (layers.at(-1) === text) return layers;
  return [...layers.filter((label) => label !== text), text];
}

// At an interruption every visible label starts fading from its current share.
export function mixLabels(start: Map<string, number>, target: string, progress: number) {
  const next = new Map<string, number>();
  for (const [label, weight] of start) next.set(label, weight * (1 - progress));
  next.set(target, (next.get(target) ?? 0) + progress);
  return next;
}

type Fade = { start: Map<string, number>; target: string; clock: Animation };

// Only presentation labels belong here. Protected content must disappear immediately.
export function CrossfadeText({ children }: { children: string }) {
  const fade = useRef<Fade | null>(null);
  const current = useRef<HTMLSpanElement>(null);
  const [layers, setLayers] = useState([children]);
  if (layers.at(-1) !== children) setLayers(crossfadeLayers(layers, children));

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const stop = () => {
      if (!media.matches) return;
      for (const node of current.current?.children ?? []) {
        for (const animation of node.getAnimations()) animation.cancel();
      }
      fade.current = null;
      setLayers((active) => [active.at(-1) ?? ""]);
    };
    media.addEventListener("change", stop);
    return () => media.removeEventListener("change", stop);
  }, []);

  useLayoutEffect(() => {
    const root = current.current;
    if (!root || layers.length < 2) return;
    const previous = fade.current;
    const start = previous
      ? mixLabels(
          previous.start,
          previous.target,
          previous.clock.effect?.getComputedTiming().progress ?? 1,
        )
      : new Map([[layers[0] ?? "", 1]]);
    const settle = () => {
      fade.current = null;
      setLayers((active) => (active === layers ? [children] : active));
    };
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    for (const node of root.children) {
      for (const animation of node.getAnimations()) animation.cancel();
      if (reduce) continue;
      const label = node.textContent ?? "";
      const clock = node.animate(
        [{ opacity: start.get(label) ?? 0 }, { opacity: Number(label === children) }],
        { duration: 160, fill: "backwards" },
      );
      if (label === children) {
        fade.current = { start, target: children, clock };
        clock.onfinish = () => {
          if (fade.current?.clock === clock) settle();
        };
      }
    }
    if (reduce) settle();
  }, [layers, children]);

  return (
    <span ref={current} className="crossfade">
      {layers.map((label) => (
        <span key={label} aria-hidden={label !== children || undefined} inert={label !== children}>
          {label}
        </span>
      ))}
    </span>
  );
}
