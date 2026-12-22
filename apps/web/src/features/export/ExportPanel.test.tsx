import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { ExportView } from "./contract";
import { ExportPanel } from "./ExportPanel";

const base: ExportView = {
  source: "places",
  selection: [],
  places: [],
  problem: "対象の範囲を選び直してください",
  caution: null,
  pending: false,
  result: null,
};
const render = (view: ExportView) =>
  renderToStaticMarkup(<ExportPanel view={view} start={vi.fn()} />);

it("対象がないとき案内し開始を無効にする", () => {
  const html = render(base);
  expect(html).toContain("対象の範囲を選び直してください");
  expect(html).toContain("disabled=");
});
it("選択場所と処理中を表示する", () => {
  const html = render({
    ...base,
    problem: null,
    pending: true,
    places: [{ guildId: "1", channelId: "2", label: "サーバー / 議事録" }],
  });
  expect(html).toContain("サーバー / 議事録");
  expect(html).toContain("書き出し中");
});
it.each(["ZIP内のmanifest.jsonで確認してください", "書き出しが中断されました"])(
  "結果を表示する: %s",
  (message) => {
    expect(render({ ...base, result: { kind: "unverified", message } })).toContain(message);
  },
);

it("書き出しを離れるとパネルを維持し操作と読み上げから外す", () => {
  const html = renderToStaticMarkup(<ExportPanel view={base} start={vi.fn()} active={false} />);
  expect(html).toMatch(/inert="" aria-hidden="true"/);
});
