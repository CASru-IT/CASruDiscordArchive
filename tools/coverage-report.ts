import type { Pack, Point } from "./coverage-pack.ts";

export type Changed = Map<string, Set<number>>;
export const gherkinSuites = [
  "check",
  "ui-1/3",
  "ui-2/3",
  "ui-3/3",
  "integration-1/2",
  "integration-2/2",
];
const heading = "## Gherkinだけで通らなかった分岐";

const measured = /^(?:apps\/(?:api|bot)|packages\/[^/]+)\/src\/.+\.ts$/;
export const inScope = (path: string) => measured.test(path) && !/\.(?:test|d)\.ts$/.test(path);

export function changedLines(diff: string): Changed {
  const changed: Changed = new Map();
  let lines: Set<number> | undefined;
  for (const row of diff.split("\n")) {
    if (row.startsWith("+++ ")) {
      const path = row.match(/^\+\+\+ b\/(.+)$/)?.[1];
      lines = path && inScope(path) ? new Set() : undefined;
      if (path && lines) changed.set(path, lines);
    }
    const hunk = row.match(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/);
    if (hunk && lines)
      for (let i = 0; i < Number(hunk[2] ?? 1); i++) lines.add(Number(hunk[1]) + i);
  }
  return changed;
}

// Compilers place their markers differently. Ask each form about the nearest marker before.
function reached(forms: Point[][], line: number, column: number) {
  return forms.some((points) => {
    let nearest: Point | undefined;
    for (const point of points)
      if (point[0] === line && point[1] <= column && (!nearest || point[1] >= nearest[1]))
        nearest = point;
    return nearest?.[2] ?? false;
  });
}

function collect(packs: Pack[]) {
  const files = new Map<string, Point[][]>();
  for (const pack of packs)
    for (const [path, forms] of Object.entries(pack.files))
      files.set(path, [...(files.get(path) ?? []), ...Object.values(forms)]);
  return files;
}

// Show one place per run of lines, starting at its first line of code.
function places(path: string, missed: Map<number, number>, text: string[]) {
  const rows: string[] = [];
  let first = 0;
  let last = 0;
  let code = "";
  const flush = () => {
    if (code)
      rows.push(
        `- \`${path}:${first === last ? first : `${first}-${last}`}\` ${"``"} ${code} ${"``"}`,
      );
    code = "";
  };
  for (const [line, column] of [...missed].sort((a, b) => a[0] - b[0])) {
    if (line !== last + 1) flush();
    const part = (text[line - 1] ?? "").slice(column).trim();
    const meaningful = !part.startsWith("//") && /[^\s(){}[\];,]/.test(part);
    if (!code && !meaningful) continue;
    if (!code) {
      first = line;
      code = part;
    }
    last = line;
  }
  flush();
  return rows;
}

export function summarize(
  packs: Pack[],
  expected: string[],
  changed: Changed,
  read: (path: string) => string,
) {
  if (!changed.size) return `${heading}\n\nAPI・Bot・共通パッケージのコードに変更はありません。\n`;
  const absent = expected.filter((suite) => !packs.find((p) => p.suite === suite)?.records);
  if (absent.length)
    return `${heading}\n\n**計測できず**: ${absent.join("、")} の記録がないか、途中までです。未通過の分岐は判定していません。\n`;
  const files = collect(packs);
  const rows: string[] = [];
  const unseen: string[] = [];
  for (const [path, lines] of changed) {
    const forms = files.get(path);
    if (!forms) {
      unseen.push(path);
      continue;
    }
    const text = read(path).split("\n");
    const missed = new Map<number, number>();
    for (const [line, column] of forms.flat())
      if (lines.has(line) && !reached(forms, line, column))
        missed.set(line, Math.min(column, missed.get(line) ?? column));
    rows.push(...places(path, missed, text));
  }
  let total = 0;
  let passed = 0;
  for (const forms of files.values())
    for (const [line, column] of forms[0] ?? []) {
      total++;
      if (reached(forms, line, column)) passed++;
    }
  const killed = packs.reduce((sum, p) => sum + p.killed, 0);
  return [
    heading,
    rows.length
      ? `PRで変えた行に、どのシナリオも通らない部分が${rows.length}か所あります。シナリオを足すか、内部の守りとして残す理由を示してください。\n\n${rows.join("\n")}`
      : unseen.length
        ? "記録のあるファイルでは、変えた行に未通過の部分はありません。"
        : "変えた行に未通過の分岐はありません。",
    unseen.length
      ? `次のファイルはどのシナリオも読み込んでいません。型だけのファイルでなければ、シナリオの不足を確かめてください。\n\n${unseen.map((path) => `- \`${path}\``).join("\n")}`
      : "",
    killed
      ? `シナリオがBotやAPIの処理を${killed}回強制終了しました。その記録は残らないため、上の一覧には実際には通過した分岐も含まれることがあります。`
      : "",
    `読み込まれたコード全体の通過: ${total ? Math.floor((passed / total) * 100) : 0}%（目標値ではなく、合否にも使いません）`,
  ]
    .filter(Boolean)
    .join("\n\n")
    .concat("\n");
}
