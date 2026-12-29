import { resolve4 } from "node:dns/promises";
import { isIP } from "node:net";
import ipaddr from "ipaddr.js";
import { Agent } from "undici";

export function publicAddress(address: string) {
  return isIP(address) === 4 && ipaddr.parse(address).range() === "unicast";
}
// Check the address actually used to connect. A separate preflight DNS lookup would race DNS changes.
const external = new Agent({
  connect: {
    family: 4,
    autoSelectFamily: false,
    lookup(host, _, done) {
      void resolve4(host).then(
        (addresses) => {
          const address = addresses[0];
          if (!address || !addresses.every(publicAddress))
            return done(Error("接続先が許可されていません"), "", 4);
          done(null, address, 4);
        },
        () => done(Error("名前解決できません"), "", 4),
      );
    },
  },
});

export function endpoint(raw: string, local: string[]) {
  if (!raw || /[?#\\\s]/.test(raw)) throw Error();
  const u = new URL(raw);
  if (u.username || u.password || !["http:", "https:"].includes(u.protocol)) throw Error();
  const address = u.href.replace(/\/+$/, "");
  if (local.includes(address)) return address;
  if (
    u.protocol !== "https:" ||
    !u.hostname.includes(".") ||
    u.hostname.includes(":") ||
    isIP(u.hostname) ||
    u.hostname.endsWith(".local") ||
    u.hostname.endsWith(".localhost")
  )
    throw Error();
  return address;
}
export function transport(local: string[]): typeof fetch {
  return (input, init) => {
    const url = String(input);
    const base = endpoint(url.replace(/\/(embeddings|chat\/completions)$/, ""), local);
    const options = {
      ...init,
      ...(local.includes(base) ? {} : { dispatcher: external }),
      redirect: "error" as const,
    };
    return fetch(url, options as RequestInit);
  };
}
