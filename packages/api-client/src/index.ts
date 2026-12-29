import type { paths } from "./schema.js";

export type { paths };
export type Simulated =
  paths["/api/guilds/{guildId}/channels/{channelId}/simulate"]["post"]["responses"][200]["content"]["application/json"];
export type Guild =
  paths["/api/guilds"]["get"]["responses"][200]["content"]["application/json"][number];
export type Channel = Guild["nodes"][number];
export type Message =
  paths["/api/guilds/{guildId}/channels/{channelId}/messages"]["get"]["responses"][200]["content"]["application/json"][number];
type MessageRoute = paths["/api/guilds/{guildId}/channels/{channelId}/messages/{messageId}"];
export type Revision = MessageRoute["get"]["responses"][200]["content"]["application/json"][number];
export type Reactions =
  paths["/api/guilds/{guildId}/channels/{channelId}/messages/{messageId}/reactions"]["get"]["responses"][200]["content"]["application/json"];
export type ErasureResponse =
  MessageRoute["delete"]["responses"][200]["content"]["application/json"];
export type Erasure = Extract<ErasureResponse, { blocked: boolean }>;
export type AttachmentPolicy =
  paths["/api/attachment-policy"]["get"]["responses"][200]["content"]["application/json"];
export type Cleanup =
  paths["/api/attachment-cleanup"]["get"]["responses"][200]["content"]["application/json"];

type JobRoute = paths["/api/backup-jobs"];
export type JobRequest = JobRoute["post"]["requestBody"]["content"]["application/json"];
export type Job = JobRoute["get"]["responses"][200]["content"]["application/json"][number];
export type CaptureGap =
  paths["/api/capture-gaps"]["get"]["responses"][200]["content"]["application/json"][number];
