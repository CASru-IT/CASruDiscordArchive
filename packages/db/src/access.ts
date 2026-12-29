import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import type postgres from "postgres";

type SQL = ReturnType<typeof postgres>;
type Access = {
  revision: number;
  password_hash: string | null;
  state: string;
  bot_id: string | null;
  active: string | null;
  candidate: string | null;
};
export function credentialStore(sql: SQL, secret: string, initial: string) {
  const key = Buffer.from(hkdfSync("sha256", secret, "casru-admin", "discord-bot-token-v1", 32));
  function seal(value: string) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), data]).toString("base64");
  }
  function open(encoded: string) {
    const data = Buffer.from(encoded, "base64");
    const cipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
    cipher.setAuthTag(data.subarray(12, 28));
    return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString("utf8");
  }
  async function read() {
    const [row] = await sql<Access[]>`select * from admin_access where singleton`;
    if (!row) throw Error("認証設定がありません");
    return row;
  }
  return {
    read,
    open,
    async current() {
      return (await read()).password_hash ?? initial;
    },
    async status() {
      const { revision, state, bot_id } = await read();
      return { revision, state, botId: bot_id };
    },
    async login(checked: string, digest: string, expires: Date) {
      return sql.begin(async (tx) => {
        const [row] = await tx`select password_hash from admin_access where singleton for share`;
        if (!row || (row.password_hash ?? initial) !== checked) return false;
        await tx`delete from admin_sessions where expires_at<=now()`;
        await tx`insert into admin_sessions(digest,expires_at) values (${digest},${expires.toISOString()})`;
        return true;
      });
    },
    async update(
      kind: "password" | "bot",
      value: string,
      revision: number,
      checked: string,
      session: string,
    ) {
      return sql.begin(async (tx) => {
        const [row] = await tx`select * from admin_access where singleton for update`;
        if (!row || row.revision !== revision || (row.password_hash ?? initial) !== checked)
          return false;
        const valid =
          await tx`select digest from admin_sessions where digest=${session} and expires_at>clock_timestamp() for update`;
        if (!valid.length) return false;
        if (kind === "password") {
          await tx`update admin_access set password_hash=${value},revision=revision+1,candidate=null,state=case when candidate is null then state else 'cancelled' end where singleton`;
          await tx`delete from admin_sessions`;
        } else {
          await tx`update admin_access set candidate=${seal(value)},state='checking',revision=revision+1 where singleton`;
        }
        return true;
      });
    },
    async accept(row: Access, id: string) {
      const changed =
        await sql`update admin_access set bot_id=${id},active=coalesce(candidate,active),candidate=null,state='connected'
 where singleton and revision=${row.revision} and (bot_id is null or bot_id=${id}) returning revision`;
      return changed.length === 1;
    },
    async reject(row: Access) {
      await sql`update admin_access set state='failed',candidate=null where singleton and revision=${row.revision}`;
    },
    async online() {
      await sql`update admin_access set state='connected' where singleton and state='offline'`;
    },
    async offline() {
      await sql`update admin_access set state='offline' where singleton and state='connected'`;
    },
  };
}
