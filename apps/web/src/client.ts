import type {
  AttachmentPolicy,
  CaptureGap,
  Channel,
  Cleanup,
  ErasureResponse,
  Guild,
  Job,
  JobRequest,
  Message,
  paths,
  Reactions,
  Revision,
  Simulated,
} from "@casru/api-client";

export const missingRecord = "対象の記録が見つかりません。";

const errorMessages: Partial<Record<number, string>> = {
  400: "入力内容を確認してください。",
  404: missingRecord,
  429: "試行が多すぎます。1分後にもう一度お試しください。",
};

export class ApiError extends Error {
  status: number;
  constructor(status: number) {
    super(errorMessages[status] ?? "通信に失敗しました。もう一度お試しください。");
    this.status = status;
  }
}
async function request<T>(
  path: string,
  method = "GET",
  body?: object,
  execute = false,
): Promise<T> {
  const headers: Record<string, string> = {};
  if (method !== "GET") headers["x-casru"] = "1";
  if (execute) headers["x-casru-execute"] = "1";
  if (body) headers["content-type"] = "application/json";
  const response = await fetch(`/api/${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : null,
  });
  if (!response.ok) throw new ApiError(response.status);
  return response.json();
}
// A missing message invalidates the local copy. Transport and session errors do not.
async function requestMessage<T>(path: string, method = "GET") {
  try {
    return await request<T>(path, method, undefined, method !== "GET");
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}
const target = (guild: string, id: string) => `guilds/${guild}/channels/${id}`;
export type EraseMode = "normal" | "prevent";
const messagePath = (guild: string, channel: string, id: string) =>
  `${target(guild, channel)}/messages/${id}`;
export function byteLimitError(value: number | null) {
  if (value === null) return "";
  if (value > Number.MAX_SAFE_INTEGER) return "上限は 9,007,199,254,740,991 バイトです。";
  return Number.isSafeInteger(value) && value >= 0 ? "" : "0 以上の整数を入力してください。";
}

export type Capacity =
  paths["/api/capacity"]["get"]["responses"][200]["content"]["application/json"];
export type VectorJob =
  paths["/api/vector-jobs"]["get"]["responses"][200]["content"]["application/json"][number];
export type VectorUpdate =
  paths["/api/vector-updates"]["get"]["responses"][200]["content"]["application/json"][number];
export type VectorPolicy =
  paths["/api/vector-policies"]["get"]["responses"][200]["content"]["application/json"][number];
export type PolicyChange =
  paths["/api/vector-policies"]["put"]["requestBody"]["content"]["application/json"];
type ModelResponse = paths["/api/models"]["get"]["responses"][200]["content"]["application/json"];
type ModelTest = paths["/api/models/test"]["post"];
export type UpdateInfo =
  paths["/api/updates"]["get"]["responses"][200]["content"]["application/json"];
export const api = {
  updates: () => request<UpdateInfo>("updates"),
  installUpdate: (tag: string, sha: string) =>
    request<{ ok: boolean }>("updates", "POST", { tag, sha }),
  models: () => request<ModelResponse>("models"),
  vectorMarks: (ids: string[]) =>
    request<Record<string, NonNullable<Message["vectorMark"]>>>("search/vector-marks", "POST", {
      ids,
    }),
  testModels: (body: ModelTest["requestBody"]["content"]["application/json"]) =>
    request<ModelTest["responses"][200]["content"]["application/json"]>(
      "models/test",
      "POST",
      body,
    ),
  applyModels: (token: string, password: string) =>
    request<{ ok: boolean }>("models/apply", "POST", { token, password, confirmed: true }),
  modelHistory: (before?: string) =>
    request<Record<string, string | number>[]>(
      "models/history" + (before ? "?before=" + encodeURIComponent(before) : ""),
    ),
  vectorJobs: () => request<VectorJob[]>("vector-jobs"),
  vectorUpdates: () => request<VectorUpdate[]>("vector-updates"),
  vectorPolicies: () => request<VectorPolicy[]>("vector-policies"),
  configureVectors: (change: PolicyChange) =>
    request<{ ok: boolean }>("vector-policies", "PUT", change),
  buildVectors: (body: JobRequest) => request<{ id: string }>("vector-jobs", "POST", body),
  resumeVectors: (id: string) => request<{ id: string }>(`vector-jobs/${id}/resume`, "POST"),
  capacity: () => request<Capacity>("capacity"),
  jobs: () => request<Job[]>("backup-jobs"),
  gaps: () => request<CaptureGap[]>("capture-gaps"),
  changes: () => request<{ version: string }>("changes"),
  requestJob: (body: JobRequest) => request<{ id: string }>("backup-jobs", "POST", body),
  resume: (id: string) => request<{ id: string }>(`backup-jobs/${id}/resume`, "POST"),
  history: (guild: string, channel: string, id: string) =>
    requestMessage<Revision[]>(messagePath(guild, channel, id)),
  reactions: (guild: string, channel: string, id: string) =>
    requestMessage<Reactions>(`${messagePath(guild, channel, id)}/reactions`),
  emoji: (id: string) => `/api/emojis/${id}`,
  attachment: (guild: string, channel: string, id: string, file: string) =>
    `/api/${messagePath(guild, channel, id)}/attachments/${file}`,
  getPolicy: () => request<AttachmentPolicy>("attachment-policy"),
  setPolicy: async (policy: AttachmentPolicy) => {
    const error = byteLimitError(policy.maxBytes);
    if (error) throw new RangeError(error);
    return request<AttachmentPolicy>("attachment-policy", "PUT", policy);
  },
  failures: (before?: string) =>
    request<
      paths["/api/attachment-failures"]["get"]["responses"][200]["content"]["application/json"]
    >("attachment-failures" + (before ? "?before=" + encodeURIComponent(before) : "")),
  cleanup: () => request<Cleanup>("attachment-cleanup"),
  erase: async (guild: string, channel: string, id: string, mode: EraseMode) => {
    const path = messagePath(guild, channel, id);
    const result = await (mode === "prevent"
      ? requestMessage<ErasureResponse>(`${path}/erasure`, "POST")
      : requestMessage<ErasureResponse>(path, "DELETE"));
    if (result && !("blocked" in result)) throw new Error("削除が実行されませんでした");
    return result;
  },
  credentials: () =>
    request<paths["/api/credentials"]["get"]["responses"][200]["content"]["application/json"]>(
      "credentials",
    ),
  changeCredential: (kind: "password" | "bot", password: string, value: string, revision: number) =>
    request("credentials/" + kind, "POST", { password, value, revision }),
  login: (password: string) => request("session", "POST", { password }),
  logout: () => request("session", "DELETE"),
  guilds: () => request<Guild[]>("guilds"),
  enable: (guild: string, enabled: boolean) => request(`guilds/${guild}`, "PUT", { enabled }),
  rule: (guild: string, id: string, rule: Channel["rule"]) =>
    request(`${target(guild, id)}/rule`, "PUT", { rule }),
  simulate: (guild: string, id: string) =>
    request<Simulated>(`${target(guild, id)}/simulate`, "POST"),
  messages: (guild: string, id: string, around?: string) =>
    request<Message[]>(
      `${target(guild, id)}/messages${around ? `?around=${encodeURIComponent(around)}` : ""}`,
    ),
};
