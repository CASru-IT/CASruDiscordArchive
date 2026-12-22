function normalizeDigits(raw: string) {
  return raw
    .trim()
    .replace(/[０-９]/g, (digit) => String.fromCharCode(digit.charCodeAt(0) - 0xfee0));
}

export function decimalInteger(value: string) {
  const raw = normalizeDigits(value);
  return !raw ? null : /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
}
