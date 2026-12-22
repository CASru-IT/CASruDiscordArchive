import { spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import type { Zipper, ZipSession } from "../../application/export.js";

const frames = { name: 1, data: 2, end: 3, finish: 4 } as const;
// Within the limit of the child, and small enough to keep little data in flight.
const frameSize = 256 * 1024;

function validName(name: string) {
  return (
    !/[\\\0]/.test(name) &&
    Buffer.byteLength(name) <= 0xffff &&
    name.split("/").every((part) => part !== "" && part !== "." && part !== "..")
  );
}

// One Rust process per export. See packages/zipper for the frames it reads.
export function createZipper({
  binary,
  args = [],
}: {
  binary?: string;
  args?: string[];
} = {}): Zipper & { open: (signal: AbortSignal) => ZipSession & { pid: number | undefined } } {
  return {
    open(signal) {
      const child = spawn(
        binary ?? createRequire(import.meta.url).resolve("@casru/zipper/binary"),
        args,
        // The child needs no configuration, and must not inherit any secret.
        { env: {}, stdio: ["pipe", "pipe", "ignore"] },
      );
      const { stdin, stdout } = child;
      let failure: unknown;
      let ended = false;
      const closed = new Promise<void>((resolve) => {
        const settle = (ok: boolean) => {
          ended = true;
          if (!ok) failure ??= new Error("ZIPの作成処理が異常終了しました");
          signal.removeEventListener("abort", cancel);
          resolve();
        };
        child.once("error", () => settle(false));
        child.once("close", (code) => settle(code === 0));
      });
      // A dead child is reported through its exit, which also covers the last buffered write.
      stdin.on("error", () => {});

      async function abort(reason?: unknown) {
        if (!ended) {
          failure ??= reason ?? new Error("ZIPの作成を中断しました");
          child.kill("SIGKILL");
          // Unread output would otherwise keep the pipe, and the close event, open.
          stdout.destroy();
        }
        await closed;
      }
      function cancel() {
        void abort(signal.reason);
      }
      if (signal.aborted) cancel();
      else signal.addEventListener("abort", cancel, { once: true });

      function check() {
        if (failure) throw failure;
        if (ended) throw new Error("ZIPの作成処理は終了しています");
      }
      async function send(kind: keyof typeof frames, payload: Uint8Array = Buffer.alloc(0)) {
        check();
        const header = Buffer.alloc(5);
        header.writeUInt8(frames[kind]);
        header.writeUInt32LE(payload.byteLength, 1);
        stdin.cork();
        stdin.write(header);
        const ready = stdin.write(payload);
        stdin.uncork();
        if (!ready && stdin.writableNeedDrain) {
          const waiting = new AbortController();
          await Promise.race([
            once(stdin, "drain", { signal: waiting.signal }).catch(() => {}),
            closed,
          ]);
          waiting.abort();
          check();
        }
      }
      async function* read() {
        try {
          for await (const chunk of stdout) yield chunk as Uint8Array;
        } catch (error) {
          failure ??= error;
        } finally {
          // The receiver stopped early unless the child already closed its output.
          if (!stdout.readableEnded) await abort();
        }
        await closed;
        if (failure) throw failure;
      }
      return {
        pid: child.pid,
        output: read(),
        async addEntry(name, content) {
          if (!validName(name)) throw new Error("ZIP内のパスが不正です");
          await send("name", Buffer.from(name));
          const chunks =
            typeof content === "string" || content instanceof Uint8Array
              ? [Buffer.from(content)]
              : content;
          for await (const chunk of chunks)
            for (let at = 0; at < chunk.byteLength; at += frameSize)
              await send("data", chunk.subarray(at, at + frameSize));
          await send("end");
        },
        async finish() {
          await send("finish");
          stdin.end();
          await closed;
          if (failure) throw failure;
        },
        abort,
      };
    },
  };
}
