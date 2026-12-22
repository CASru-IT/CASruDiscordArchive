export type Attachment = { id: string; name: string; size: number };
export type AttachmentPolicy = { maxBytes: number | null; excludedExtensions: string[] };
export type AttachmentState =
  "pending" | "saved" | "oversize" | "excluded" | "failed" | "full" | "interrupted";
export type ArchivedFile = Attachment & { status: AttachmentState };
export const unrestricted: AttachmentPolicy = { maxBytes: null, excludedExtensions: [] };

const extensionSegment = /^[a-z0-9][a-z0-9_+-]*$/;
const maxExtensionLength = 50;

export function attachmentExtensions(name: string): string[] {
  const parts = name.toLowerCase().trimEnd().split(".");
  if (parts.length < 2) return [];
  const result: string[] = [];
  let suffix = "";
  for (let i = parts.length - 1; i >= 1; i--) {
    const part = parts[i];
    if (!part || !extensionSegment.test(part)) break;
    suffix = suffix ? `${part}.${suffix}` : part;
    if (suffix.length > maxExtensionLength) break;
    result.push(suffix);
  }
  return result;
}

export function normalizePolicy(policy: AttachmentPolicy): AttachmentPolicy {
  return {
    maxBytes: policy.maxBytes,
    excludedExtensions: [
      ...new Set(policy.excludedExtensions.map((ext) => ext.toLowerCase())),
    ].sort(),
  };
}

export function disposition(file: Attachment, policy: AttachmentPolicy): AttachmentState {
  if (policy.maxBytes !== null && file.size > policy.maxBytes) return "oversize";
  const extensions = attachmentExtensions(file.name);
  if (policy.excludedExtensions.some((ext) => extensions.includes(ext.toLowerCase())))
    return "excluded";
  return "pending";
}
