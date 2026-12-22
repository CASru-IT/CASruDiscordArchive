import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, inflateRawSync } from "node:zlib";
import { expect, it } from "vitest";

type ZipSession = {
  pid?: number;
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

it("受信側の速度に合わせてバックプレッシャーを効かせ、全バイトを欠損なく送る", async () => {
  const createZipper = await loadZipper();
  const controller = new AbortController();
  const session = createZipper().open(controller.signal);
  const payload = Buffer.alloc(1024 * 256, 0x61);
  let producedChunks = 0;
  const writeDone = (async () => {
    await session.addEntry(
      "files/1/large",
      (async function* () {
        for (let i = 0; i < 8; i++) {
          producedChunks++;
          yield payload;
        }
      })(),
    );
    await session.finish();
  })();

  const iterator = session.output[Symbol.asyncIterator]();
  const first = await iterator.next();
  expect(first.done).toBe(false);
  const received: Buffer[] = [Buffer.from(first.value)];
  while (true) {
    const next = await iterator.next();
    if (next.done) break;
    received.push(Buffer.from(next.value));
  }
  await writeDone;
  expect(producedChunks).toBe(8);
  const parsed = parseZip64(Buffer.concat(received));
  expect(parsed.entries.get("files/1/large")?.data.length).toBe(payload.length * 8);
});

it("切断または中断時に送出を止め、Rust子プロセスと一時資源を確実に解放する", async () => {
  const createZipper = await loadZipper();
  const tempDir = await mkdtemp(join(tmpdir(), "casru-zip-abort-"));
  try {
    const controller = new AbortController();
    const session = createZipper({ tempDir }).open(controller.signal);
    let streamClosed = false;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const writing = session
      .addEntry(
        "files/1/blocked",
        (async function* () {
          try {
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

    controller.abort(new Error("client disconnected"));
    release();
    await session.abort(new Error("client disconnected"));
    await expect(consuming).rejects.toThrow();
    await writing;

    if (session.pid !== undefined) {
      expect(() => process.kill(session.pid as number, 0)).toThrow();
    }
    expect(streamClosed).toBe(true);
    expect(await readdir(tempDir)).toEqual([]);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

it("子プロセスの異常終了を失敗として検知し、本文を漏らさず資源を解放する", async () => {
  const createZipper = await loadZipper();
  const controller = new AbortController();
  const session = createZipper({
    binary: process.execPath,
    args: ["-e", "process.exit(2)"],
  }).open(controller.signal);
  const consuming = (async () => {
    for await (const _ of session.output) {
      // drain
    }
  })();
  await session.addEntry("messages.json", "非公開の投稿本文").catch(() => {});
  await session.finish().catch(() => {});
  const err = await consuming.catch((e: unknown) => e);
  expect(err).toBeInstanceOf(Error);
  expect(String(err)).not.toContain("非公開の投稿本文");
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
