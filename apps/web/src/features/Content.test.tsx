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

it("書式の中のネタバレは、書式ごと隠れた状態で読む", () => {
  const spoiler = '<button type="button" class="spoiler" data-open="false">秘密</button>';
  expect(html("**||秘密||**")).toBe(`<strong>${spoiler}</strong>`);
  expect(html("__||秘密||__")).toBe(`<u>${spoiler}</u>`);
  expect(html("~~||秘密||~~")).toBe(`<s>${spoiler}</s>`);
  expect(html("> ||秘密||")).toBe(`<span class="md-quote">${spoiler}</span>`);
  expect(html("- ||秘密||")).toBe(`<span class="md-item">${spoiler}</span>`);
  expect(html("# ||秘密||")).toBe(`<span class="md-heading" data-level="1">${spoiler}</span>`);
});

it("ネタバレの直後は行の途中として読み、コードの中の区切りでは閉じない", () => {
  expect(html("||a|| - b")).not.toContain("md-item");
  expect(html("||a||# b")).not.toContain("md-heading");
  for (const text of [
    "||```\nif (a || b) 犯人\n```||",
    "||前 `a||b` 犯人||",
    "``a || b`` ||犯人||",
  ]) {
    const outside = html(text).replace(/<button[\s\S]*<\/button>/, "");
    expect(outside).not.toContain("犯人");
  }
});

it("宛先の書き方と違うURLの埋め込みでも、ネタバレのリンクがあれば隠す", () => {
  const extra = { embeds: [{ url: "https://www.youtube.com/watch?v=abc", title: "犯人" }] };
  const shown = renderToStaticMarkup(<Extra text="||https://youtu.be/abc||" extra={extra} />);
  expect(shown).toMatch(/^<details/);
});

it("閉じない区切りのあとにコードが多くても、そのまま読める", () => {
  const codes = " `x`".repeat(40);
  const shown = html(`a || b${codes}`);
  expect(shown).toContain("a || b");
  expect(shown.match(/<code>x<\/code>/g)).toHaveLength(40);
});

it("検索結果は書式と一致箇所を保ち、ネタバレを読ませず投稿を開く操作と競合しない", () => {
  const props = {
    text: "**展示会** <#5> ||伏せた本文|| https://example.com",
    channels: new Map([["5", "雑談"]]),
    searchTerm: "展示",
  };
  const result = renderToStaticMarkup(<Content {...props} />);
  expect(result).not.toContain("伏せた本文");
  expect(result).not.toMatch(/<(button|a)\b/);
  expect(result).toContain("<strong><mark>展示</mark>会</strong>");
  expect(result).toContain("#雑談");
});

it("検索の先頭一致を後の見出しや引用より先に強調する", () => {
  for (const text of ["海\n# 海", "海\n> 海"]) {
    const html = renderToStaticMarkup(<Content text={text} channels={new Map()} searchTerm="海" />);
    expect(html.startsWith("<mark>海</mark>")).toBe(true);
  }
});
