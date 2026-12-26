import { expect } from "@playwright/test";
import { eligible, type Gate, type Review, record } from "../../tools/registration.ts";
import { Then } from "../fixtures.ts";

const sha = (letter: string) => letter.repeat(40);
const target = { pr: 50, sha: sha("a"), branch: "ci/209-reordered-review" };

// History, oldest first: test b, implementation c, test d added late, implementation e.
function build(name: string) {
  const row = (at: string, method: string, extra: object = {}) => ({
    sha: sha(at),
    parent: sha(String(Number.parseInt(at, 16) - 10)),
    head: target.sha,
    files: [`${at}.ts`],
    method,
    risk: "登録条件の抜け",
    reason: "登録処理の条件",
    procedure: "試験を実行",
    expected: "成功",
    actual: "成功した",
    passedAt: sha(at),
    candidatePassed: true,
    finalPassed: true,
    ...extra,
  });
  const failed = (at: string, green: string) => ({
    passedAt: sha(green),
    failedAt: sha(at),
    failure: "拒否されなかった",
  });
  const rows = new Map<string, Record<string, unknown>>([
    ["b", row("b", "new", failed("b", "c"))],
    ["c", row("c", "direct")],
    ["d", row("d", "reordered", { passedAt: sha("e"), sequence: "cの実装の後に足した試験" })],
    ["e", row("e", "direct")],
  ]);
  const targets: Gate["targets"] = [
    { sha: sha("b"), parent: sha("1"), files: ["b.ts"], green: sha("c") },
    { sha: sha("c"), parent: sha("2"), files: ["c.ts"], implementation: true },
    { sha: sha("d"), parent: sha("3"), files: ["d.ts"], green: sha("e") },
    { sha: sha("e"), parent: sha("4"), files: ["e.ts"], implementation: true },
  ];
  for (const [index, at] of ["b", "c", "d", "e"].entries())
    Object.assign(rows.get(at) as object, { parent: targets[index]?.parent });
  const finding = (at: string, extra: object = {}) => ({
    sha: sha(at),
    specification: "仕様から期待を導いた",
    expectations: "期待値の変更なし",
    reproduction: "修正前で失敗を再現",
    boundaries: "境界を確認",
    mutation: "不具合を戻すと失敗",
    regression: "既存の試験を維持",
    ...extra,
  });
  let findings = [finding("d", { before: sha("2") })];
  let extraReviewer = "追加担当";
  let withExtra = true;
  const reorder = (at: string) => {
    const item = rows.get(at) as Record<string, unknown>;
    item.method = "reordered";
    item.sequence = "順番の経緯";
    delete item.failedAt;
    delete item.failure;
    findings.push(finding(at, { before: sha("2") }));
  };
  const addMixed = () => {
    targets.push({
      sha: sha("f"),
      parent: sha("5"),
      files: ["f.ts"],
      implementation: true,
      mixed: true,
    });
    rows.set("f", row("f", "direct", { parent: sha("5") }));
  };
  const change = (values: object) => Object.assign(rows.get("d") as object, values);

  const cases: Record<string, () => void> = {
    追加レビューあり: () => {},
    同じ版に先行試験の記録も併存する: () => {
      targets[2]?.files.push("d2.ts");
      rows.set("d2", {
        ...row("d", "new", failed("d", "e")),
        parent: sha("3"),
        files: ["d2.ts"],
        sequence: "cの実装の後に足した試験",
      });
    },
    混在の版もあり両方を確認した: () => {
      addMixed();
      findings.push(finding("f"));
    },
    追加レビューがない: () => {
      withExtra = false;
    },
    順番違いの版の確認がない: () => {
      findings = [];
    },
    再現の記載が空: () => {
      findings = [finding("d", { before: sha("2"), reproduction: " " })];
    },
    追加確認者が実装担当と同じ: () => {
      extraReviewer = "実装担当";
    },
    再現に使った版がない: () => {
      findings = [finding("d")];
    },
    再現に使った版が先行する実装の前でない: () => {
      findings = [finding("d", { before: sha("4") })];
    },
    再現に使った版が実装版の親でない: () => {
      findings = [finding("d", { before: sha("1") })];
    },
    失敗した版だけを書いた: () => {
      change({ failedAt: sha("d") });
    },
    失敗の内容だけを書いた: () => {
      change({ failure: "拒否されなかった" });
    },
    前に実装がない試験の版に指定した: () => reorder("b"),
    試験ではない版に指定した: () => reorder("e"),
    経緯の記載が空: () => {
      change({ sequence: " " });
    },
    経緯の記載がない: () => {
      delete rows.get("d")?.sequence;
    },
    失敗の記録も書いた: () => {
      change({ failedAt: sha("d"), failure: "拒否されなかった" });
    },
    混在の版の確認が欠けた: addMixed,
    正しい順番の版に失敗の記録がない: () => {
      delete rows.get("b")?.failedAt;
    },
  };
  // The late test d cannot fail before the implementation; injected defects show what it detects.
  const injected = (extra: object = {}) =>
    finding("d", {
      reproduction: "実装前の版でも成功し再現できない",
      mutation: "絞り込みを外すと試験が失敗",
      ...extra,
    });
  const detect = () => {
    change({ method: "mutation" });
    findings = [injected()];
  };
  const detected = (edit: () => void) => () => {
    detect();
    edit();
  };
  const addReordered = () => {
    targets.push({
      sha: sha("6"),
      parent: sha("5"),
      files: ["6.ts"],
      green: sha("7"),
    });
    targets.push({ sha: sha("7"), parent: sha("8"), files: ["7.ts"], implementation: true });
    const late = { passedAt: sha("7"), sequence: "eの実装の後に足した試験" };
    rows.set("6", row("6", "reordered", { ...late, parent: sha("5") }));
    rows.set("7", row("7", "direct", { parent: sha("8") }));
    findings.push(finding("6", { before: sha("4") }));
  };
  const addSameVersion = (method: string, extra: object) => {
    targets[2]?.files.push("d2.ts");
    rows.set("d2", {
      ...row("d", method, { passedAt: sha("e"), ...extra }),
      parent: sha("3"),
      files: ["d2.ts"],
      sequence: "cの実装の後に足した試験",
    });
  };
  Object.assign(cases, {
    不具合を入れた確認あり: detect,
    再現した版と検出で確かめた版がある: detected(addReordered),
    同じ版に先行試験の記録も併存する検出確認: detected(() =>
      addSameVersion("new", failed("d", "e")),
    ),
    検出確認に追加レビューがない: detected(() => {
      withExtra = false;
    }),
    検出確認の版の確認がない: detected(() => {
      findings = [];
    }),
    入れた不具合の記載が空: detected(() => {
      findings = [injected({ mutation: " " })];
    }),
    再現できない理由の記載が空: detected(() => {
      findings = [injected({ reproduction: " " })];
    }),
    検出確認に再現に使った版を書いた: detected(() => {
      findings = [injected({ before: sha("2") })];
    }),
    検出確認に失敗の記録も書いた: detected(() => {
      change({ failedAt: sha("d"), failure: "拒否されなかった" });
    }),
    検出確認の経緯の記載がない: detected(() => {
      delete rows.get("d")?.sequence;
    }),
    検出確認の追加確認者が実装担当と同じ: detected(() => {
      extraReviewer = "実装担当";
    }),
    前に実装がない試験の版を検出確認にした: () => {
      reorder("b");
      (rows.get("b") as Record<string, unknown>).method = "mutation";
      findings = [...findings.filter((f) => f.sha !== sha("b")), { ...injected(), sha: sha("b") }];
    },
    試験ではない版を検出確認にした: () => {
      reorder("e");
      (rows.get("e") as Record<string, unknown>).method = "mutation";
      findings = [...findings.filter((f) => f.sha !== sha("e")), { ...injected(), sha: sha("e") }];
    },
    // The finding omits "before", so only listing both methods for one version can reject this.
    同じ版に再現と検出確認を併記した: () => {
      addSameVersion("mutation", {});
      findings = [injected()];
    },
    検出確認の成功版が対応する実装より前: detected(() => {
      change({ passedAt: sha("c") });
    }),
    検出確認に失敗した版だけを書いた: detected(() => {
      change({ failedAt: sha("d") });
    }),
    検出確認に失敗の内容だけを書いた: detected(() => {
      change({ failure: "拒否されなかった" });
    }),
  });
  const apply = cases[name];
  if (!apply) throw Error(`未定義の内容: ${name}`);
  apply();

  const review = {
    ...target,
    reviewer: "独立レビュアー",
    implementer: "実装担当",
    reason: "仕様と検証を照合",
    decision: "approve",
    requirement: "existing",
    milestone: false,
    requested: false,
    unresolved: 0,
    verification: [...rows.values()],
    additional: withExtra
      ? {
          pr: target.pr,
          sha: target.sha,
          reviewer: extraReviewer,
          decision: "approve",
          unresolved: 0,
          findings,
        }
      : undefined,
  } as unknown as Review;
  const gate: Gate = { ...target, targets, requested: false, pending: false, checked: true };
  return { review, gate };
}

// biome-ignore lint/correctness/noEmptyPattern: Playwright requires a fixtures pattern first
Then("順番違いの登録内容が「{}」なら承認結果を登録できる", async ({}, name: string) => {
  const { review, gate } = build(name);
  expect(eligible(review, gate)).toBe(true);
});
// biome-ignore lint/correctness/noEmptyPattern: Playwright requires a fixtures pattern first
Then("「{}」の承認記録に再現に使った版が残る", async ({}, name: string) => {
  expect(record(build(name).review)).toContain(`再現に使った版　${sha("2")}`);
});
// biome-ignore lint/correctness/noEmptyPattern: Playwright requires a fixtures pattern first
Then("「{}」の承認記録に検出確認の版と入れた不具合が残る", async ({}, name: string) => {
  const body = record(build(name).review);
  expect(body).toContain(`検証 mutation · \`${sha("3")}\` → \`${sha("d")}\``);
  expect(body).toContain("不具合を戻したときの検出　絞り込みを外すと試験が失敗");
});
// biome-ignore lint/correctness/noEmptyPattern: Playwright requires a fixtures pattern first
Then("順番違いの登録内容が「{}」なら承認結果を登録できない", async ({}, name: string) => {
  const { review, gate } = build(name);
  expect(eligible(review, gate)).toBe(false);
});
