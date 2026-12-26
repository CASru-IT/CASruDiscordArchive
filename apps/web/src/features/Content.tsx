import { Fragment, type ReactNode, useState } from "react";
import { api } from "../client";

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

// The saved copy, or the name when there is none.
function Emoji({ id, name }: { id: string; name: string }) {
  const [broken, setBroken] = useState(false);
  if (broken) return `:${name}:`;
  return (
    <img
      className="inline-emoji"
      src={api.emoji(id)}
      alt={`:${name}:`}
      title={`:${name}:`}
      onError={() => setBroken(true)}
    />
  );
}

// Everything becomes React text or a fixed element, so saved text is never read as HTML.
const rules: Rule[] = [
  [/^```(?:[\w+-]*\n)?([\s\S]*?)\n?```/, (m) => <code className="code-block">{m[1]}</code>],
  [/^(`+)([\s\S]+?)\1(?!`)/, (m) => <code>{m[2]}</code>],
  [/^\\([\\`*_~|<>#\-[\]()])/, (m) => m[1]],
  [
    // A label that is itself an address stays as written, so it cannot pose as the destination.
    /^\[((?:(?!https?:\/\/)[^\]\n])+)\]\((https?:\/\/[^\s)]+)\)/,
    (m, c) => link(m[2] ?? "", inline(m[1] ?? "", c)),
  ],
  [/^<(https?:\/\/[^\s>]+)>/, (m) => link(m[1] ?? "", m[1])],
  [
    // Parentheses that pair up belong to the address.
    /^https?:\/\/(?:\([^\s<()]*\)|(?!\]\()[^\s<()])*(?:\([^\s<()]*\)|[^\s<.,:;"'()\]、。）」])/,
    (m) => link(m[0], m[0]),
  ],
  [/^<(a?):(\w+):(\d+)>/, (m) => <Emoji key={m[3]} id={m[3] ?? ""} name={m[2] ?? ""} />],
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
  [/^\s*[-*] /, "item"],
];

// Code is kept whole. Only the text outside it is read line by line.
function blocks(text: string, channels: Channels): ReactNode[] {
  const out: ReactNode[] = [];
  let pending = "";
  let at = 0;
  const flush = (beforeBlock: boolean) => {
    const plain = beforeBlock ? pending.replace(/\n$/, "") : pending;
    if (plain) out.push(<Fragment key={`text-${at}`}>{inline(plain, channels)}</Fragment>);
    pending = "";
  };
  const block = (kind: string, content: ReactNode, level?: number) => {
    flush(true);
    out.push(
      <span key={at} className={`md-${kind}`} data-level={level}>
        {content}
      </span>,
    );
  };
  while (at < text.length) {
    const rest = text.slice(at);
    if (at === 0 || text[at - 1] === "\n") {
      const all = /^>>> /.exec(rest);
      if (all) {
        block("quote", blocks(rest.slice(all[0].length), channels));
        return out;
      }
      const quoted = /^(?:> [^\n]*(?:\n|$))+/.exec(rest)?.[0];
      if (quoted) {
        block("quote", blocks(quoted.replace(/\n$/, "").replace(/^> /gm, ""), channels));
        at += quoted.length;
        continue;
      }
      const row = /^[^\n]*/.exec(rest)?.[0] ?? "";
      const found = lines.find(([pattern]) => pattern.test(row));
      if (found) {
        const [pattern, kind] = found;
        block(kind, inline(row.replace(pattern, ""), channels), pattern.exec(row)?.[1]?.length);
        at += row.length + 1;
        continue;
      }
    }
    const fence = /^```[\s\S]*?```/.exec(rest)?.[0];
    if (fence) {
      flush(false);
      out.push(<Fragment key={at}>{inline(fence, channels)}</Fragment>);
      at += fence.length;
      continue;
    }
    const plain = /^[\s\S]+?(?:\n|(?=```)|$)/.exec(rest)?.[0] ?? rest;
    pending += plain;
    at += plain.length;
  }
  flush(false);
  return out;
}

// A spoiler may run over lines and code, so it is found before anything else is read.
function spoilers(text: string) {
  const parts: { text: string; hidden: boolean; at: number }[] = [];
  let from = 0;
  for (const m of text.matchAll(/```[\s\S]*?```|`[^`\n]*`|\\[\s\S]|\|\|([\s\S]+?)\|\|/g)) {
    if (m[1] === undefined) continue;
    parts.push({ text: text.slice(from, m.index), hidden: false, at: from });
    parts.push({ text: m[1], hidden: true, at: m.index });
    from = m.index + m[0].length;
  }
  parts.push({ text: text.slice(from), hidden: false, at: from });
  return parts.filter((part) => part.text);
}

export function Content({ text, channels }: { text: string; channels: Channels }) {
  return spoilers(text).map((part) =>
    part.hidden ? (
      <Spoiler key={part.at}>{blocks(part.text, channels)}</Spoiler>
    ) : (
      <Fragment key={part.at}>{blocks(part.text, channels)}</Fragment>
    ),
  );
}

// The preview of a link written as a spoiler would give it away.
export function Extra({ text, extra }: { text: string; extra: Record<string, unknown> }) {
  const hidden = spoilers(text).filter((part) => part.hidden);
  const embeds = (extra.embeds ?? []) as { url?: unknown }[];
  const covered = embeds.some(({ url }) => {
    const address = typeof url === "string" ? url.replace(/\/$/, "") : "";
    return !!address && hidden.some((part) => part.text.includes(address));
  });
  const shown = <pre className="extra enter">{JSON.stringify(extra, null, 2)}</pre>;
  return covered ? (
    <details>
      <summary>ネタバレの追加内容</summary>
      {shown}
    </details>
  ) : (
    shown
  );
}
