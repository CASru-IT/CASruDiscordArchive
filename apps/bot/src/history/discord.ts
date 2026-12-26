import { AsyncLocalStorage } from "node:async_hooks";
import { HistoryDenied, type HistorySource, type Place, type Thread } from "@casru/backfill";
import {
  type APIMessage,
  ChannelType,
  type Client,
  DefaultRestOptions,
  PermissionFlagsBits as flags,
  GatewayIntentBits,
  Routes,
} from "discord.js";
import { permissions } from "../gateway/discovery.js";
import { access, normalize, retryAfter } from "../gateway/normalize.js";

const pageSize = 100;
const messagesPerMinute = 3000;
const pageInterval = Math.ceil(60000 / Math.floor(messagesPerMinute / pageSize));

// discord.js may retry inside a single REST call. Check again before each network attempt.
const beforeAttempt = new AsyncLocalStorage<() => Promise<() => void>>();
export const historyTransport: typeof DefaultRestOptions.makeRequest = async (url, init) => {
  const finished = await beforeAttempt.getStore()?.();
  try {
    return await DefaultRestOptions.makeRequest(url, init);
  } finally {
    finished?.();
  }
};

export type Lookup = {
  get(path: `/${string}`, params: URLSearchParams | undefined, place: Place): Promise<unknown>;
  permissions(place: Place): bigint;
  intent: boolean;
  wait(ms: number): Promise<void>;
  kind?(place: Place): ChannelType | undefined;
};
type Listing = {
  threads: {
    id: string;
    name: string;
    parent_id: string;
    thread_metadata?: { archive_timestamp: string };
  }[];
  has_more?: boolean;
};

function message(raw: APIMessage, place: Place) {
  if (raw.channel_id !== place.channelId || typeof raw.id !== "string")
    throw Error("取得元が一致しません");
  const ref = raw.message_reference;
  const post = normalize("create", {
    ...place,
    id: raw.id,
    author: raw.author,
    content: raw.content,
    createdTimestamp: Date.parse(raw.timestamp),
    editedTimestamp: raw.edited_timestamp ? Date.parse(raw.edited_timestamp) : null,
    reference: ref ? { type: ref.type ?? 0, messageId: ref.message_id } : null,
    embeds: raw.embeds,
    components: raw.components,
    stickers: raw.sticker_items,
    attachments: raw.attachments.map((a) => ({
      id: a.id,
      name: a.filename,
      size: a.size,
      url: a.url,
    })),
  });
  if (post?.kind !== "create") throw Error("履歴の応答が不正です");
  // Discord omits the field when there are none. The worker sets the mark.
  const items = (raw.reactions ?? []).map(({ emoji, count, count_details }) => ({
    emoji: {
      id: emoji.id,
      name: emoji.name ?? emoji.id ?? "",
      animated: !!emoji.animated,
    },
    count,
    burst: count_details?.burst ?? 0,
  }));
  return { ...post, reactions: { mark: "0", items } };
}

const imageLimit = 1024 * 1024;
export async function emojiImage(id: string, animated: boolean) {
  if (!/^[1-9]\d{0,19}$/.test(id)) throw Error("絵文字の指定が不正です");
  const response = await fetch(
    `https://cdn.discordapp.com/emojis/${id}.${animated ? "gif" : "png"}`,
    { redirect: "error", signal: AbortSignal.timeout(30000) },
  );
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw Error("絵文字の画像を取得できません");
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > imageLimit) throw Error("絵文字の画像が大きすぎます");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function retryDelay(error: unknown) {
  const e = error as {
    status?: number;
    retry_after?: number;
    rawError?: { retry_after?: number };
  };
  return retryAfter({
    status: e?.status ?? 0,
    retry_after: e?.retry_after ?? e?.rawError?.retry_after ?? Number.NaN,
  });
}

export function discordHistory(lookup: Lookup): HistorySource {
  const readable = (p: Place) => access(lookup.permissions(p), lookup.intent, "manual");
  async function get(p: Place, path: `/${string}`, params?: URLSearchParams) {
    for (;;) {
      if (!readable(p)) throw new HistoryDenied();
      try {
        const result = await lookup.get(path, params, p);
        if (!readable(p)) throw new HistoryDenied();
        return result;
      } catch (error) {
        const e = error as { status?: number };
        if (e?.status === 403 || e?.status === 404) throw new HistoryDenied();
        const wait = retryDelay(e);
        if (wait === null) throw error;
        await lookup.wait(wait);
      }
    }
  }
  return {
    readable,
    async page(p, before) {
      if (!readable(p)) throw new HistoryDenied();
      const kind = lookup.kind?.(p);
      if (kind === ChannelType.GuildForum || kind === ChannelType.GuildMedia) return [];
      const rows = await get(
        p,
        Routes.channelMessages(p.channelId),
        new URLSearchParams({ before, limit: String(pageSize) }),
      );
      if (!Array.isArray(rows)) throw Error("履歴の応答が不正です");
      return rows.map((row) => message(row, p));
    },
    async reactors(p, messageId, { id, name }, burst, after) {
      if (!readable(p)) throw new HistoryDenied();
      const query = new URLSearchParams({ type: burst ? "1" : "0", limit: "100" });
      if (after) query.set("after", after);
      const emoji = encodeURIComponent(id ? `${name}:${id}` : name);
      let rows: unknown;
      try {
        rows = await get(p, Routes.channelMessageReaction(p.channelId, messageId, emoji), query);
      } catch (error) {
        // Discord answers 400 for an emoji it no longer knows.
        if ((error as { status?: number }).status === 400) throw new HistoryDenied();
        throw error;
      }
      if (!Array.isArray(rows)) throw Error("リアクションの応答が不正です");
      return (rows as { id: string; username: string }[]).map((u) => ({
        id: u.id,
        name: u.username,
      }));
    },
    image: emojiImage,
    async threads(p) {
      const kind = lookup.kind?.(p);
      if (
        kind !== undefined &&
        ![
          ChannelType.GuildText,
          ChannelType.GuildAnnouncement,
          ChannelType.GuildForum,
          ChannelType.GuildMedia,
        ].includes(kind)
      )
        return [];
      const result = new Map<string, Thread>();
      const read = async (path: `/${string}`, params?: URLSearchParams) => {
        const page = (await get(p, path, params)) as Listing;
        for (const t of page.threads) {
          if (t.parent_id === p.channelId) result.set(t.id, { id: t.id, name: t.name });
        }
        return page;
      };
      await read(Routes.guildActiveThreads(p.guildId));
      async function archived(path: `/${string}`, joined: boolean) {
        const query = new URLSearchParams({ limit: "100" });
        const visited = new Set<string>();
        for (;;) {
          const page = await read(path, query);
          if (!page.has_more) break;
          const last = page.threads.at(-1);
          const before = joined ? last?.id : last?.thread_metadata?.archive_timestamp;
          if (!before || visited.has(before)) throw Error("スレッドの列挙が進みません");
          visited.add(before);
          query.set("before", before);
        }
      }
      await archived(Routes.channelThreads(p.channelId, "public"), false);
      if (kind === undefined || kind === ChannelType.GuildText) {
        const joined = !(lookup.permissions(p) & flags.ManageThreads);
        await archived(
          joined
            ? Routes.channelJoinedArchivedThreads(p.channelId)
            : Routes.channelThreads(p.channelId, "private"),
          joined,
        );
      }
      return [...result.values()];
    },
  };
}

// Only a connected client can supply the bot's own permissions. Never assume an empty result means access.
export function clientHistory(
  client: Client,
  allowed: ReadonlySet<string>,
  ready: (id: string) => boolean = () => true,
  remember?: (guild: string, key: string) => void,
) {
  const channel = ({ guildId, channelId }: Place) =>
    client.guilds.cache.get(guildId)?.channels.cache.get(channelId);
  const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  let nextAt = 0;
  let queue = Promise.resolve();
  function request(p: Place, send: () => Promise<unknown>, interval = 1000) {
    const result = queue.then(async () => {
      async function readyToSend() {
        while (performance.now() < nextAt) await delay(Math.ceil(nextAt - performance.now()));
        if (!source.readable(p)) throw new HistoryDenied();
      }
      for (;;) {
        await readyToSend();
        try {
          return await beforeAttempt.run(async () => {
            await readyToSend();
            return () => {
              nextAt = performance.now() + interval;
            };
          }, send);
        } catch (error) {
          const wait = retryDelay(error);
          if (wait === null) throw error;
          nextAt = performance.now() + wait;
        } finally {
          nextAt = Math.max(nextAt, performance.now() + interval);
        }
      }
    });
    queue = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  const source: HistorySource = discordHistory({
    intent: client.options.intents.has(GatewayIntentBits.MessageContent),
    get: (path, query, p) =>
      request(
        p,
        () => client.rest.get(path, query ? { query } : {}),
        path === Routes.channelMessages(p.channelId) ? pageInterval : 1000,
      ),
    wait: (ms) => delay(ms),
    kind: (p) => channel(p)?.type,
    permissions(p) {
      const item = channel(p);
      return allowed.has(p.guildId) && ready(p.guildId) && item && client.isReady()
        ? permissions(item)
        : 0n;
    },
  });
  return {
    ...source,
    async threads(p: Place) {
      if (!source.readable(p)) throw new HistoryDenied();
      const threads = await source.threads(p);
      for (const t of threads) {
        remember?.(p.guildId, t.id);
        if (channel({ ...p, channelId: t.id })) continue;
        try {
          if (!source.readable(p)) throw new HistoryDenied();
          await request(p, () => client.channels.fetch(t.id));
        } catch (error) {
          const status = (error as { status?: number })?.status;
          if (status !== 403 && status !== 404) throw error;
        }
      }
      return threads;
    },
  };
}
