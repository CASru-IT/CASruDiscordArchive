import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

// Never walk the volumes on the capture path or hold up the capacity alerts.
export function archiveUsage(databaseBytes: () => Promise<number>) {
  let bytes: number | null = null;
  let next = 0;
  async function measure() {
    const { stdout } = await run("du", ["-sk", "/attachments", "/usage/search"], {
      timeout: 60000,
    });
    const sizes = stdout
      .trim()
      .split("\n")
      .map((line) => Number.parseInt(line, 10));
    if (sizes.length !== 2) return null;
    const total = (await databaseBytes()) + sizes.reduce((sum, size) => sum + size * 1024, 0);
    return Number.isSafeInteger(total) && total >= 0 ? total : null;
  }
  return () => {
    if (Date.now() >= next) {
      next = Infinity;
      void measure()
        .catch(() => null)
        .then((result) => {
          if (result !== null) bytes = result;
          next = Date.now() + (result === null ? 60000 : 300000);
        });
    }
    return bytes;
  };
}
