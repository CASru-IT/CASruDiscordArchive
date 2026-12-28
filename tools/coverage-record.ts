import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const failed = (raw: string) => join(raw, "failed");
export const incomplete = (raw: string) => existsSync(failed(raw));

/** The record folder and the folders that keep each feature's containers apart. */
export function folders(raw: string) {
  const by = join(raw, "by");
  return [raw, ...(existsSync(by) ? readdirSync(by).map((name) => join(by, name)) : [])];
}

/** Where the containers of one scenario keep their records, by its generated spec file. */
export function featureRecord(raw: string, spec: string) {
  const feature = spec.match(/features[\\/](.+)\.feature\.spec\.js$/)?.[1];
  return feature && `${raw}/by/${feature.replaceAll(/[\\/]/g, "__")}`;
}

// Partial records must not pass as whole.
export function markIncomplete(raw: string) {
  mkdirSync(raw, { recursive: true });
  writeFileSync(failed(raw), "");
}

// Measuring must not change the result of the checks.
export function attempt(raw: string, run: () => void) {
  try {
    run();
    return true;
  } catch {
    markIncomplete(raw);
    return false;
  }
}

// A killed process cannot write its record.
export function noteKill(raw: string) {
  writeFileSync(join(raw, `killed-${randomBytes(4).toString("hex")}`), "");
}
