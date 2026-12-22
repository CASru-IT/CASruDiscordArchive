// The caller supplies both database times, so the rule itself never reads a clock.
export function missed(last: Date | undefined, at: Date, interrupted: boolean) {
  if (!last || at <= last) return;
  if (interrupted || at.getTime() - last.getTime() > 9000) return { from: last, to: at };
}
