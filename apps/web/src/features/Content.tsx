import { Fragment, type ReactNode, useState } from "react";
import { api } from "../client";

type Context = {
  channels: ReadonlyMap<string, string>;
  // The text of each spoiler, standing in the body as a mark until it is drawn.
  spoilers: string[];
  // Changes whenever the post is read again.
  stamp: unknown;
  searchTerm: string | undefined;
};
type Rule = [RegExp, (match: RegExpExecArray, context: Context) => ReactNode];

function highlight(text: string, context: Context) {
  const term = context.searchTerm;
  if (!term) return text;
  const at = text.indexOf(term);
  if (at < 0) return text;
  context.searchTerm = "";
  return (
    <>
      {text.slice(0, at)}
      <mark>{term}</mark>
      {text.slice(at + term.length)}
    </>
  );
}
const link = (url: string, label: ReactNode, context: Context) =>
  context.searchTerm !== undefined ? (
    <span className="result-link">{label}</span>
  ) : (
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

// The saved copy, or the name while there is none. A later reading of the post tries again.
function Emoji({ id, name, stamp }: { id: string; name: string; stamp: unknown }) {
  const [failed, setFailed] = useState<{ stamp: unknown }>();
  if (failed && failed.stamp === stamp) return `:${name}:`;
  return (
    <img
      className="inline-emoji"
      src={api.emoji(id)}
      alt={`:${name}:`}
      title={`:${name}:`}
      onError={() => setFailed({ stamp })}
    />
  );
}

// Everything becomes React text or a fixed element, so saved text is never read as HTML.
const rules: Rule[] = [
  [
    /^\uE000(\d+)\uE001/,
    (m, c) =>
      c.searchTerm !== undefined ? (
        <span className="spoiler" data-open="false" role="img" aria-label="ネタバレ">
          ••••••
        </span>
      ) : (
        <Spoiler>{blocks(c.spoilers[Number(m[1])] ?? "", c)}</Spoiler>
      ),
  ],
  [
    /^```(?:[\w+-]*\n)?([\s\S]*?)\n?```/,
    (m, c) => <code className="code-block">{highlight(m[1] ?? "", c)}</code>,
  ],
  [/^(`+)([\s\S]+?)\1(?!`)/, (m, c) => <code>{highlight(m[2] ?? "", c)}</code>],
  [/^\\([\\`*_~|<>#\-[\]()])/, (m) => m[1]],
  [
    // A label that is itself an address stays as written, so it cannot pose as the destination.
    /^\[((?:(?!https?:\/\/)[^\]\n])+)\]\((https?:\/\/[^\s)]+)\)/,
    (m, c) => link(m[2] ?? "", inline(m[1] ?? "", c), c),
  ],
  [/^<(https?:\/\/[^\s>]+)>/, (m, c) => link(m[1] ?? "", highlight(m[1] ?? "", c), c)],
  [
    // Parentheses that pair up belong to the address.
    /^https?:\/\/(?:\([^\s<()]*\)|(?!\]\()[^\s<()\uE000])*(?:\([^\s<()]*\)|[^\s<.,:;"'()\]、。）」\uE000])/,
    (m, c) => link(m[0], highlight(m[0], c), c),
  ],
  [
    /^<(a?):(\w+):(\d+)>/,
    (m, c) => <Emoji stamp={c.stamp} key={m[3]} id={m[3] ?? ""} name={m[2] ?? ""} />,
  ],
  [/^<#(\d+)>/, (m, c) => <span className="mention">#{c.channels.get(m[1] ?? "") ?? "不明"}</span>],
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

function inline(text: string, context: Context): ReactNode[] {
  const out: ReactNode[] = [];
  let plain = "";
  let at = 0;
  const flush = () => {
    if (plain)
      out.push(
        context.searchTerm ? (
          <Fragment key={`plain-${at}`}>{highlight(plain, context)}</Fragment>
        ) : (
          plain
        ),
      );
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
      flush();
      found = render(match, context);
      length = match[0].length;
      break;
    }
    if (length) {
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
function blocks(text: string, context: Context): ReactNode[] {
  const out: ReactNode[] = [];
  let pending = "";
  let at = 0;
  const flush = (beforeBlock: boolean) => {
    const plain = beforeBlock ? pending.replace(/\n$/, "") : pending;
    if (plain) out.push(<Fragment key={`text-${at}`}>{inline(plain, context)}</Fragment>);
    pending = "";
  };
  const block = (kind: string, content: ReactNode, level?: number) => {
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
        flush(true);
        block("quote", blocks(rest.slice(all[0].length), context));
        return out;
      }
      const quoted = /^(?:> [^\n]*(?:\n|$))+/.exec(rest)?.[0];
      if (quoted) {
        flush(true);
        block("quote", blocks(quoted.replace(/\n$/, "").replace(/^> /gm, ""), context));
        at += quoted.length;
        continue;
      }
      const row = /^[^\n]*/.exec(rest)?.[0] ?? "";
      const found = lines.find(([pattern]) => pattern.test(row));
      if (found) {
        flush(true);
        const [pattern, kind] = found;
        block(kind, inline(row.replace(pattern, ""), context), pattern.exec(row)?.[1]?.length);
        at += row.length + 1;
        continue;
      }
    }
    const fence = /^```[\s\S]*?```/.exec(rest)?.[0];
    if (fence) {
      flush(false);
      out.push(<Fragment key={at}>{inline(fence, context)}</Fragment>);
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

// The end of the code that opens at "from", or "from" itself when nothing closes it.
function codeEnd(text: string, from: number, ticks: number) {
  for (const run of text.slice(from + ticks).matchAll(/`+/g))
    if (run[0].length === ticks) return from + ticks + run.index + ticks;
  return from;
}

// A spoiler may run over lines and sit inside any format, so it is set aside before the body is
// read and drawn where its mark ends up. The body is read once from the front: code is passed over
// whole, so a separator written in it neither opens nor closes a spoiler.
function setAside(text: string) {
  const source = text.replace(/[\uE000\uE001]/g, "");
  const spoilers: string[] = [];
  let body = "";
  let copied = 0;
  let open = -1;
  let at = 0;
  while (at < source.length) {
    const ticks = /^`+/.exec(source.slice(at))?.[0].length;
    if (ticks) {
      const end = codeEnd(source, at, ticks);
      at = end === at ? at + ticks : end;
    } else if (source[at] === "\\") at += 2;
    else if (!source.startsWith("||", at)) at++;
    else if (open < 0 || at === open + 2) {
      open = at;
      at += 2;
    } else {
      body += `${source.slice(copied, open)}\uE000${spoilers.push(source.slice(open + 2, at)) - 1}\uE001`;
      at += 2;
      copied = at;
      open = -1;
    }
  }
  return { body: body + source.slice(copied), spoilers };
}

export function Content({
  text,
  channels,
  stamp,
  searchTerm,
}: {
  text: string;
  channels: ReadonlyMap<string, string>;
  stamp?: unknown;
  searchTerm?: string;
}) {
  const { body, spoilers } = setAside(text);
  return blocks(body, { channels, spoilers, stamp, searchTerm });
}

// The preview of a link written as a spoiler would give it away. Its address may be written
// differently there, so any link in a spoiler covers what the post carries.
export function Extra({ text, extra }: { text: string; extra: Record<string, unknown> }) {
  const embeds = (extra.embeds ?? []) as unknown[];
  const covered = !!embeds.length && setAside(text).spoilers.some((s) => /https?:\/\//i.test(s));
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
