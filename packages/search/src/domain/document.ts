type InputFile = { id: string; name: string; size: number };
type OutputFile = InputFile & { extensions: string[] };
type InputVersion = {
  revision: number;
  at: Date;
  content: string;
  files: InputFile[];
};
type OutputVersion = {
  revision: number;
  current: boolean;
  id: string;
  author: string;
  createdAt: string;
  edited: boolean;
  deleted: boolean;
  at: string;
  content: string;
  files: OutputFile[];
};
type Post<T, V> = {
  id: string;
  guildId: string;
  channelId: string;
  author: string;
  createdAt: T;
  deletedAt: T | null;
  current: number;
  versions: V[];
};
type Erased = { id: string; erased: true };
export type Snapshot = Post<Date, InputVersion> | Erased;
export type SearchDocument = (Post<string, OutputVersion> & { erased: false }) | Erased;

export function projectDocument(
  snapshot: Snapshot,
  extensions: (name: string) => string[],
): SearchDocument {
  if ("erased" in snapshot) return { id: snapshot.id, erased: true };
  const { id, guildId, channelId, author, createdAt, deletedAt, current, versions } = snapshot;
  const created = createdAt.toISOString();
  const deleted = deletedAt !== null;
  const edited =
    versions.length > 1 || versions.some((version) => version.at.getTime() !== createdAt.getTime());
  return {
    id,
    guildId,
    channelId,
    author,
    createdAt: created,
    deletedAt: deletedAt?.toISOString() ?? null,
    current,
    erased: false,
    versions: versions.map(({ revision, at, content, files }) => ({
      revision,
      current: revision === current,
      id,
      author,
      createdAt: created,
      edited,
      deleted,
      at: at.toISOString(),
      content,
      files: files.map(({ id, name, size }) => ({
        id,
        name,
        size,
        extensions: extensions(name),
      })),
    })),
  };
}
