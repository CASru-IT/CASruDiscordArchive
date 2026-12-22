import { strict as assert } from "node:assert";
import { erase } from "@casru/archive/postgres";
import type { connect } from "@casru/db";

export function eraseAfterTargetRead(
  db: ReturnType<typeof connect>["db"],
  aroundGuild: string,
  aroundChannel: string,
  target: string,
) {
  const racing = Object.create(db) as typeof db;
  racing.select = ((fields?: Record<string, unknown>) => {
    const query = db.select(fields as never);
    if (!fields || Object.keys(fields).sort().join(",") !== "createdAt,id") return query;
    const from = query.from.bind(query);
    query.from = ((...args: Parameters<typeof query.from>) => {
      const source = from(...args);
      const where = source.where.bind(source);
      source.where = ((...conditions: Parameters<typeof source.where>) => {
        const filtered = where(...conditions);
        const limit = filtered.limit.bind(filtered);
        filtered.limit = ((...limits: Parameters<typeof filtered.limit>) => {
          const result = limit(...limits);
          return Promise.resolve(result).then(async (rows) => {
            assert.equal(rows.length, 1);
            assert.deepEqual(
              await erase(db, { remove: async () => {} }, aroundGuild, aroundChannel, target, true),
              { blocked: true, pending: 0 },
            );
            return rows;
          }) as unknown as typeof result;
        }) as typeof filtered.limit;
        return filtered;
      }) as typeof source.where;
      return source;
    }) as typeof query.from;
    return query;
  }) as typeof db.select;
  return racing;
}
