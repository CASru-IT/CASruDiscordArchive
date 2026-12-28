import { createHash } from "node:crypto";
import type { AutoScan, AutoUnit, Storage } from "@casru/archive";
import type { WindowPost } from "../../application/windows.js";
import { type Conversation, vectorUnits } from "../../application/windows.js";
import { indexedVectors, writeVector } from "../opensearch/vectors.js";
import { type Generation, GenerationError, maxImageBytes, type Photo } from "./client.js";
import { schedule } from "./schedule.js";

type Place = { guildId: string; channelId: string };
type Target = Place & {
  auto?: AutoScan;
  upper: string;
  selected?: string[];
  done: boolean;
  generated: number;
  missing: number;
  reasons: string[];
};
type Lease<G> = {
  job: { targets: Target[]; limit: number | null };
  guard: G;
  renew(): Promise<void>;
  save(): Promise<void>;
  finish(state: "completed" | "partial" | "interrupted", reason?: string): Promise<void>;
};
type Jobs<G> = { claim(): Promise<Lease<G> | undefined>; allowed(): boolean };
type VectorSource = Omit<WindowPost, "images"> & {
  inputAt: Date;
  deletedAt: Date | null;
  generation: string;
  fingerprint: string;
  attachments: {
    id: string;
    key: string | null;
    status: import("@casru/archive").AttachmentState;
    name: string;
    size: number;
  }[];
};
type Space = ReturnType<typeof space>;
type VectorPlan = Space & {
  inputHash: string;
  refs: { source: VectorSource; role: "image" | "primary" | "reply"; attachmentId?: string }[];
};
type Store<G> = {
  sources(place: Place): Promise<VectorSource[]>;
  captions(
    place: Place,
    profile: string,
  ): Promise<{ messageId: string; attachmentId: string; fingerprint: string; caption: string }[]>;
  saveCaption(
    source: VectorSource,
    attachmentId: string,
    profile: string,
    caption: string,
    guard: G,
  ): Promise<boolean>;
  inventory(
    place: Target,
  ): Promise<{ id: string; kind: Space["kind"]; profile: string; ready: boolean }[]>;
  ready(
    place: Place,
    spec: Space,
  ): Promise<
    { id: string; inputHash: string | null; refs: { role: string; messageId: string }[] }[]
  >;
  stage(plan: VectorPlan, guard: G): Promise<(Space & { id: string }) | undefined>;
  publish(id: string, guard: G): Promise<boolean>;
  retire(ids: string[], guard: G): Promise<void>;
};
type File = VectorSource["attachments"][number];
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
function mime(file: File) {
  const ext = file.name.toLowerCase().split(".").pop();
  return ext && ["png", "jpg", "jpeg", "webp", "gif"].includes(ext)
    ? "image/" + (ext === "jpg" ? "jpeg" : ext)
    : undefined;
}
async function read(storage: Storage, file: File): Promise<Photo | undefined> {
  const format = mime(file);
  if (!format || !file.key || file.size > maxImageBytes) return;
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for await (const chunk of await storage.read(file.key)) {
      length += chunk.byteLength;
      if (length > maxImageBytes) return;
      chunks.push(chunk);
    }
  } catch {
    return;
  }
  if (!length || length !== file.size) return;
  return { mime: format, bytes: Buffer.concat(chunks) };
}
function space(model: Generation, kind: "image" | "conversation") {
  return { kind, profile: model.profile(kind), dimensions: model.dimensions(kind) };
}
class Stop extends Error {}
export async function runVectorJob<G>(
  jobs: Jobs<G>,
  store: Store<G>,
  disk: Storage,
  base: string | undefined,
  provider: () => Generation,
  stopping: () => boolean = () => false,
) {
  const lease = await jobs.claim();
  if (!lease) return false;
  let lost = false;
  const timer = setInterval(() => {
    void lease.renew().catch(() => {
      lost = true;
    });
  }, 20000);
  try {
    if (stopping()) throw new Stop("stopped");
    if (!base) throw new Stop("index");
    const model = provider();
    const profiles = (g: Generation) =>
      ["image", "conversation", "caption"]
        .map((k) => g.profile(k as "image" | "conversation" | "caption"))
        .join("/");
    const expected = profiles(model);
    function check() {
      if (stopping()) throw new Stop("stopped");
      if (lost) throw new Stop("expired");
      if (!jobs.allowed()) throw new Stop("capacity");
      if (profiles(provider()) !== expected) throw new Stop("configuration");
    }
    for (const target of lease.job.targets) {
      if (target.done) continue;
      check();
      await build(target, lease, store, disk, base, model, check);
      check();
      target.done = true;
      delete target.selected;
      await lease.save();
    }
    await lease.finish(lease.job.targets.some((t) => t.missing) ? "partial" : "completed");
  } catch (error) {
    const reason =
      error instanceof Stop
        ? error.message
        : error instanceof GenerationError
          ? error.code
          : "storage";
    await lease.finish("interrupted", reason).catch(() => {
      /* Only the current owner may finish. */
    });
  } finally {
    clearInterval(timer);
  }
  return true;
}
async function build<G>(
  target: Target,
  lease: Lease<G>,
  store: Store<G>,
  disk: Storage,
  base: string,
  model: Generation,
  check: () => void,
) {
  const within = (p: VectorSource) => BigInt(p.id) <= BigInt(target.upper);
  const posts = (await store.sources(target)).filter(within);
  const byId = new Map(posts.map((p) => [p.id, p]));
  const captionProfile = model.profile("caption");
  const captions = new Map<string, string>();
  const key = (id: string, file: string) => id + "/" + file;
  for (const row of await store.captions(target, captionProfile))
    if (byId.get(row.messageId)?.fingerprint === row.fingerprint)
      captions.set(key(row.messageId, row.attachmentId), row.caption);
  const image = space(model, "image"),
    talk = space(model, "conversation");
  const existing = new Map<string, string>();
  const indexed: string[][] = [];
  // Only currently valid, indexed units with the exact same ordered sources can be retained.
  const prior = new Map<string, string>();
  const inventory = await store.inventory(target);
  for (const spec of [image, talk]) {
    const ready = await store.ready(target, spec);
    const present = await indexedVectors(
      base,
      spec,
      ready.map((u) => u.id),
    );
    for (const u of ready)
      if (u.inputHash && present.has(u.id)) {
        existing.set(u.inputHash, u.id);
        if (spec.kind === "conversation") {
          if (target.auto)
            indexed.push(
              u.refs
                .filter((r) => r.role === "primary")
                .flatMap((r) => byId.get(r.messageId)?.generation ?? []),
            );
          prior.set(hash(u.refs.map((r) => [r.role, r.messageId])), u.inputHash);
        }
      }
  }
  function units() {
    return vectorUnits(
      target,
      posts.map((post) => ({
        ...post,
        images: post.attachments
          .filter(mime)
          .map((f) => ({ ...f, caption: captions.get(key(post.id, f.id)) ?? "" })),
      })),
    );
  }
  const source = (id: string) => {
    const post = byId.get(id);
    if (!post) throw new Stop("changed");
    return post;
  };
  function conversation(c: Conversation) {
    const refs = [
      ...c.primary.map((id) => ({ source: source(id), role: "primary" as const })),
      ...c.replies.map((id) => ({ source: source(id), role: "reply" as const })),
    ];
    return {
      ...talk,
      refs,
      inputHash: hash([
        talk.profile,
        captionProfile,
        c.text,
        refs.map((r) => [r.role, r.source.fingerprint]),
      ]),
    };
  }
  const files = posts.flatMap((post) =>
    post.attachments.filter(mime).map((file) => ({
      post,
      file,
      plan: {
        ...image,
        refs: [{ source: post, role: "image" as const, attachmentId: file.id }],
        inputHash: hash([image.profile, post.fingerprint, file.id]),
      },
    })),
  );
  const needed = new Set<string>();
  for (const { post, file, plan } of files)
    if (!captions.has(key(post.id, file.id)) || !existing.has(plan.inputHash)) needed.add(post.id);
  const initial = units();
  for (const c of initial.conversations)
    if (!existing.has(conversation(c).inputHash)) for (const id of c.primary) needed.add(id);
  for (const skipped of initial.skipped) needed.add(skipped.id);
  if (lease.job.limit !== null && !target.selected) {
    target.selected = posts
      .filter((p) => needed.has(p.id))
      .sort(
        (a, b) =>
          b.createdAt.getTime() - a.createdAt.getTime() || (BigInt(a.id) > BigInt(b.id) ? -1 : 1),
      )
      .slice(0, lease.job.limit)
      .map((p) => p.generation);
    await lease.save();
  }
  const selected = new Set(target.selected);
  const scan = target.auto
    ? schedule(target.auto, source, indexed, initial.conversations)
    : undefined;
  let active: AutoUnit | undefined;
  async function start(unit: AutoUnit | undefined) {
    if (unit && scan) {
      if (!scan.due(unit)) return false;
      unit.state = "running";
      active = unit;
      await lease.save();
    }
    return true;
  }
  function complete() {
    if (active?.state === "running") active.state = "done";
    active = undefined;
  }
  const includes = (id: string) => !target.selected || selected.has(source(id).generation);
  target.missing = 0;
  target.reasons = [];
  function missing(reason: string) {
    if (active) {
      active.state = "manual";
      active.reason = reason;
    }
    target.missing++;
    if (!target.reasons.includes(reason)) target.reasons.push(reason);
  }
  async function generate<T>(purpose: string, call: () => Promise<T>) {
    const failure = scan?.blocked.get(purpose);
    if (failure) {
      missing(failure);
      return;
    }
    check();
    await lease.renew();
    try {
      return await call();
    } catch (error) {
      if (scan && error instanceof GenerationError) {
        const code = purpose + "." + error.code;
        if (error.code === "unavailable" || error.code === "unconfigured")
          scan.blocked.set(purpose, code);
        missing(code);
        return;
      }
      if (
        !(error instanceof GenerationError) ||
        error.code === "unavailable" ||
        error.code === "timeout" ||
        error.code === "unconfigured"
      )
        throw error;
      missing(purpose + "." + error.code);
    }
  }
  async function embed(plan: VectorPlan, call: () => Promise<number[]>) {
    const vector = await generate(plan.kind, call);
    if (!vector) return;
    check();
    const unit = await store.stage(plan, lease.guard);
    if (!unit) throw new Stop("changed");
    await writeVector(base, unit, vector);
    check();
    if (!(await store.publish(unit.id, lease.guard))) throw new Stop("changed");
    target.generated++;
    await lease.save();
    return true;
  }
  const scheduled = files.map(({ post, file, plan }) =>
    scan?.image(
      post.id,
      file.id,
      existing.has(plan.inputHash) && captions.has(key(post.id, file.id)),
    ),
  );
  if (scan) {
    for (const c of initial.conversations)
      scan.conversation(c, existing.has(conversation(c).inputHash));
    scan.commit();
    await lease.save();
  }
  for (const [position, { post, file, plan }] of files.entries()) {
    complete();
    if (!includes(post.id) || !(await start(scheduled[position]))) continue;
    const id = key(post.id, file.id);
    if (existing.has(plan.inputHash) && captions.has(id)) continue;
    if (file.status !== "saved") {
      missing(file.status);
      continue;
    }
    const photo = await read(disk, file);
    if (!photo) {
      missing(file.size > maxImageBytes ? "limit" : "file");
      continue;
    }
    if (!captions.has(id)) {
      const caption = await generate("caption", () => model.caption(photo));
      if (caption) {
        check();
        if (!(await store.saveCaption(post, file.id, captionProfile, caption, lease.guard)))
          throw new Stop("changed");
        captions.set(id, caption);
        target.generated++;
        await lease.save();
      }
    }
    if (!existing.has(plan.inputHash)) await embed(plan, () => model.image(photo));
  }
  complete();
  const final = units();
  const wanted = new Set(files.map((f) => f.plan.inputHash));
  scan?.resetConversations();
  const plans = final.conversations.map((c) => {
    const plan = conversation(c);
    return { c, plan, unit: scan?.conversation(c, existing.has(plan.inputHash)) };
  });
  scan?.commit();
  for (const { c, plan, unit } of plans) {
    wanted.add(plan.inputHash);
    if (existing.has(plan.inputHash)) continue;
    const replaced =
      [...c.primary, ...c.replies].some(includes) &&
      (await start(unit)) &&
      (await embed(plan, async () => {
        const [vector] = await model.conversations([c.text]);
        if (!vector) throw new GenerationError("invalid");
        return vector;
      }));
    complete();
    if (!replaced) {
      const previous = prior.get(hash(plan.refs.map((r) => [r.role, r.source.id])));
      if (previous) wanted.add(previous);
    }
  }
  for (const skipped of final.skipped) if (includes(skipped.id)) missing("limit");
  check();
  const current = (await store.sources(target)).filter(within);
  if (hash(current.map((p) => p.fingerprint)) !== hash(posts.map((p) => p.fingerprint)))
    throw new Stop("changed");
  const keep = new Set(Array.from(wanted, (h) => existing.get(h)));
  const obsolete = inventory.filter(
    (u) =>
      !keep.has(u.id) && (!u.ready || u.profile === (u.kind === "image" ? image : talk).profile),
  );
  await store.retire(
    obsolete.map((u) => u.id),
    lease.guard,
  );
}
