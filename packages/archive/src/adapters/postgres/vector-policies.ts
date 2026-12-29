import type { Database, Transaction } from "@casru/db";
import type { Guild, Rule } from "@casru/scope";
import { eq, inArray, sql } from "drizzle-orm";
import { vectorPolicies as policies, vectorUpdates as scans } from "./schema.js";

type Policy = typeof policies.$inferSelect;
type Change = { guildId: string } & ({ enabled: boolean } | { nodeId: string; rule: Rule });

// Serialize policy edits with reconciliation and the older selection API only.
export async function lockPolicies(tx: Transaction) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('vector-policies'))`);
}
async function apply(tx: Transaction, guild: Guild, policy: Policy, discovery = false) {
  const { guildId, enabledSince, overrides } = policy;
  const current = await tx
    .select({ id: scans.channelId })
    .from(scans)
    .where(eq(scans.guildId, guildId));
  const stale = new Set(current.map((r) => r.id));
  const nodes = new Map(guild.nodes.map((n) => [n.id, n]));
  const additions: (typeof scans.$inferInsert)[] = [];
  if (enabledSince)
    for (const n of guild.nodes) {
      if (n.kind === "category") continue;
      const owner = n.kind === "thread" ? nodes.get(n.parentId ?? "") : n;
      if (!owner) continue;
      const rule = overrides[n.id] ?? overrides[owner.id] ?? overrides[owner.parentId ?? ""];
      if (rule !== "exclude" && !stale.delete(n.id))
        additions.push({
          guildId,
          channelId: n.id,
          enabledAt: discovery ? enabledSince : new Date(),
        });
    }
  const ids = [...stale];
  for (let i = 0; i < ids.length; i += 1000)
    await tx.delete(scans).where(inArray(scans.channelId, ids.slice(i, i + 1000)));
  for (let i = 0; i < additions.length; i += 1000)
    await tx
      .insert(scans)
      .values(additions.slice(i, i + 1000))
      .onConflictDoNothing();
}
export function vectorPolicies(db: Database, guilds: () => Promise<Guild[]>) {
  return {
    async policies() {
      return (await db.select().from(policies)).map((p) => ({
        guildId: p.guildId,
        enabled: !!p.enabledSince,
        overrides: Object.entries(p.overrides).map(([nodeId, rule]) => ({ nodeId, rule })),
      }));
    },
    async changePolicy(change: Change) {
      const guild = (await guilds()).find((g) => g.id === change.guildId);
      if (!guild) return false;
      const guildId = guild.id;
      return db.transaction(async (tx) => {
        await lockPolicies(tx);
        const [saved] = await tx.select().from(policies).where(eq(policies.guildId, guildId));
        const policy: Policy = saved ?? { guildId, enabledSince: null, overrides: {} };
        if (!saved) {
          // Keep existing place selections when the administrator first edits this server.
          const old = await tx
            .select({ id: scans.channelId })
            .from(scans)
            .where(eq(scans.guildId, guildId));
          if (old.length) {
            const ids = new Set(old.map((r) => r.id));
            policy.enabledSince = new Date();
            for (const n of guild.nodes) {
              if (n.kind === "channel" && !ids.has(n.id)) policy.overrides[n.id] = "exclude";
              if (n.kind === "thread" && ids.has(n.id) !== ids.has(n.parentId ?? ""))
                policy.overrides[n.id] = ids.has(n.id) ? "include" : "exclude";
            }
          }
        }
        if ("enabled" in change) {
          policy.enabledSince = change.enabled ? (policy.enabledSince ?? new Date()) : null;
        } else {
          const node = guild.nodes.find((n) => n.id === change.nodeId);
          if (!node || node.kind === "thread") return false;
          if (change.rule === "inherit") delete policy.overrides[node.id];
          else policy.overrides[node.id] = change.rule;
          // Legacy selection could override individual threads. An explicit change
          // to their channel or category restores normal thread inheritance.
          const owners = new Set([node.id]);
          if (node.kind === "category")
            for (const child of guild.nodes) {
              if (child.parentId === node.id && child.kind === "channel") owners.add(child.id);
            }
          for (const child of guild.nodes) {
            if (child.kind === "thread" && owners.has(child.parentId ?? ""))
              delete policy.overrides[child.id];
          }
        }
        await tx
          .insert(policies)
          .values(policy)
          .onConflictDoUpdate({
            target: policies.guildId,
            set: { enabledSince: policy.enabledSince, overrides: policy.overrides },
          });
        await apply(tx, guild, policy);
        return true;
      });
    },
    async reconcilePolicies() {
      const active = await db
        .select({ id: policies.guildId })
        .from(policies)
        .where(sql`${policies.enabledSince} is not null`);
      if (!active.length) return;
      const known = new Map((await guilds()).map((g) => [g.id, g]));
      for (const { id } of active) {
        const guild = known.get(id);
        if (!guild) continue;
        await db.transaction(async (tx) => {
          await lockPolicies(tx);
          const [p] = await tx.select().from(policies).where(eq(policies.guildId, id));
          if (p?.enabledSince) await apply(tx, guild, p, true);
        });
      }
    },
  };
}
