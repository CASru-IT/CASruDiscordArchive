import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Content } from "./Content";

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
