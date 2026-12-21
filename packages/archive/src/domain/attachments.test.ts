import { expect, it } from "vitest";
import { disposition, normalizePolicy, unrestricted } from "./attachments.js";

it("初期状態は全保存。同じ上限なら保存し、超えた分だけ除く", () => {
  const file = { id: "11", size: 1024, name: "写真.PNG" };
  expect(disposition(file, unrestricted)).toBe("pending");
  expect(disposition(file, { ...unrestricted, maxBytes: 1024 })).toBe("pending");
  expect(disposition(file, { ...unrestricted, maxBytes: 1023 })).toBe("oversize");
});
it("除外拡張子は大小文字を区別せず、末尾の完全な拡張子で判定する", () => {
  const policy = normalizePolicy({ maxBytes: null, excludedExtensions: ["ExE", "exe", "tar.gz"] });
  expect(policy.excludedExtensions).toEqual(["exe", "tar.gz"]);
  const check = (name: string) => disposition({ id: "1", name, size: 0 }, policy);
  expect(check("a.ExE")).toEqual("excluded");
  expect(check("a.TAR.gz")).toEqual("excluded");
  expect(check("a.exe.txt")).toEqual("pending");
  expect(check("exe")).toEqual("pending");
});
