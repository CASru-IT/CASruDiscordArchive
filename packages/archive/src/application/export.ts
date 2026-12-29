import { type CapturePlace, type Guild, type Selection, searchScope } from "@casru/scope";
import type { ArchivedFile } from "../domain/attachments.js";
import type { Emoji, Reference } from "../domain/observation.js";
import type { Bytes } from "./transfer.js";

export type ExportFile = ArchivedFile & { key: string | null };
type Mark = { conversation: boolean; images: string[] };
export type ExportRecord = {
  id: string;
  guildId: string;
  channelId: string;
  author: string;
  createdAt: Date;
  deletedAt: Date | null;
  reference: Reference;
  extra?: Record<string, unknown> | null;
  // Saved images of the custom emojis written in any version.
  emojis?: { id: string; animated: boolean; key: string | null }[];
  // Oldest first.
  versions: {
    revision: number;
    at: Date;
    current: boolean;
    content: string;
    attachments: ExportFile[];
  }[];
  reactions?: {
    emoji: { id: string | null; name: string; animated: boolean; key: string | null };
    count: number;
    users: { id: string; name: string | null }[];
  }[];
  reactionHistory?: {
    at: Date;
    action: "add" | "remove";
    source: "live" | "sync";
    burst: boolean;
    emoji: { id: string | null; name: string; animated: boolean };
    user: { id: string; name: string | null } | null;
  }[];
};
export type ZipSession = {
  output: Bytes;
  // Pulls the content only as fast as the receiver reads the output.
  addEntry: (name: string, content: Bytes | Uint8Array | string) => Promise<void>;
  finish: () => Promise<void>;
  abort: (reason?: unknown) => Promise<void>;
};
export type Zipper = { open: (signal: AbortSignal) => ZipSession };
export type ExportPort = {
  listGuilds: () => Promise<Guild[]>;
  listPlaceMessageIds: (places: CapturePlace[]) => AsyncIterable<string>;
  marks?: (ids: string[]) => Promise<Map<string, Mark>>;
  readMessage: (id: string) => Promise<ExportRecord | undefined>;
  exists: (id: string) => Promise<boolean>;
  // Replaces one `exists` query per sent post. Receives every post sent so far on each call.
  anyErased?: (ids: ReadonlySet<string>) => Promise<boolean>;
  prepareErasureGuard?: (
    places: CapturePlace[],
    signal?: AbortSignal,
    searchSnapshot?: boolean,
  ) => Promise<{
    snapshotRead?: (id: string) => Promise<ExportRecord | undefined>;
    check: () => Promise<boolean>;
    close: () => Promise<void>;
    ids?: () => AsyncIterable<string>;
    select?: (ids: AsyncIterable<string>) => Promise<void>;
  }>;
  openFile: (key: string) => Promise<Bytes | undefined>;
  zipper: Zipper;
  now?: () => Date;
};
// Conditions and paging belong to the search side. It receives only resolved places and must
// reject, not return no candidates, when the conditions are refused or time out.
type ResultGroup = {
  id: string;
  messageIds: string[];
  matchedIds: string[];
  replyIds: string[];
  attachmentId?: string;
};
type SelectionResult = {
  indexPending: boolean;
  ids: AsyncIterable<string>;
  candidates?: boolean;
  groups?: ResultGroup[];
};
export type ExportSearch = (
  places: CapturePlace[],
  signal?: AbortSignal,
  snapshotRead?: (id: string) => Promise<ExportRecord | undefined>,
) => Promise<SelectionResult>;
export type ExportRequest = { selection: Selection[]; includeThreads?: boolean } & (
  | { mode: "hierarchy" }
  | { mode: "search"; search: ExportSearch }
);

export class ExportScopeError extends Error {
  override name = "ExportScopeError";
  readonly code: "empty" | "unknown";
  readonly unknown: Selection[];
  constructor(code: "empty" | "unknown", unknown: Selection[] = []) {
    super(code === "empty" ? "出力範囲が空です" : "不明な出力範囲があります");
    this.code = code;
    this.unknown = unknown;
  }
}
export class ExportAbortedError extends Error {
  override name = "ExportAbortedError";
  readonly reason: "erased" | "cancelled" | "failed";
  constructor(reason: "erased" | "cancelled" | "failed") {
    super("出力を中断しました");
    this.reason = reason;
  }
}

type MissingFile = {
  messageId: string;
  attachmentId: string;
  name: string;
  status: ArchivedFile["status"] | "missing";
};
type SavedFile = { messageId: string; id: string; name: string; key: string };

const entryPath = (messageId: string, id: string) => `files/${messageId}/${id}`;
const emojiPath = (id: string, animated: boolean) => `emojis/${id}.${animated ? "gif" : "png"}`;

// Copy field by field. Storage keys must not reach the output.
function toJson(
  { reference, versions, reactions, reactionHistory, emojis, ...post }: ExportRecord,
  vectorMark?: Mark,
) {
  const emoji = ({ id, name, animated }: Emoji) => ({ id, name, animated });
  const person = (user: { id: string; name: string | null }) => ({ id: user.id, name: user.name });
  return JSON.stringify({
    id: post.id,
    discordUrl: `https://discord.com/channels/${post.guildId}/${post.channelId}/${post.id}`,
    vectorMark,
    guildId: post.guildId,
    channelId: post.channelId,
    author: post.author,
    createdAt: post.createdAt,
    deletedAt: post.deletedAt,
    reference: reference && { kind: reference.kind, id: reference.id },
    ...(post.extra ? { extra: post.extra } : {}),
    versions: versions.map(({ revision, at, current, content, attachments }) => ({
      revision,
      at,
      current,
      content,
      attachments: attachments.map(({ id, name, size, status, key }) => ({
        id,
        name,
        size,
        status,
        path: status === "saved" && key ? entryPath(post.id, id) : null,
      })),
    })),
    ...(emojis?.length
      ? { emojis: emojis.map((e) => ({ id: e.id, path: emojiPath(e.id, e.animated) })) }
      : {}),
    reactions: (reactions ?? []).map((r) => ({
      emoji: {
        ...emoji(r.emoji),
        path: r.emoji.id && r.emoji.key ? emojiPath(r.emoji.id, r.emoji.animated) : null,
      },
      count: r.count,
      users: r.users.map(person),
    })),
    reactionHistory: (reactionHistory ?? []).map((change) => ({
      at: change.at,
      action: change.action,
      source: change.source,
      burst: change.burst,
      emoji: emoji(change.emoji),
      user: change.user && person(change.user),
    })),
  });
}

function filesOf(post: ExportRecord) {
  const unique = new Map(
    post.versions.flatMap((v) => v.attachments).map((file) => [file.id, file]),
  );
  return [...unique.values()];
}

// A stream that was opened but never read still holds its file. Ending an iterator that has not
// started does not close a Node.js stream, so prefer destroy.
async function release(bytes: Bytes) {
  const stream = bytes as Bytes & { destroy?: () => void };
  if (stream.destroy) stream.destroy();
  else await bytes[Symbol.asyncIterator]().return?.();
}

const notFound = (error: unknown) =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

async function compose(
  port: ExportPort,
  zip: ZipSession,
  ids: AsyncIterable<string>,
  request: ExportRequest,
  scope: { places: CapturePlace[]; indexPending: boolean; groups?: ResultGroup[] | undefined },
  sent: Set<string>,
  snapshotIds: boolean,
  confirm: () => Promise<void>,
) {
  // Retain only attachment metadata; the scoped snapshot itself stays in PostgreSQL.
  const files: SavedFile[] = [];
  const missing: MissingFile[] = [];
  const images = new Map<string, string>();
  let fileCount = 0;
  let messageCount = 0;

  async function* markedIds() {
    const batch: string[] = [];
    async function* flush() {
      const marks = await port.marks?.(batch);
      for (const id of batch) yield { id, mark: marks?.get(id) };
      batch.length = 0;
    }
    for await (const id of ids) {
      batch.push(id);
      if (!port.marks || batch.length === 100) yield* flush();
    }
    if (batch.length) yield* flush();
  }
  async function* messages() {
    yield Buffer.from("[");
    let separator = "";
    for await (const { id, mark } of markedIds()) {
      if (!snapshotIds && sent.has(id)) continue;
      const post = await port.readMessage(id);
      if (!post) {
        // A search index may still list posts erased before the export. None of it has been sent.
        if (request.mode === "search" && !scope.groups) continue;
        throw new ExportAbortedError("erased");
      }
      // The legacy guard checks sent IDs; scoped snapshots are unique and checked by PostgreSQL.
      if (!snapshotIds) sent.add(id);
      messageCount++;
      await confirm();
      for (const { id: fileId, name, status, key } of filesOf(post)) {
        if (status === "saved" && key) files.push({ messageId: id, id: fileId, name, key });
        else missing.push({ messageId: id, attachmentId: fileId, name, status });
      }
      for (const { id, animated, key } of post.emojis ?? [])
        if (key) images.set(emojiPath(id, animated), key);
      for (const { emoji } of post.reactions ?? [])
        if (emoji.id && emoji.key) images.set(emojiPath(emoji.id, emoji.animated), emoji.key);
      yield Buffer.from(separator + toJson(post, mark));
      separator = ",\n";
    }
    yield Buffer.from("]");
  }
  async function* confirmed(bytes: Bytes) {
    for await (const chunk of bytes) {
      await confirm();
      yield chunk;
    }
  }
  async function open(key: string) {
    try {
      return await port.openFile(key);
    } catch (error) {
      if (notFound(error)) return;
      throw error;
    }
  }

  await zip.addEntry("messages.json", messages());
  if (scope.groups) {
    const expected = new Set(scope.groups.flatMap((g) => g.messageIds));
    if (messageCount !== expected.size) throw new ExportAbortedError("erased");
    await confirm();
    await zip.addEntry("results.json", JSON.stringify(scope.groups));
  }
  for (const { messageId, id, name, key } of files) {
    await confirm();
    const bytes = await open(key);
    if (!bytes) {
      // Erasure removes the file too. Do not report that as a lost attachment.
      await confirm();
      missing.push({ messageId, attachmentId: id, name, status: "missing" });
      continue;
    }
    try {
      await zip.addEntry(entryPath(messageId, id), confirmed(bytes));
    } finally {
      await release(bytes);
    }
    fileCount++;
  }
  for (const [path, key] of images) {
    await confirm();
    const bytes = await open(key);
    if (!bytes) continue;
    try {
      await zip.addEntry(path, confirmed(bytes));
    } finally {
      await release(bytes);
    }
  }
  await confirm();
  const { selection, mode, includeThreads = true } = request;
  const { places, indexPending } = scope;
  await zip.addEntry(
    "manifest.json",
    JSON.stringify({
      version: 1,
      source: mode,
      exportedAt: port.now?.() ?? new Date(),
      selection: selection.map(({ guildId, nodeId }) => ({ guildId, nodeId })),
      includeThreads,
      places,
      complete: !indexPending && !missing.length,
      indexPending,
      ...(scope.groups ? { resultCount: scope.groups.length } : {}),
      messageCount,
      fileCount,
      missingAttachments: missing,
    }),
  );
  await zip.finish();
}

async function* nothing(): AsyncGenerator<string> {}

// Rejects before anything is sent when the selection or the search is refused. The ZIP process
// starts with the first read of the output and ends with it, whether completed or abandoned.
export async function exportArchive(
  port: ExportPort,
  request: ExportRequest,
  { signal }: { signal?: AbortSignal | undefined } = {},
): Promise<{ output: Bytes }> {
  const { selection, includeThreads = true } = request;
  if (!selection.length) throw new ExportScopeError("empty");
  const { places, unknown } = searchScope(await port.listGuilds(), selection, { includeThreads });
  if (unknown.length) throw new ExportScopeError("unknown", unknown);
  if (request.mode === "search" && !places.length) throw new ExportScopeError("empty");
  if (signal?.aborted) throw new ExportAbortedError("cancelled");
  type Guard = Awaited<ReturnType<NonNullable<ExportPort["prepareErasureGuard"]>>>;
  let earlyGuard: Guard | undefined;
  let found: SelectionResult = {
    indexPending: false,
    ids: nothing(),
  };
  try {
    if (request.mode === "search" && places.length) {
      // The DB generation snapshot precedes PIT creation: an erasure in between cannot be lost.
      earlyGuard = await port.prepareErasureGuard?.(places, signal, true);
      if (signal?.aborted) throw new ExportAbortedError("cancelled");
      found = await request.search(places, signal, earlyGuard?.snapshotRead);
    } else if (places.length) {
      found = { indexPending: false, ids: port.listPlaceMessageIds(places) };
    }
  } catch (error) {
    await earlyGuard?.close();
    throw error;
  }
  const { ids, indexPending } = found;
  const closeCandidates = async () => {
    if (found.candidates) await ids[Symbol.asyncIterator]().return?.();
  };
  let unusedRelease: Promise<void> | undefined;
  const releaseUnused = () => {
    unusedRelease ??= (async () => {
      try {
        await closeCandidates();
      } finally {
        await earlyGuard?.close();
      }
    })();
    return unusedRelease;
  };
  if (signal?.aborted) {
    await releaseUnused();
    throw new ExportAbortedError("cancelled");
  }
  const abandonCandidates = () => {
    void releaseUnused().catch(() => {});
  };
  if (found.candidates || earlyGuard)
    signal?.addEventListener("abort", abandonCandidates, { once: true });

  async function* output() {
    signal?.removeEventListener("abort", abandonCandidates);
    if (signal?.aborted) {
      await releaseUnused();
      throw new ExportAbortedError("cancelled");
    }
    let guard: Guard | undefined = earlyGuard;
    try {
      guard ??= await port.prepareErasureGuard?.(places, signal);
      if (found.candidates) {
        if (!guard?.select || !guard.ids) throw new Error("検索対象の照合がありません");
        await guard.select(ids);
        if (await guard.check()) throw new ExportAbortedError("erased");
      }
    } catch (error) {
      try {
        await closeCandidates();
      } finally {
        await guard?.close();
      }
      throw error instanceof ExportAbortedError
        ? error
        : new ExportAbortedError(signal?.aborted ? "cancelled" : "failed");
    }
    if (signal?.aborted) {
      try {
        await closeCandidates();
      } finally {
        await guard?.close();
      }
      throw new ExportAbortedError("cancelled");
    }
    const abandoned = new AbortController();
    let zip: ZipSession;
    try {
      zip = port.zipper.open(
        signal ? AbortSignal.any([signal, abandoned.signal]) : abandoned.signal,
      );
    } catch {
      await guard?.close();
      throw new ExportAbortedError(signal?.aborted ? "cancelled" : "failed");
    }
    let failure: ExportAbortedError | undefined;
    const sent = new Set<string>();
    async function confirm() {
      if (guard) {
        if (await guard.check()) throw new ExportAbortedError("erased");
      } else if (port.anyErased) {
        if (await port.anyErased(sent)) throw new ExportAbortedError("erased");
      } else {
        for (const id of sent) if (!(await port.exists(id))) throw new ExportAbortedError("erased");
      }
    }
    const snapshotIds = !!guard?.ids && (request.mode === "hierarchy" || !!found.candidates);
    const writing = compose(
      port,
      zip,
      snapshotIds && guard?.ids ? guard.ids() : ids,
      request,
      { places, indexPending, groups: found.groups },
      sent,
      snapshotIds,
      confirm,
    ).catch(async (error: unknown) => {
      // Storage, DB and process errors can contain paths, keys or post contents.
      failure ??=
        error instanceof ExportAbortedError
          ? error
          : new ExportAbortedError(signal?.aborted ? "cancelled" : "failed");
      await zip.abort(failure);
    });
    try {
      for await (const chunk of zip.output) {
        await confirm();
        yield chunk;
      }
      await writing;
    } catch (error) {
      if (error instanceof ExportAbortedError) failure = error;
      await zip.abort(error);
      await writing;
      failure ??= new ExportAbortedError(signal?.aborted ? "cancelled" : "failed");
    } finally {
      abandoned.abort();
      try {
        await writing;
      } finally {
        await guard?.close();
      }
    }
    if (failure) throw failure;
  }
  return { output: output() };
}
