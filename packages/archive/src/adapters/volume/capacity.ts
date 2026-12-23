import { statfsSync } from "node:fs";

const locations = [
  ["db", "/usage/db"],
  ["attachments", "/attachments"],
  ["search", "/usage/search"],
] as const;
const levels = ["normal", "warning", "text", "stop"] as const;

export function capacityReader(
  setting: string | undefined,
  stat: (path: string) => { blocks: number; bavail: number } = statfsSync,
) {
  const limits = setting?.split(",").map(Number);
  if (
    !limits ||
    limits.length !== 3 ||
    !limits.every(
      (value, i) => Number.isFinite(value) && value > (limits[i - 1] ?? 0) && value < 100,
    )
  )
    throw Error("容量のしきい値を小さい順に3つ指定してください");
  return () => {
    const readings = locations.map(([source, path]) => {
      try {
        const { blocks, bavail } = stat(path);
        if (blocks > 0 && bavail >= 0 && bavail <= blocks) {
          const used = ((blocks - bavail) * 100) / blocks;
          return { source, used };
        }
      } catch {
        // Unavailable storage must not be mistaken for empty storage.
      }
      return { source, used: null };
    });
    const worst = readings.reduce((a, b) => ((a.used ?? 101) >= (b.used ?? 101) ? a : b));
    const used = worst.used ?? 101;
    const level = levels[limits.filter((limit) => used >= limit).length] ?? "stop";
    return { level, source: worst.source, used: worst.used };
  };
}
