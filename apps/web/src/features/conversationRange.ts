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

export function adjacent<T extends { id: string }>(page: T[], anchor: string, older: boolean) {
  const pivot = page.findIndex((row) => row.id === anchor);
  if (pivot < 0) throw new Error("会話の基点が見つかりません");
  const rows = older ? page.slice(0, pivot) : page.slice(pivot + 1);
  return { rows, more: rows.length === (older ? 49 : 50) };
}

// A completed backfill can fill gaps inside previously loaded pages. Re-read only
// up to the previous boundaries, leaving further history for scrolling.
export async function reloadBackfill<T extends { id: string }>(
  old: T[],
  data: T[],
  around: string | undefined,
  read: (anchor: string) => Promise<T[]>,
  getReading: () => string | undefined = () => old[0]?.id,
) {
  const reading = getReading();
  // A large import can leave the entire fresh page outside the reader's viewport.
  // Start at the visible post so the work limit cannot drop it from the result.
  const recenter = reading && !data.some((row) => row.id === reading);
  const page = recenter
    ? refreshRange([], await read(reading), reading)
    : refreshRange([], data, around);
  const ids = new Set(page.rows.map((row) => row.id));

  for (const side of ["before", "after"] as const) {
    const older = side === "before";
    const edge = older ? 0 : -1;
    const goal = old.at(edge);
    if (!goal) continue;
    // A removed boundary must not trigger a scan of the entire archive.
    let remaining = old.length;
    while (page[side] && !ids.has(goal.id) && remaining > 0) {
      const anchor = page.rows.at(edge)?.id;
      if (!anchor) break;
      const batch = adjacent(await read(anchor), anchor, older);
      for (const row of batch.rows) ids.add(row.id);
      remaining -= batch.rows.length;
      if (older) page.rows.unshift(...batch.rows);
      else page.rows.push(...batch.rows);
      page[side] = batch.more;
    }
  }
  // A scroll during the fetch takes precedence over the initial reading position.
  let visible = getReading();
  if (!visible || ids.has(visible)) return page;
  for (;;) {
    const anchor = visible;
    const current = await read(anchor);
    if (!current.some((row) => row.id === anchor)) throw new Error("閲覧中の投稿が見つかりません");
    visible = getReading();
    if (!visible || current.some((row) => row.id === visible))
      return refreshRange([], current, anchor);
  }
}
