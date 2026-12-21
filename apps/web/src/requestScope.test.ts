import { expect, it } from "vitest";
import { createRequestScope } from "./requestScope";

it("終了前に送った要求だけをまとめて無効にする", () => {
  const session = createRequestScope();
  const first = session.track();
  const second = session.track();
  expect(first()).toBe(true);
  session.invalidate();
  const third = session.track();
  expect([first(), second(), third()]).toEqual([false, false, true]);
});
