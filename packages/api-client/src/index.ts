import type { paths } from "./schema.js";

export type { paths };
export type Simulated =
  paths["/api/guilds/{guildId}/channels/{channelId}/simulate"]["post"]["responses"][200]["content"]["application/json"];
export type Guild =
  paths["/api/guilds"]["get"]["responses"][200]["content"]["application/json"][number];
export type Channel = Guild["nodes"][number];
export type Message =
  paths["/api/guilds/{guildId}/channels/{channelId}/messages"]["get"]["responses"][200]["content"]["application/json"][number];
