import type { IncomingFile } from "@casru/archive";

export type DiscordFile = { id: string; name: string; size: number; url: string };

// Keep time-limited CDN URLs out of the database, API and diagnostic messages.
export function incomingFile({ id, name, size, url }: DiscordFile): IncomingFile {
  return {
    id,
    name,
    size,
    async open() {
      const address = new URL(url);
      if (
        address.origin !== "https://cdn.discordapp.com" ||
        address.username ||
        address.password ||
        !address.pathname.startsWith("/attachments/")
      )
        throw Error("添付の取得先が不正です");
      const response = await fetch(address, {
        redirect: "error",
        signal: AbortSignal.timeout(120000),
      });
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw Error("添付を取得できません");
      }
      const reader = response.body.getReader();
      return (async function* () {
        try {
          for (;;) {
            const chunk = await reader.read();
            if (chunk.done) return;
            yield chunk.value;
          }
        } finally {
          await reader.cancel();
        }
      })();
    },
  };
}
