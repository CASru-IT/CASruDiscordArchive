import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { TargetCheck } from "../TargetCheck";

it("指定された選択状態と操作名を表示する", () => {
  const html = renderToStaticMarkup(
    <TargetCheck
      label="議事録を書き出す"
      checked={true}
      disabled={false}
      visible={true}
      toggle={vi.fn()}
    />,
  );
  expect(html).toContain('aria-label="議事録を書き出す"');
  expect(html).toContain('checked=""');
  expect(html).not.toContain('disabled=""');
});

it("継承された選択は変更できず理由を表示する", () => {
  const html = renderToStaticMarkup(
    <TargetCheck
      label="議事録を取得"
      checked={true}
      disabled={true}
      visible={true}
      inherited={true}
      toggle={vi.fn()}
    />,
  );
  expect(html).toContain('disabled=""');
  expect(html).toContain("上位の選択に含まれています");
});

it("非表示時は操作と読み上げから除く", () => {
  const html = renderToStaticMarkup(
    <TargetCheck
      label="議事録を取得"
      checked={false}
      disabled={false}
      visible={false}
      toggle={vi.fn()}
    />,
  );
  expect(html).toContain('aria-hidden="true"');
  expect(html).toContain('inert=""');
});
