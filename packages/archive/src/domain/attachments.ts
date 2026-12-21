export type Attachment = { id: string; name: string; size: number };
export type AttachmentPolicy = { maxBytes: number | null; excludedExtensions: string[] };
export type AttachmentState =
  "pending" | "saved" | "oversize" | "excluded" | "failed" | "full" | "interrupted";
export type ArchivedFile = Attachment & { status: AttachmentState };
export const unrestricted: AttachmentPolicy = { maxBytes: null, excludedExtensions: [] };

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
  const name = file.name.toLowerCase().trimEnd();
  if (policy.excludedExtensions.some((ext) => name.endsWith(`.${ext}`))) return "excluded";
  return "pending";
}
