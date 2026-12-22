type Version<T> = {
  revision: number;
  at: T;
  content: string;
  files: { id: string; name: string; size: number }[];
};
type Post<T> = {
  id: string;
  guildId: string;
  channelId: string;
  author: string;
  createdAt: T;
  deletedAt: T | null;
  current: number;
  versions: Version<T>[];
};
type Erased = { id: string; erased: true };
export type Snapshot = Post<Date> | Erased;
export type SearchDocument = (Post<string> & { erased: false }) | Erased;
export function project(_snapshot: Snapshot): SearchDocument {
  throw new Error("検索記録への投影は未実装");
}
