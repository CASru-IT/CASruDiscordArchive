import { createHash } from "node:crypto";

// The analyzed fields are immutable only while this fingerprint matches.
export function versionFingerprint(version: {
  content: string;
  files: readonly { name: string }[];
}): string {
  const names = version.files.map((file) => file.name).sort();
  return createHash("sha256")
    .update(JSON.stringify([version.content, names]))
    .digest("hex");
}
