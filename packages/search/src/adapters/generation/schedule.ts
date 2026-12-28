import { createHash } from "node:crypto";
import type { AutoScan, AutoUnit } from "@casru/archive";
import type { Conversation } from "../../application/windows.js";

type Input = { fingerprint: string; generation: string; inputAt: Date };
const hour = 3600000;
export function schedule(auto: AutoScan, source: (id: string) => Input) {
  const previous = new Map(auto.units.map((u) => [u.key, u]));
  const current = new Map<string, AutoUnit>();
  const built = new Set(auto.units.filter((u) => u.state === "done").flatMap((u) => u.primary));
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
  return {
    commit,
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
