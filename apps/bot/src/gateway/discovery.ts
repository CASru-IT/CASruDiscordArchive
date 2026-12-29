import type { Node, SourceChange } from "@casru/scope";
import {
  ChannelType,
  type Client,
  Events,
  PermissionFlagsBits as flags,
  type Guild,
  type GuildBasedChannel,
} from "discord.js";

type Snapshot = {
  id: string;
  name: string;
  icon?: string | null;
  nodes: Omit<Node, "rule" | "since" | "removed">[];
};
export type Discovery = {
  allowed: ReadonlySet<string>;
  automatic?: Set<string>;
  discover: (snapshot: Snapshot) => Promise<void>;
  known?: (guildId: string) => string[];
  missed?: () => void;
};
export function permissions(item: GuildBasedChannel) {
  const me = item.guild.members.me;
  if (!me || !item.guild.available) return 0n;
  const grants = item.permissionsFor(me);
  if (!grants) return 0n;
  if (item.type === ChannelType.PrivateThread && !item.joined && !grants.has(flags.ManageThreads))
    return 0n;
  if (item.isVoiceBased() && !grants.has(flags.Connect)) return 0n;
  return grants.has(flags.Administrator)
    ? flags.ViewChannel | flags.ReadMessageHistory | flags.ManageThreads
    : grants.bitfield;
}
// Discord lists channels outside categories first, and voice channels below the text
// channels of the same level. Positions are only comparable within those groups.
export function displayOrder<T extends { id: string; type: ChannelType; rawPosition: number }>(
  items: T[],
) {
  const group = (item: T) =>
    item.type === ChannelType.GuildCategory
      ? 2
      : item.type === ChannelType.GuildVoice || item.type === ChannelType.GuildStageVoice
        ? 1
        : 0;
  return [...items].sort(
    (a, b) =>
      group(a) - group(b) ||
      a.rawPosition - b.rawPosition ||
      (BigInt(a.id) < BigInt(b.id) ? -1 : 1),
  );
}
function snapshot(guild: Guild): Snapshot {
  const nodes: Snapshot["nodes"] = [];
  const all = [...guild.channels.cache.values()];
  const positions = new Map(
    displayOrder(all.filter((item) => !item.isThread())).map((item, index) => [item.id, index]),
  );
  for (const item of all) {
    const category = item.type === ChannelType.GuildCategory;
    if (
      !category &&
      !item.isTextBased() &&
      item.type !== ChannelType.GuildForum &&
      item.type !== ChannelType.GuildMedia
    )
      continue;
    nodes.push({
      id: item.id,
      name: item.name,
      parentId: item.parentId,
      kind: category ? "category" : item.isThread() ? "thread" : "channel",
      accessible: category || !!(permissions(item) & flags.ViewChannel),
      ...(positions.has(item.id) ? { position: positions.get(item.id) as number } : {}),
    });
  }
  return { id: guild.id, name: guild.name, icon: guild.icon, nodes };
}

export function trackGuilds(
  client: Client,
  options: Discovery,
  mark: (e: SourceChange) => Promise<void>,
) {
  const { allowed } = options;
  const active = new Set<string>();
  const pending = new Map<string, Promise<void>>();
  const disconnected = new Set<number>();
  let terminal = false;
  let resumed: Promise<void> | undefined;
  let wake: (() => void) | undefined;
  function release() {
    wake?.();
    resumed = undefined;
    wake = undefined;
  }
  const known = new Map<string, Set<string>>();
  function remember(id: string, key: string) {
    if (!known.has(id)) known.set(id, new Set());
    known.get(id)?.add(key);
  }
  const busy = (id: string) => disconnected.size > 0 || pending.has(id) || !client.isReady();
  const ready = (id: string) => active.has(id) && !busy(id);
  function historyReady(id: string) {
    if (busy(id)) throw Error("再検出または切断のため手動取得を中断します");
    return active.has(id);
  }
  function schedule(id: string, work: () => Promise<void>) {
    if (!allowed.has(id)) return;
    const task = (pending.get(id) ?? Promise.resolve())
      .then(work)
      .catch(async () => {
        active.delete(id);
        options.missed?.();
        console.error("取得元の検出に失敗しました");
        await mark({ guildId: id, state: "unavailable" }).catch(() => {});
      })
      .finally(() => {
        if (pending.get(id) === task) pending.delete(id);
      });
    pending.set(id, task);
  }
  function lost(event: SourceChange) {
    schedule(event.guildId, async () => {
      if (event.state !== "removed") active.delete(event.guildId);
      else known.get(event.guildId)?.delete(event.channelId);
      await mark(event);
    });
  }
  function refresh(guild: Guild, restore = false) {
    const id = guild.id;
    options.automatic?.add(id);
    if (!guild.available) {
      lost({ guildId: id, state: "unavailable" });
      return;
    }
    schedule(id, async () => {
      if (restore) for (const key of options.known?.(id) ?? []) remember(id, key);
      for (const key of known.get(id) ?? []) {
        if (guild.channels.cache.has(key)) continue;
        try {
          await client.channels.fetch(key);
        } catch (error) {
          if (![403, 404].includes((error as { status: number }).status)) throw error;
          known.get(id)?.delete(key);
        }
      }
      if (!guild.available || !guild.members.me) throw Error("取得元が利用できません");
      const current = snapshot(guild);
      for (const node of current.nodes) if (node.kind === "thread") remember(id, node.id);
      await options.discover(current);
      active.add(id);
    });
  }
  function reconnect() {
    disconnected.clear();
    terminal = false;
    release();
    if (options.automatic) for (const id of client.guilds.cache.keys()) options.automatic.add(id);
    for (const id of allowed) {
      const guild = client.guilds.cache.get(id);
      if (guild) refresh(guild, true);
      else lost({ guildId: id, state: "left" });
    }
  }
  client.on(Events.ClientReady, reconnect);
  client.on(Events.GuildAvailable, (g) => refresh(g, true));
  client.on(Events.GuildCreate, (g) => refresh(g, true));
  client.on(Events.GuildUpdate, (_, g) => refresh(g));
  client.on(Events.ChannelCreate, (c) => {
    if ("guild" in c) refresh(c.guild);
  });
  client.on(Events.ChannelUpdate, (_, c) => {
    if ("guild" in c) refresh(c.guild);
  });
  client.on(Events.ThreadCreate, (c) => refresh(c.guild));
  client.on(Events.ThreadUpdate, (_, c) => refresh(c.guild));
  client.on(Events.ThreadListSync, (_, g) => refresh(g));
  client.on(Events.ThreadMembersUpdate, (_a, _r, c) => refresh(c.guild));
  client.on(Events.GuildRoleUpdate, (_, role) => refresh(role.guild));
  client.on(Events.GuildRoleDelete, (role) => refresh(role.guild));
  client.on(Events.GuildRoleCreate, (role) => refresh(role.guild));
  client.on(Events.GuildMemberUpdate, (_, me) => {
    if (me.id === me.guild.members.me?.id) refresh(me.guild);
  });
  function interrupt(id: number) {
    disconnected.add(id);
    active.clear();
    options.missed?.();
  }
  function restore(id: number) {
    if (disconnected.delete(id) && disconnected.size === 0) reconnect();
  }
  client.on(Events.ShardDisconnect, (_, id) => {
    interrupt(id);
    terminal = true;
    release();
  });
  client.on(Events.ShardReconnecting, (id) => {
    interrupt(id);
    if (!terminal)
      resumed ??= new Promise<void>((resolve) => {
        wake = resolve;
      });
  });
  client.on(Events.ShardResume, restore);
  client.on(Events.ShardReady, restore);
  async function settled(id?: string) {
    while (id ? pending.has(id) : pending.size)
      await (id ? pending.get(id) : Promise.all(pending.values()));
  }
  return {
    reconnect,
    ready,
    historyReady,
    connected: () => !terminal && disconnected.size === 0 && client.isReady(),
    async beforeSave(id: string) {
      // Gateway replay arrives before RESUMED. Re-check the refreshed hierarchy
      // before releasing a message into its normal per-ID queue.
      while (resumed || pending.has(id)) await (resumed ?? pending.get(id));
    },
    remember,
    settled,
    lost,
    refresh,
    retry: (id: string) => !busy(id) && !active.has(id),
  };
}
