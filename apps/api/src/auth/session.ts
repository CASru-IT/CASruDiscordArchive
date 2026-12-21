import { createHash, randomBytes } from "node:crypto";

export const lifetime = 8 * 60 * 60;
export function newToken() {
  return randomBytes(32).toString("base64url");
}
export function digest(token: string) {
  return createHash("sha256").update(token).digest("hex");
}
export function active(expires: Date | undefined, now = Date.now()) {
  return expires !== undefined && expires.getTime() > now;
}
export function cookieName(host: string) {
  return `casru_session_${host.split(":")[1] ?? "80"}`;
}
export function localHost(host: string) {
  return /^(127\.0\.0\.1|localhost)(:\d{1,5})?$/.test(host);
}
export function trustedRequest(host: string, origin: string | undefined, header: unknown) {
  return localHost(host) && header === "1" && (origin === undefined || origin === `http://${host}`);
}
