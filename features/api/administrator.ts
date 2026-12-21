import { buildApp } from "../../apps/api/src/app.js";

export const adminRequest = {
  headers: { host: "127.0.0.1:8123", "x-casru": "1" },
  cookies: { casru_session_8123: "synthetic" },
};

export function asAdministrator(services: Record<string, unknown>): ReturnType<typeof buildApp> {
  return buildApp({
    db: {
      select: () => ({
        from: () => ({ where: async () => [{ expires: new Date(Date.now() + 60000) }] }),
      }),
    },
    ...services,
  } as unknown as Parameters<typeof buildApp>[0]);
}
