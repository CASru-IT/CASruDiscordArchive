import type { Guild } from "@casru/api-client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { Channels } from "./Navigation";

const snapshot = vi.fn(() => ({ selection: [], pending: false }));
vi.mock("./export/ExportContext", () => ({
  useExport: () => ({ exportMode: true, exporter: { snapshot, toggle: vi.fn() } }),
}));
vi.mock("./backfill/Backfill", () => ({
  useBackfill: () => ({
    progress: { jobs: [] },
    vectors: { policies: [], updates: [] },
    summary: { tree: new Map() },
    visible: false,
    toggle: vi.fn(),
  }),
}));

const guild = {
  id: "g",
  name: "サーバー",
  nodes: [
    {
      id: "c",
      name: "カテゴリ",
      kind: "category",
      parentId: null,
      rule: "inherit",
      accessible: true,
    },
    {
      id: "n",
      name: "チャンネル",
      kind: "channel",
      parentId: "c",
      rule: "inherit",
      accessible: true,
    },
  ],
} as Guild;

it("書き出し中は展開中カテゴリのチェックを表示する", () => {
  const html = renderToStaticMarkup(
    <Channels guild={guild} selected={guild.nodes[0]!} select={vi.fn()} logout={vi.fn()} />,
  );
  expect(html).toMatch(/aria-hidden="false"[^>]*><input[^>]*aria-label="カテゴリを書き出す"/);
});

it("表示する全行で選択スナップショットを共有する", () => {
  snapshot.mockClear();
  renderToStaticMarkup(
    <Channels guild={guild} selected={guild.nodes[0]!} select={vi.fn()} logout={vi.fn()} />,
  );
  expect(snapshot).toHaveBeenCalledTimes(1);
});
