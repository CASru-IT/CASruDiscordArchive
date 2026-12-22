import { expect } from "@playwright/test";
import { disposition, normalizePolicy } from "../../packages/archive/src/domain/attachments.js";
import * as index from "../../packages/search/src/index.js";
import { Given, Then, When } from "../fixtures.ts";

const prepared = new WeakMap<object, index.Snapshot>();
const compared = new WeakMap<
  object,
  { unedited: index.SearchDocument; editedOnFirstSeen: index.SearchDocument }
>();
const createdAt = new Date("2026-01-01T00:00:00.000Z");

Given(
  "投稿「{word}」の初版は「{word}」と「{word}」である",
  ({ search }, id: string, body: string, file: string) => {
    search.id = id;
    search.versions.push({ body, file });
  },
);
Given("次の版は「{word}」と「{word}」である", ({ search }, body: string, file: string) => {
  search.versions.push({ body, file });
});
function post(search: { id: string; versions: { body: string; file: string }[] }) {
  return {
    id: search.id,
    guildId: "1",
    channelId: "2",
    author: "3",
    createdAt: new Date(0),
    deletedAt: null,
    current: search.versions.length,
    versions: search.versions.map(({ body, file }, i) => ({
      revision: i + 1,
      at: new Date(i),
      content: body,
      files: [{ id: String(i), name: file, size: 123 }],
    })),
  };
}
When("投稿の全版を検索記録にまとめる", ({ search }) => {
  search.document = index.project(post(search));
});
When("未編集の投稿と初回取得時点で既に編集済みの投稿をそれぞれ検索記録にまとめる", ({ search }) => {
  const editedAt = new Date("2026-01-02T00:00:00.000Z");
  compared.set(search, {
    unedited: index.project({
      id: "U1",
      guildId: "1",
      channelId: "2",
      author: "小林",
      createdAt,
      deletedAt: null,
      current: 1,
      versions: [{ revision: 1, at: createdAt, content: "初版のまま", files: [] }],
    }),
    editedOnFirstSeen: index.project({
      id: "E1",
      guildId: "1",
      channelId: "2",
      author: "三浦",
      createdAt,
      deletedAt: null,
      current: 1,
      versions: [{ revision: 1, at: editedAt, content: "既に編集済み", files: [] }],
    }),
  });
});
Then("未編集の版は最新版・未編集・未削除として投稿者・投稿日時・投稿IDを持つ", ({ search }) => {
  const pair = compared.get(search);
  expect(pair?.unedited).toMatchObject({
    versions: [
      {
        revision: 1,
        current: true,
        id: "U1",
        author: "小林",
        createdAt: createdAt.toISOString(),
        edited: false,
        deleted: false,
        content: "初版のまま",
      },
    ],
  });
});
Then(
  "初回から編集済みの版は最新版・編集済み・未削除として投稿者・投稿日時・投稿IDを持つ",
  ({ search }) => {
    const pair = compared.get(search);
    expect(pair?.editedOnFirstSeen).toMatchObject({
      versions: [
        {
          revision: 1,
          current: true,
          id: "E1",
          author: "三浦",
          createdAt: createdAt.toISOString(),
          edited: true,
          deleted: false,
          content: "既に編集済み",
        },
      ],
    });
  },
);
Given(
  "投稿「{word}」に初版、最新版、遅れて届いた中間の版があり、Discordで削除されている",
  ({ search }, id: string) => {
    prepared.set(search, {
      id,
      guildId: "1",
      channelId: "2",
      author: "佐々木",
      createdAt,
      deletedAt: new Date("2026-01-01T00:05:00.000Z"),
      current: 2,
      versions: [
        { revision: 1, at: createdAt, content: "初版", files: [] },
        {
          revision: 2,
          at: new Date("2026-01-01T00:02:00.000Z"),
          content: "最新版",
          files: [],
        },
        {
          revision: 3,
          at: new Date("2026-01-01T00:01:00.000Z"),
          content: "遅れて届いた中間の版",
          files: [],
        },
      ],
    });
  },
);
Given("投稿「{word}」に投稿日時と同じ時刻の初版と編集後の版がある", ({ search }, id: string) => {
  prepared.set(search, {
    id,
    guildId: "1",
    channelId: "2",
    author: "小林",
    createdAt,
    deletedAt: null,
    current: 2,
    versions: [
      { revision: 1, at: createdAt, content: "同時刻の初版", files: [] },
      { revision: 2, at: createdAt, content: "同時刻の編集後", files: [] },
    ],
  });
});
When("準備した投稿を検索記録にまとめる", ({ search }) => {
  const snapshot = prepared.get(search);
  expect(snapshot).toBeDefined();
  if (!snapshot) throw Error("投稿が準備されていません");
  search.document = index.project(snapshot);
});
Then("最新版だけが最新版と判定され、初版と遅れて届いた旧版は最新版にならない", ({ search }) => {
  expect(search.document).toMatchObject({
    versions: [
      { revision: 1, current: false, content: "初版" },
      { revision: 2, current: true, content: "最新版" },
      { revision: 3, current: false, content: "遅れて届いた中間の版" },
    ],
  });
});
Then("すべての版に投稿者・投稿日時・投稿IDと編集済み・削除済みの状態が残る", ({ search }) => {
  const shared = {
    id: "P2",
    author: "佐々木",
    createdAt: createdAt.toISOString(),
    edited: true,
    deleted: true,
  };
  expect(search.document).toMatchObject({
    erased: false,
    versions: [
      { revision: 1, ...shared },
      { revision: 2, ...shared },
      { revision: 3, ...shared },
    ],
  });
});
Then("編集後の版だけが最新版になり、両方の版が編集済み・未削除と判定される", ({ search }) => {
  const shared = {
    id: "P3",
    author: "小林",
    createdAt: createdAt.toISOString(),
    edited: true,
    deleted: false,
  };
  expect(search.document).toMatchObject({
    versions: [
      { revision: 1, current: false, ...shared },
      { revision: 2, current: true, ...shared },
    ],
  });
});
When("保存制限の判定対象になる複数の添付を含む投稿を検索記録にまとめる", ({ search }) => {
  const names = [
    "配布.TAR.gz  ",
    "偽装.exe.txt",
    "exe",
    ".env",
    "tar.gz",
    "記録.日本語",
    "a..tar.gz",
    "設計.c++",
  ];
  search.document = index.project({
    id: "F1",
    guildId: "1",
    channelId: "2",
    author: "小林",
    createdAt,
    deletedAt: null,
    current: 2,
    versions: [
      {
        revision: 1,
        at: createdAt,
        content: "旧版の添付一覧",
        files: names.map((name, i) => ({ id: String(i + 1), name, size: 10 })),
      },
      {
        revision: 2,
        at: new Date("2026-01-01T00:01:00.000Z"),
        content: "最新版の添付",
        files: [{ id: "99", name: "写真.PNG", size: 20 }],
      },
    ],
  });
});
Then(
  "各添付の拡張子は保存制限と同じ基準で判定され、複合拡張子も版ごとに照合できる",
  ({ search }) => {
    type ProjectedFile = { id: string; name: string; size: number; extensions?: string[] };
    type ProjectedDoc = { versions?: { revision: number; files: ProjectedFile[] }[] };
    const doc = search.document as ProjectedDoc;
    expect(doc.versions).toHaveLength(2);
    const candidates = ["gz", "tar.gz", "tar", "txt", "exe.txt", "exe", "env", "png", "c++"];
    for (const version of doc.versions ?? []) {
      for (const file of version.files) {
        expect(Array.isArray(file.extensions)).toBe(true);
        for (const ext of candidates) {
          const excluded =
            disposition(
              { id: file.id, name: file.name, size: 0 },
              normalizePolicy({ maxBytes: null, excludedExtensions: [ext] }),
            ) === "excluded";
          expect(file.extensions?.includes(ext), `${file.name} vs ${ext}`).toBe(excluded);
        }
      }
    }
    const [first, second] = doc.versions ?? [];
    expect(first?.files.map((f) => [f.name, f.extensions])).toEqual([
      ["配布.TAR.gz  ", ["gz", "tar.gz"]],
      ["偽装.exe.txt", ["txt", "exe.txt"]],
      ["exe", []],
      [".env", ["env"]],
      ["tar.gz", ["gz"]],
      ["記録.日本語", []],
      ["a..tar.gz", ["gz", "tar.gz"]],
      ["設計.c++", ["c++"]],
    ]);
    expect(second?.files.map((f) => [f.name, f.extensions])).toEqual([["写真.PNG", ["png"]]]);
  },
);
When("消去の反映後に編集後、初版、編集後の順に古い書込みが届く", async ({ search }) => {
  let latest = 0n;
  const { id } = search;
  const writes: bigint[] = [];
  for (const sequence of [3n, 2n, 1n, 2n]) {
    const snapshot =
      sequence === 3n
        ? { id, erased: true as const }
        : post({ id, versions: search.versions.slice(0, Number(sequence)) });
    const result = await index.sync(
      { id, sequence, lease: "test" },
      {
        read: async () => snapshot,
        complete: async () => {},
        retry: async () => {
          throw new Error("反映失敗");
        },
      },
      async (document, version) => {
        writes.push(version);
        if (version > latest) {
          latest = version;
          search.document = document;
        }
      },
    );
    expect(result).toBe("done");
  }
  expect(writes).toEqual([3n, 2n, 1n, 2n]);
});
Then("「{word}」の検索記録には識別子と消去状態だけが残る", ({ search }, id: string) => {
  expect(search.document).toEqual({ id, erased: true });
});
function version(content: string, name: string) {
  return expect.objectContaining({ content, files: [expect.objectContaining({ name })] });
}
Then(
  "「{word}」の検索記録で「{word}」と「{word}」は同じ版にある",
  ({ search }, id: string, body: string, file: string) => {
    expect(search.document).toMatchObject({
      id,
      versions: expect.arrayContaining([version(body, file)]),
    });
  },
);
Then(
  "「{word}」と「{word}」を同じ版に持つ検索記録はない",
  ({ search }, body: string, file: string) => {
    expect(search.document).not.toMatchObject({
      versions: expect.arrayContaining([version(body, file)]),
    });
  },
);
