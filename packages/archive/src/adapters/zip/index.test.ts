import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, inflateRawSync } from "node:zlib";
import { expect, it } from "vitest";

type ZipSession = {
  pid: number;
  output: AsyncIterable<Uint8Array>;
  addEntry: (
    name: string,
    content: AsyncIterable<Uint8Array> | Uint8Array | string,
  ) => Promise<void>;
  finish: () => Promise<void>;
  abort: (reason?: unknown) => Promise<void>;
};

type CreateZipper = (options?: { binary?: string; args?: string[]; tempDir?: string }) => {
  open: (signal: AbortSignal) => ZipSession;
};

async function loadZipper(): Promise<CreateZipper> {
  const path = "./index.js";
  const mod = (await import(path)) as { createZipper?: CreateZipper };
  expect(mod.createZipper, "Rust ZIP64 子プロセスアダプターが公開されていること").toEqual(
    expect.any(Function),
  );
  if (!mod.createZipper) throw new Error("createZipper is missing");
  return mod.createZipper;
}

// Deterministic incompressible bytes so DEFLATE cannot collapse the stream inside OS pipe buffers.
function incompressibleChunk(index: number, size: number): Buffer {
  const out = Buffer.allocUnsafe(size);
  let seed = createHash("sha256").update(`chunk-${index}`).digest();
  for (let offset = 0; offset < size; offset += seed.length) {
    seed = createHash("sha256").update(seed).digest();
    seed.copy(out, offset, 0, Math.min(seed.length, size - offset));
  }
  return out;
}

// Minimal ZIP/ZIP64 central-directory reader using Node.js built-ins only.
function parseZip64(buf: Buffer) {
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  expect(eocdOffset, "ZIP EOCD シグネチャが存在すること").toBeGreaterThanOrEqual(0);
  const locatorOffset = eocdOffset - 20;
  const hasZip64Locator = locatorOffset >= 0 && buf.readUInt32LE(locatorOffset) === 0x07064b50;
  let cdOffset: number;
  let entryCount: number;
  let hasZip64Eocd = false;
  if (hasZip64Locator) {
    const zip64EocdOffset = Number(buf.readBigUInt64LE(locatorOffset + 8));
    hasZip64Eocd = buf.readUInt32LE(zip64EocdOffset) === 0x06064b50;
    entryCount = Number(buf.readBigUInt64LE(zip64EocdOffset + 32));
    cdOffset = Number(buf.readBigUInt64LE(zip64EocdOffset + 48));
  } else {
    entryCount = buf.readUInt16LE(eocdOffset + 10);
    cdOffset = buf.readUInt32LE(eocdOffset + 16);
  }
  const entries = new Map<string, { data: Buffer; utf8: boolean }>();
  let pos = cdOffset;
  for (let n = 0; n < entryCount; n++) {
    expect(buf.readUInt32LE(pos)).toBe(0x02014b50);
    const flags = buf.readUInt16LE(pos + 8);
    const method = buf.readUInt16LE(pos + 10);
    const expectedCrc = buf.readUInt32LE(pos + 16);
    let compSize = buf.readUInt32LE(pos + 20);
    let uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    let localOffset = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString("utf8");
    const extra = buf.subarray(pos + 46 + nameLen, pos + 46 + nameLen + extraLen);
    let ex = 0;
    while (ex + 4 <= extra.length) {
      const headerId = extra.readUInt16LE(ex);
      const dataSize = extra.readUInt16LE(ex + 2);
      if (headerId === 0x0001) {
        let off = ex + 4;
        if (uncompSize === 0xffffffff) {
          uncompSize = Number(extra.readBigUInt64LE(off));
          off += 8;
        }
        if (compSize === 0xffffffff) {
          compSize = Number(extra.readBigUInt64LE(off));
          off += 8;
        }
        if (localOffset === 0xffffffff) {
          localOffset = Number(extra.readBigUInt64LE(off));
        }
      }
      ex += 4 + dataSize;
    }
    expect(buf.readUInt32LE(localOffset)).toBe(0x04034b50);
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const raw = buf.subarray(dataStart, dataStart + compSize);
    const data = method === 0 ? raw : method === 8 ? inflateRawSync(raw) : Buffer.alloc(0);
    expect([0, 8]).toContain(method);
    expect(data.length).toBe(uncompSize);
    expect(crc32(data) >>> 0).toBe(expectedCrc);
    entries.set(name, { data, utf8: (flags & 0x0800) !== 0 });
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return { hasZip64Eocd, entries };
}

it("出力ごとにRustのZIP64子プロセスを起動し、UTF-8と複数エントリをZIP64で正しく送出する", async () => {
  const createZipper = await loadZipper();
  const controller = new AbortController();
  const session = createZipper().open(controller.signal);
  expect(session.pid).toEqual(expect.any(Number));
  expect(session.pid).toBeGreaterThan(0);

  const chunks: Buffer[] = [];
  const reading = (async () => {
    for await (const chunk of session.output) chunks.push(Buffer.from(chunk));
  })();
  await session.addEntry("messages.json", JSON.stringify([{ id: "1", content: "日本語の本文" }]));
  await session.addEntry(
    "files/1/2",
    (async function* () {
      yield Buffer.from("chunk-1-");
      yield Buffer.from("chunk-2");
    })(),
  );
  await session.addEntry("manifest.json", JSON.stringify({ version: 1, complete: true }));
  await session.finish();
  await reading;

  const parsed = parseZip64(Buffer.concat(chunks));
  expect(parsed.hasZip64Eocd).toBe(true);
  expect([...parsed.entries.keys()].sort()).toEqual([
    "files/1/2",
    "manifest.json",
    "messages.json",
  ]);
  expect(parsed.entries.get("messages.json")?.utf8).toBe(true);
  expect(JSON.parse(parsed.entries.get("messages.json")?.data.toString("utf8") ?? "[]")).toEqual([
    { id: "1", content: "日本語の本文" },
  ]);
  expect(parsed.entries.get("files/1/2")?.data.toString("utf8")).toBe("chunk-1-chunk-2");
});

it("全入力の完了前に本体の出力を始め、消費側停止中はバックプレッシャーが働き、再開後に全バイトが届く", async () => {
  const createZipper = await loadZipper();
  const controller = new AbortController();
  const session = createZipper().open(controller.signal);
  expect(session.pid).toBeGreaterThan(0);

  const totalChunks = 64;
  const chunkSize = 64 * 1024; // 4 MiB total of incompressible data (> OS pipe buffers)
  const expectedHash = createHash("sha256");
  const sampleChunks = Array.from({ length: totalChunks }, (_, i) => {
    const buf = incompressibleChunk(i, chunkSize);
    expectedHash.update(buf);
    return buf;
  });
  const expectedDigest = expectedHash.digest("hex");

  let producedChunks = 0;
  let writeFinished = false;
  let releaseInput!: () => void;
  const inputGate = new Promise<void>((resolve) => {
    releaseInput = resolve;
  });

  const writeDone = (async () => {
    await session.addEntry(
      "files/1/incompressible",
      (async function* () {
        for (const chunk of sampleChunks) {
          if (producedChunks === totalChunks / 2) await inputGate;
          producedChunks++;
          yield chunk;
        }
      })(),
    );
    await session.finish();
    writeFinished = true;
  })();

  // The second half of the input stays gated until entry data (far more than a ZIP header) arrives,
  // so an implementation that collects the whole input first can never get past this loop.
  const received: Buffer[] = [];
  let receivedBytes = 0;
  const reader = session.output[Symbol.asyncIterator]();
  while (receivedBytes <= chunkSize) {
    const next = await reader.next();
    if (next.done) throw new Error("output ended before the input was completed");
    received.push(Buffer.from(next.value));
    receivedBytes += next.value.byteLength;
  }
  expect(producedChunks).toBeLessThanOrEqual(totalChunks / 2);

  // Stop reading, release the input, then let a later export of the same data run to completion.
  // That completion is the signal at which the stopped export must still be held back.
  releaseInput();
  const later = createZipper().open(controller.signal);
  const laterWritten = (async () => {
    await later.addEntry(
      "files/1/incompressible",
      (async function* () {
        yield* sampleChunks;
      })(),
    );
    await later.finish();
  })();
  for await (const _ of later.output) {
    // drain
  }
  await laterWritten;
  expect(writeFinished).toBe(false);
  expect(producedChunks).toBeLessThan(totalChunks);

  // Resume consuming until EOF.
  for (let next = await reader.next(); !next.done; next = await reader.next()) {
    received.push(Buffer.from(next.value));
  }
  await writeDone;

  expect(producedChunks).toBe(totalChunks);
  expect(writeFinished).toBe(true);
  const parsed = parseZip64(Buffer.concat(received));
  const extracted = parsed.entries.get("files/1/incompressible")?.data;
  expect(extracted?.length).toBe(totalChunks * chunkSize);
  expect(
    createHash("sha256")
      .update(extracted ?? Buffer.alloc(0))
      .digest("hex"),
  ).toBe(expectedDigest);
});

it("AbortSignal単独の中断でRust子プロセス終了・入力ストリーム解放・一時資源解放を完了する", async () => {
  const createZipper = await loadZipper();
  const tempDir = await mkdtemp(join(tmpdir(), "casru-zip-abort-"));
  try {
    const controller = new AbortController();
    const session = createZipper({ tempDir }).open(controller.signal);
    expect(session.pid).toEqual(expect.any(Number));
    expect(session.pid).toBeGreaterThan(0);

    let streamClosed = false;
    let firstYielded!: () => void;
    const yielded = new Promise<void>((resolve) => {
      firstYielded = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const writing = session
      .addEntry(
        "files/1/blocked",
        (async function* () {
          try {
            firstYielded();
            yield Buffer.from("part-1");
            await gate;
            yield Buffer.from("part-2");
          } finally {
            streamClosed = true;
          }
        })(),
      )
      .catch(() => {});
    const consuming = (async () => {
      for await (const _ of session.output) {
        // consume until aborted
      }
    })();

    await yielded;
    // Abort ONLY via AbortSignal (do NOT call session.abort() manually).
    controller.abort(new Error("client disconnected"));
    release();
    await expect(consuming).rejects.toThrow();
    await writing;

    expect(() => process.kill(session.pid, 0)).toThrow();
    expect(streamClosed).toBe(true);
    expect(await readdir(tempDir)).toEqual([]);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

it("子プロセスの異常終了を失敗として検知し、入力ストリームとプロセスを解放して本文を漏らさない", async () => {
  const createZipper = await loadZipper();
  const controller = new AbortController();
  const session = createZipper({
    binary: process.execPath,
    args: ["-e", "process.exit(2)"],
  }).open(controller.signal);
  expect(session.pid).toBeGreaterThan(0);

  let streamClosed = false;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const consuming = (async () => {
    for await (const _ of session.output) {
      // drain
    }
  })();
  const writing = session
    .addEntry(
      "messages.json",
      (async function* () {
        try {
          yield Buffer.from("非公開の投稿本文");
          await gate;
          yield Buffer.from("後続チャンク");
        } finally {
          streamClosed = true;
        }
      })(),
    )
    .catch(() => {});

  const err = await consuming.catch((e: unknown) => e);
  release();
  await writing;

  expect(err).toBeInstanceOf(Error);
  expect(String(err)).not.toContain("非公開の投稿本文");
  expect(streamClosed).toBe(true);
  expect(() => process.kill(session.pid, 0)).toThrow();
});

it("パストラバーサルや不正なZIPエントリ名を拒否する", async () => {
  const createZipper = await loadZipper();
  const controller = new AbortController();
  const session = createZipper().open(controller.signal);
  try {
    for (const badName of ["", "../escape.txt", "/etc/passwd", "files\\1\\2", "bad\0name"]) {
      await expect(session.addEntry(badName, "x")).rejects.toThrow();
    }
  } finally {
    await session.abort();
  }
});
