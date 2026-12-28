import { createHash } from "node:crypto";
import type { AutoScan, AutoUnit } from "@casru/archive";
import type { Conversation } from "../../application/windows.js";

type Input = { fingerprint: string; generation: string; inputAt: Date };
const hour = 3600000;
export function schedule(
  auto: AutoScan,
  source: (id: string) => Input,
  indexed: string[][],
  windows: Conversation[],
) {
  const previous = new Map(auto.units.map((u) => [u.key, u]));
  const current = new Map<string, AutoUnit>();
  // Propagate only displaced windows. A stable neighbour must never pull in old history.
  const stable = new Set(
    windows.map((c) => c.primary.map((id) => source(id).generation).join("/")),
  );
  const built = new Set<string>();
  const previousGroups = auto.units
    .filter((u) => u.state === "done" || u.replacement)
    .map((u) => u.primary);
  for (const group of [...indexed, ...previousGroups]) {
    if (!stable.has(group.join("/"))) for (const member of group) built.add(member);
  }
  const blocked = new Map<string, string>();
  function track(kind: string, ids: string[], primary: string[], complete: boolean) {
    const rows = ids.map(source);
    const key = createHash("sha256")
      .update(JSON.stringify([kind, primary.length, rows.map((p) => p.fingerprint)]))
      .digest("hex");
    const prior = previous.get(key);
    const members = primary.map((id) => source(id).generation);
    const last = rows.reduce((at, p) => Math.max(at, p.inputAt.getTime()), 0);
    const replacement = !prior && members.some((id) => built.has(id));
    const item: AutoUnit = prior ?? {
      key,
      primary: members,
      replacement,
      state: last >= auto.since || replacement ? "waiting" : "baseline",
      due: (replacement && last < auto.since ? auto.now : last) + hour,
    };
    if (complete) {
      item.state = "done";
      delete item.reason;
    } else if (item.state === "running" || item.state === "done") {
      item.reason = item.state === "running" ? "expired" : "missing";
      item.state = "manual";
    }
    if (prior && item.state === "waiting" && last >= auto.since)
      item.due = Math.min(item.due, last + hour);
    current.set(key, item);
    return item;
  }
  function commit() {
    auto.units = Array.from(current.values());
  }
  function resetConversations() {
    for (const [key, item] of current) if (item.primary.length) current.delete(key);
  }
  return {
    commit,
    resetConversations,
    image: (id: string, file: string, complete: boolean) =>
      track("image/" + file, [id], [], complete),
    conversation: (c: Conversation, complete: boolean) =>
      track("conversation", [...c.primary, ...c.replies], c.primary, complete),
    due(unit: AutoUnit) {
      return unit.state === "waiting" && unit.due <= auto.now;
    },
    blocked,
  };
}
