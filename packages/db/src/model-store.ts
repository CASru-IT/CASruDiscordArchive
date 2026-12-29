import { readFileSync } from "node:fs";
import type postgres from "postgres";

export function modelSecret() {
  return readFileSync("/run/secrets/db_password", "utf8").trim();
}
export function modelStore(sql: ReturnType<typeof postgres>) {
  return {
    async read() {
      const [row] = await sql<
        { revision: number; data: string }[]
      >`select revision,sealed as data from model_settings where singleton`;
      if (!row) throw Error("モデル設定を取得できません");
      return row;
    },
    async save(revision: number, data: string, event: Record<string, string | number>) {
      return sql.begin(async (tx) => {
        const result =
          await tx`update model_settings set revision=revision+1,sealed=${data} where singleton and revision=${revision} returning revision`;
        if (!result.length) return false;
        await tx`insert into model_audit(event) values (${JSON.stringify(event)}::jsonb)`;
        return true;
      });
    },
    async log(event: Record<string, string | number>) {
      await sql`insert into model_audit(event) values (${JSON.stringify(event)}::jsonb)`;
    },
    async history(before?: string) {
      const rows = await sql<
        { id: string; at: string; event: string }[]
      >`select id,recorded_at as at,event::text as event from model_audit where id < ${before ?? "9223372036854775807"}::bigint order by id desc limit 50`;
      return rows.map((r) => ({
        ...JSON.parse(r.event),
        id: String(r.id),
        at: new Date(r.at).toISOString(),
      }));
    },
  };
}
