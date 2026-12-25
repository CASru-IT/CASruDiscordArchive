import { expect } from "@playwright/test";
import { evaluate } from "../../tools/policy.ts";
import { register } from "../../tools/registration.ts";
import { Then, When } from "../fixtures.ts";

const title = "feat(archive): 投稿を保存する";
const change = {
  title,
  body: "Closes #3\n## 変更内容\n- 後から読めるように新着を保存する\n## 検証\n- 新着を閲覧できた\n## 関連資料\nREADME.md",
  branch: "feat/3-save",
  files: ["README.md"],
  subjects: [title],
};
const issue = {
  number: 3,
  title,
  body: "## 目的\n記録する\n## 受け入れ条件\n- [ ] 投稿を保存できる",
};
When("正しいPRに背景が空欄の子Issueを紐付ける", async ({ policy }) => {
  Object.assign(policy, evaluate(change, issue));
});
Then("Issueの警告だけを表示して検査を通す", async ({ policy }) => {
  expect(policy.errors).toEqual([]);
  expect(policy.warnings).toEqual([expect.stringContaining("背景")]);
});
When("途中のコミットの件名が「作業中」になっている", async ({ policy }) => {
  Object.assign(policy, evaluate({ ...change, subjects: ["作業中", title] }, issue));
});
Then("コミットの書式エラーで検査を止める", async ({ policy }) => {
  expect(policy.errors).toEqual([expect.stringContaining("コミット")]);
});

When("テストと実装が「{word}」のPRを検査する", async ({ policy }, order: string) => {
  const red = {
    sha: "a".repeat(40),
    subject: "test(archive): 投稿の保存を検証する",
    files: ["features/archive/save.feature"],
    removed: [],
  };
  const green = {
    sha: "b".repeat(40),
    subject: title,
    files: ["packages/archive/src/store.ts"],
    removed: [],
  };
  const existing = {
    sha: "c".repeat(40),
    subject: "test(existing): 保存済み投稿の閲覧を確認する",
    files: ["features/archive/view.contract.ts"],
    removed: [] as string[],
  };
  const sync = {
    ...green,
    sha: "e".repeat(40),
    subject: "chore(sync): 最新のmainを取り込む",
    conflict: true,
  };
  const pairs: Record<string, (typeof existing)[]> = {
    実装競合解消: [red, green, sync],
    競合試験削除: [red, green, { ...sync, files: red.files, removed: red.files }],
    競合時混在: [red, green, { ...sync, files: [...red.files, ...green.files] }],
    既存試験を利用: [green],
    既存検証だけ: [existing],
    実装後に既存検証: [red, green, existing],
    既存検証で実装: [existing, green],
    違反後に既存検証: [green, red, existing],
    未完了に既存検証: [red, green, { ...red, sha: "d".repeat(40) }, existing],
    起動処理混在: [{ ...existing, files: [...existing.files, "tools/environment.ts"] }],
    試験削除: [{ ...existing, removed: existing.files }],
  };
  const commits =
    pairs[order] ??
    (order === "実装先行"
      ? [green, red]
      : order === "同じコミット"
        ? [{ ...green, files: [...red.files, ...green.files] }]
        : [red, green]);
  if (order === "Web設定と混在") red.files.push("infra/web.conf");
  const verification =
    order === "検証の空欄"
      ? ""
      : order === "コメントのみ"
        ? "- <!-- 結果 -->"
        : "- 新着を閲覧できた";
  const input = {
    ...change,
    commits,
    body: change.body.replace("- 新着を閲覧できた", verification),
    subjects: commits.map((c) => c.subject),
    files: [...change.files, ...green.files, ...red.files],
  };
  Object.assign(policy, evaluate(input, issue));
});
Then("開発順序の検査を「{word}」", async ({ policy }, result: string) => {
  expect(policy.errors.length > 0).toEqual(result === "止める");
  if (result === "追加レビューへ回す") {
    expect(policy.warnings).toContain(
      `${"b".repeat(40)} テストと実装が混在。追加の独立レビューが必要です`,
    );
  }
});

When("既存検証の登録で「{word}」を提出する", async ({ policy }, kind: string) => {
  const target = { pr: 3, branch: change.branch, sha: "a".repeat(40) };
  const candidate = { sha: target.sha, parent: "b".repeat(40) };
  const review = {
    ...target,
    reviewer: "独立確認者",
    reason: "保存済み投稿の閲覧",
    decision: "approve" as const,
    requirement: "existing" as const,
    requested: false,
    milestone: false,
    unresolved: 0,
    existing:
      kind === "記録なし"
        ? []
        : [
            {
              ...candidate,
              sha: kind === "別の版" ? "c".repeat(40) : candidate.sha,
              tests: kind === "対象なし" ? " " : "閲覧例の全行",
              candidatePassed: kind !== "候補版で失敗",
              finalPassed: kind !== "最終版で失敗",
            },
          ],
  };
  let published = false;
  try {
    register(review, {
      inspect: () => ({
        ...target,
        requested: false,
        pending: false,
        checked: true,
        targets: [],
        existing: [candidate],
      }),
      save: () => "record",
      publish: () => {
        published = true;
      },
      merge: () => {},
    });
  } catch (error) {
    expect(String(error)).toContain("承認条件");
  }
  if (!published) policy.errors.push("未承認");
});
Then("承認登録を「{word}」", async ({ policy }, result: string) => {
  expect(policy.errors.length > 0).toBe(result === "止める");
});
