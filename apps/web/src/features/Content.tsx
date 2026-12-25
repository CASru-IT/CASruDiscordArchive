import { Fragment, type ReactNode, useState } from "react";

type Channels = ReadonlyMap<string, string>;
type Rule = [RegExp, (match: RegExpExecArray, channels: Channels) => ReactNode];

const link = (url: string, label: ReactNode) => (
  <a href={url} target="_blank" rel="noreferrer noopener">
    {label}
  </a>
);
const clock = new Intl.DateTimeFormat("ja-JP", { dateStyle: "medium", timeStyle: "short" });

function Spoiler({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <button type="button" className="spoiler" data-open={open} onClick={() => setOpen(true)}>
      {children}
    </button>
  );
}

// Everything becomes React text or a fixed element, so saved text is never read as HTML.
const rules: Rule[] = [
  [/^```(?:[\w+-]*\n)?([\s\S]*?)\n?```/, (m) => <code className="code-block">{m[1]}</code>],
  [/^(`+)([\s\S]+?)\1(?!`)/, (m) => <code>{m[2]}</code>],
  [/^\\([\\`*_~|<>#\-[\]()])/, (m) => m[1]],
  [/^\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/, (m, c) => link(m[2] ?? "", inline(m[1] ?? "", c))],
  [/^<(https?:\/\/[^\s>]+)>/, (m) => link(m[1] ?? "", m[1])],
  [/^https?:\/\/[^\s<]*[^\s<.,:;"')\]、。）」]/, (m) => link(m[0], m[0])],
  [
    /^<(a?):(\w+):(\d+)>/,
    (m) => (
      <img
        className="inline-emoji"
        src={`https://cdn.discordapp.com/emojis/${m[3]}.${m[1] ? "gif" : "png"}`}
        alt={`:${m[2]}:`}
        title={`:${m[2]}:`}
      />
    ),
  ],
  [/^<#(\d+)>/, (m, c) => <span className="mention">#{c.get(m[1] ?? "") ?? "不明"}</span>],
  [
    /^<@&(\d+)>/,
    (m) => (
      <span className="mention" title={m[1]}>
        @ロール
      </span>
    ),
  ],
  [
    /^<@!?(\d+)>/,
    (m) => (
      <span className="mention" title={m[1]}>
        @ユーザー
      </span>
    ),
  ],
  [/^@(everyone|here)/, (m) => <span className="mention">{m[0]}</span>],
  [
    /^<t:(-?\d{1,12})(?::[tTdDfFR])?>/,
    (m) => <span className="mention">{clock.format(Number(m[1]) * 1000)}</span>,
  ],
  [/^\|\|([\s\S]+?)\|\|/, (m, c) => <Spoiler>{inline(m[1] ?? "", c)}</Spoiler>],
  [/^\*\*([\s\S]+?)\*\*(?!\*)/, (m, c) => <strong>{inline(m[1] ?? "", c)}</strong>],
  [/^__([\s\S]+?)__(?!_)/, (m, c) => <u>{inline(m[1] ?? "", c)}</u>],
  [/^~~([\s\S]+?)~~/, (m, c) => <s>{inline(m[1] ?? "", c)}</s>],
  [/^\*(?!\s)([^*\n]+?)\*/, (m, c) => <em>{inline(m[1] ?? "", c)}</em>],
  [/^_(?!\s)([^_\n]+?)_(?![\p{L}\p{N}])/u, (m, c) => <em>{inline(m[1] ?? "", c)}</em>],
];

function inline(text: string, channels: Channels): ReactNode[] {
  const out: ReactNode[] = [];
  let plain = "";
  let at = 0;
  const flush = () => {
    if (plain) out.push(plain);
    plain = "";
  };
  while (at < text.length) {
    const rest = text.slice(at);
    // An underscore inside a word is part of the word.
    const inWord = rest[0] === "_" && /[\p{L}\p{N}]/u.test(text[at - 1] ?? "");
    let found: ReactNode;
    let length = 0;
    for (const [pattern, render] of inWord ? [] : rules) {
      const match = pattern.exec(rest);
      if (!match) continue;
      found = render(match, channels);
      length = match[0].length;
      break;
    }
    if (length) {
      flush();
      // The text never changes after it is split, so the offset identifies the part.
      out.push(<Fragment key={at}>{found}</Fragment>);
      at += length;
    } else {
      // A whole word at once keeps underscores and addresses inside it intact.
      const word = /^(?:(?!https?:\/\/)[\p{L}\p{N}])+/u.exec(rest)?.[0] ?? rest[0] ?? "";
      plain += word;
      at += word.length;
    }
  }
  flush();
  return out;
}

const lines: [RegExp, string][] = [
  [/^(#{1,3}) /, "heading"],
  [/^-# /, "subtext"],
  [/^> /, "quote"],
  [/^\s*[-*] /, "item"],
];

export function Content({ text, channels }: { text: string; channels: Channels }) {
  const out: ReactNode[] = [];
  // Code fences are kept whole. Only the text between them is read line by line.
  for (const [part, segment] of text.split(/(```[\s\S]*?```)/).entries()) {
    if (part % 2) {
      out.push(<Fragment key={part}>{inline(segment, channels)}</Fragment>);
      continue;
    }
    let pending: string[] = [];
    const flush = (key: string) => {
      if (pending.length)
        out.push(<Fragment key={key}>{inline(pending.join("\n"), channels)}</Fragment>);
      pending = [];
    };
    const rows = segment.split("\n");
    for (const [index, row] of rows.entries()) {
      const block = lines.find(([pattern]) => pattern.test(row));
      if (!block) {
        pending.push(row);
        continue;
      }
      const [pattern, kind] = block;
      const level = pattern.exec(row)?.[1]?.length;
      flush(`${part}-${index}-before`);
      out.push(
        <span key={`${part}-${index}`} className={`md-${kind}`} data-level={level}>
          {inline(row.replace(pattern, ""), channels)}
        </span>,
      );
    }
    flush(`${part}-end`);
  }
  return <>{out}</>;
}
