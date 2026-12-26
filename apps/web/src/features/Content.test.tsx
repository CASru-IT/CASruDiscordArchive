import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Content, Extra } from "./Content";

const html = (text: string) =>
  renderToStaticMarkup(<Content text={text} channels={new Map([["5", "雑談"]])} />);

it("Discordの書式を要素にし、コードの中は書式にしない", () => {
  expect(html("**太** *斜* ~~消~~ __線__")).toBe(
    "<strong>太</strong> <em>斜</em> <s>消</s> <u>線</u>",
  );
  expect(html("`**そのまま**`")).toBe("<code>**そのまま**</code>");
  expect(html("<#5> snake_case_name")).toContain("#雑談");
  expect(html("<#5> snake_case_name")).toContain("snake_case_name");
});

it("http以外の宛先とタグは、文字のまま表示する", () => {
  expect(html("[x](javascript:alert(1))")).not.toContain("<a");
  expect(html("<img src=x>")).toBe("&lt;img src=x&gt;");
  expect(html("https://example.com/a。")).toContain('href="https://example.com/a"');
});

it("改行やコードをまたぐネタバレも隠す", () => {
  const spoiler = '<button type="button" class="spoiler" data-open="false">';
  for (const text of [
    "||秘密\n- 犯人はA\n終わり||",
    "||\n> 犯人はB\n||",
    "||```\n犯人はC\n```||",
  ]) {
    const shown = html(text);
    expect(shown.startsWith(spoiler)).toBe(true);
    expect(shown.endsWith("</button>")).toBe(true);
    expect(shown).not.toContain("||");
  }
  expect(html("`||そのまま||`")).toBe("<code>||そのまま||</code>");
});

it("括弧を含むURL、複数行の引用、引用内のコードをDiscordと同じに読む", () => {
  expect(html("(https://example.com/A_(b))")).toContain('href="https://example.com/A_(b)"');
  expect(html(">>> 一\n二")).toBe('<span class="md-quote">一\n二</span>');
  expect(html("> ```\n> コード\n> ```")).toBe(
    '<span class="md-quote"><code class="code-block">コード</code></span>',
  );
  const masked = html("[https://good.example](https://evil.example)");
  expect(masked).toContain('href="https://good.example"');
  expect(masked).toContain("](");
  expect(masked).not.toContain(
    '<a href="https://evil.example" target="_blank" rel="noreferrer noopener"><a',
  );
});

it("本文の独自絵文字は、保存した画像を表示する", () => {
  expect(html("<:ok:123>")).toContain('src="/api/emojis/123"');
});

it("ネタバレにしたリンクの埋め込みは、開くまで隠す", () => {
  const extra = { embeds: [{ url: "https://example.com/a", title: "犯人" }] };
  const shown = (text: string) => renderToStaticMarkup(<Extra text={text} extra={extra} />);
  expect(shown("||https://example.com/a||")).toMatch(/^<details/);
  expect(shown("https://example.com/a")).toMatch(/^<pre/);
});
