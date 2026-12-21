import type {
  AttachmentPolicy,
  Channel,
  Cleanup,
  Erasure,
  Guild,
  Message,
  Revision,
  Simulated,
} from "@casru/api-client";

export class ApiError extends Error {
  status: number;
  constructor(status: number) {
    super(
      status === 404
        ? "対象の記録が見つかりません。"
        : status === 400
          ? "入力内容を確認してください。"
          : status === 429
            ? "試行が多すぎます。1分後にもう一度お試しください。"
            : "通信に失敗しました。もう一度お試しください。",
    );
    this.status = status;
  }
}
async function request<T>(path: string, method = "GET", body?: object): Promise<T> {
  const headers: Record<string, string> = {};
  if (method !== "GET") headers["x-casru"] = "1";
  if (body) headers["content-type"] = "application/json";
  const response = await fetch(`/api/${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : null,
  });
  if (!response.ok) throw new ApiError(response.status);
  return response.json();
}
const target = (guild: string, id: string) => `guilds/${guild}/channels/${id}`;
export type EraseMode = "normal" | "prevent";
const messagePath = (guild: string, channel: string, id: string) =>
  `${target(guild, channel)}/messages/${id}`;
export const api = {
  history: (guild: string, channel: string, id: string) =>
    request<Revision[]>(messagePath(guild, channel, id)),
  attachment: (guild: string, channel: string, id: string, file: string) =>
    `/api/${messagePath(guild, channel, id)}/attachments/${file}`,
  getPolicy: () => request<AttachmentPolicy>("attachment-policy"),
  setPolicy: (policy: AttachmentPolicy) =>
    request<AttachmentPolicy>("attachment-policy", "PUT", policy),
  cleanup: () => request<Cleanup>("attachment-cleanup"),
  erase: (guild: string, channel: string, id: string, mode: EraseMode) => {
    const path = messagePath(guild, channel, id);
    return mode === "prevent"
      ? request<Erasure>(`${path}/erasure`, "POST")
      : request<Erasure>(path, "DELETE");
  },
  login: (password: string) => request("session", "POST", { password }),
  logout: () => request("session", "DELETE"),
  guilds: () => request<Guild[]>("guilds"),
  enable: (guild: string, enabled: boolean) => request(`guilds/${guild}`, "PUT", { enabled }),
  rule: (guild: string, id: string, rule: Channel["rule"]) =>
    request(`${target(guild, id)}/rule`, "PUT", { rule }),
  simulate: (guild: string, id: string) =>
    request<Simulated>(`${target(guild, id)}/simulate`, "POST"),
  messages: (guild: string, id: string) => request<Message[]>(`${target(guild, id)}/messages`),
};
