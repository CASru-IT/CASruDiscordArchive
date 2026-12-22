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
export function project(snapshot: Snapshot): SearchDocument {
  if ("erased" in snapshot) return { id: snapshot.id, erased: true };
  const { id, guildId, channelId, author, createdAt, deletedAt, current, versions } = snapshot;
  return {
    id,
    guildId,
    channelId,
    author,
    createdAt: createdAt.toISOString(),
    deletedAt: deletedAt?.toISOString() ?? null,
    current,
    erased: false,
    versions: versions.map(({ revision, at, content, files }) => ({
      revision,
      at: at.toISOString(),
      content,
      files: files.map(({ id, name, size }) => ({ id, name, size })),
    })),
  };
}
