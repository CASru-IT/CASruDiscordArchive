// Only a monitor interruption opens a gap. An older Gateway acknowledgement widens it.
export function missed(last: Date | undefined, at: Date, interrupted: boolean, confirmed?: Date) {
  if (!last || at <= last) return;
  if (interrupted || at.getTime() - last.getTime() > 9000)
    return { from: confirmed && confirmed < last ? confirmed : last, to: at };
}
