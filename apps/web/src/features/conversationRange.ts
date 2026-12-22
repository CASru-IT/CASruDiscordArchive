// The API returns the latest 100 or a window of 49 before and 50 after an anchor.
export function refreshRange<T extends { id: string }>(old: T[], data: T[], around?: string) {
  const index = around ? data.findIndex((row) => row.id === around) : -1;
  const before = around ? index === 49 : data.length === 100;
  const after = !!around && data.length - index - 1 === 50;
  const start = before ? old.findIndex((row) => row.id === data[0]?.id) : -1;
  const end = after ? old.findIndex((row) => row.id === data.at(-1)?.id) : -1;
  const prefix = start > 0 ? old.slice(0, start) : [];
  const suffix = end >= 0 ? old.slice(end + 1) : [];
  // After a burst of new messages the latest page can be entirely disjoint.
  // Keep a contiguous range and walk forward from its last row on demand.
  if (!around && old.length && before && start < 0) {
    const ids = new Set(data.map((row) => row.id));
    if (!old.some((row) => ids.has(row.id))) return { rows: old, before: true, after: true };
  }
  // Recheck both full edges. Backfill and new posts can extend an exhausted range.
  return { rows: [...prefix, ...data, ...suffix], before, after };
}
