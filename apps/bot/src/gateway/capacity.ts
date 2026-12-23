import type { IncomingObservation } from "@casru/archive";
export function acceptLive(
  level: "normal" | "warning" | "text" | "stop",
  kind: IncomingObservation["kind"],
) {
  return level !== "stop" || kind === "delete";
}
