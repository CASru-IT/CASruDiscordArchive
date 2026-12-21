import { useLayoutEffect, useRef, useState } from "react";

export function crossfadeLayers(layers: string[], text: string) {
  if (layers.at(-1) === text) return layers;
  return [...layers.filter((label) => label !== text), text];
}

// Only presentation labels belong here. Protected content must disappear immediately.
export function CrossfadeText({ children }: { children: string }) {
  const current = useRef<HTMLSpanElement>(null);
  const [layers, setLayers] = useState([children]);
  if (layers.at(-1) !== children) setLayers(crossfadeLayers(layers, children));

  useLayoutEffect(() => {
    if (layers.length < 2) return;
    const animations = current.current?.getAnimations({ subtree: true }) ?? [];
    const settle = () => setLayers((active) => (active === layers ? [children] : active));
    if (animations.length === 0) settle();
    else void Promise.allSettled(animations.map((a) => a.finished)).then(settle);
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
