# PRの検査

[Validation](../../.github/workflows/pr.yml) はmain向けのPRを開いたとき、コミットを追加したとき、本文やタイトルを更新したとき、再開・レビュー可能にしたときに実行する。mainへの反映後は全体を検査する。権限はコードとIssueの読み取りだけに限定する。

## ローカルで再現する

[開発環境](../../README.md) を用意し、Dockerを起動する。ブラウザーの初回は `pnpm exec playwright install chromium` を実行する。GitHub CLIで対象リポジトリを読み取れることを確認し、履歴とPRの最新コミットを取得したクリーンな作業ツリーで `pnpm ci:verify <PR番号>` を実行する。対象PRのベースとHEADがローカルに必要。GitHubではマージ予定のツリー、ローカルでは現在の作業ツリーがテスト対象になる。

- PR本文は `Closes #番号` を独立した行に1件書き、「変更内容」「検証」「関連資料」の各見出しに本文を置く。全コミットとPRタイトル、ブランチ名の規則は [AGENTS.md](../../AGENTS.md) を参照。
- 対象Issueの不在、PR番号や親Issueの指定、ブランチ番号との不一致、記述欄の空白、日本語の要約や実装と同じPRでの関連資料の更新漏れは失敗になる。「関連資料」に更新したファイルのリポジトリ相対パスを記載する。該当する資料がないときは「更新不要。内部変数の改名のみで仕様への影響なし」のように理由も明記する。Issue自体のタイトルや「背景」「目的」「受け入れ条件」の不足は警告にとどめる。説明と差分が一致するかは独立レビューで確認する。
- `pnpm arch` と開発ツールのテストは常に実行する。機能の公開入口は `src/index.ts` に限定し、PostgreSQL用の組み立て入口はアプリの起動処理と同じ機能内のアダプターに限定する。ドメインから外部への依存とアプリ間の参照は禁止する。
- アプリやパッケージのソースだけを変更した場合はTurborepoでその依存先のビルドと影響を受ける利用側を含める。WebだけならUI試験を行い、API・Bot・共有機能の変更には受け入れ試験と保存先の分離試験を加える。共通設定や依存定義の変更、判別できない範囲は全体を検査する。
- 集約ジョブ `pr-ci` は検証が成功した場合だけ通る。失敗、スキップ、中断を成功にしない。実装とGitHubの保護設定は別の作業で、保護設定を有効化する前に人間が初回の実行を確認する。

## テストと実装の順序

振る舞いの変更では次の順で作業し、PRの「検証」に各組を記載する。SHAは実際のコミットの先頭12〜40桁。再現コマンドが共通なら1回だけ書ける。

```md
- Red `aaaaaaaaaaaa`　通常削除後の手動取得で1件を期待したが0件
- Green `bbbbbbbbbbbb`　同じ例で1件を取得し、本人依頼の削除では0件
- 再現　`pnpm test:bdd` と `pnpm --filter @casru/api test`
```

1. 例とテストを先に `test` または `spec` でコミットする。その版で要件と対応する失敗を観測する。依存の不足、認証失敗、テストの未検出は対象外。
2. 実装を加え、同じコマンドと期待値で成功を確認して別コミットにする。必要な整理はその後に `refactor` で分け、もう一度実行する。追加の不具合も新しい失敗例から始める。
3. [CIの判定](../../tools/cycle.ts) はPRの各コミットと直前の親を古い順に比較する。マージコミット、混在、実装先行、実装を伴うPRでのテストファイルの削除、対応するSHA・結果・手順の不足は検査を通らない。アプリのHTMLや設定、API契約、DB移行、プロキシ設定、ワークフローなども実装に含める。準備だけのコマンドは再現手順として認めない。試験には `pnpm test`、`pnpm test:tools`、`pnpm test:bdd`、`pnpm test:acceptance`、`pnpm dev:verify` などを使う。資料だけ、テストだけ、または振る舞いを変えない整理だけのPRは失敗例を要求しない。整理だけの場合はPRタイトルと実装コミットを `refactor` にする。
4. 独立レビュアーが実行ログと各版の差分を照合する。ファイル名や記載した順番だけでは、先に失敗を確認した事実、期待値の妥当性、検査の無効化までは分からない。実装を別の変更種別に見せた場合やCI自身の変更も確認する。証跡が足りなければ再現してから判断する。PR本文のコマンドをCIが直接実行することはない。

### Squash後に確認する

PRの「Commits」と本文で対象のSHAを照合する。次はPR番号と2つのSHAを対象の値に置き換え、リポジトリのルートで実行する。実行前に差分とテスト内容を確認し、認証情報や実データを持ち込まない。初回の環境準備は[開発環境](../../README.md)を参照。

```sh
pr=42
red=aaaaaaaaaaaa
green=bbbbbbbbbbbb
git fetch origin "refs/pull/$pr/head" &&
git merge-base --is-ancestor "$red" "$green" &&
git merge-base --is-ancestor "$green" FETCH_HEAD &&
git diff --stat "$red" "$green"
```

祖先関係と差分を確認後、同じシェルで次を実行する。例の `pnpm test:bdd` はレビュー済みの該当コマンドに置き換える。各作業ツリーで同じ手順を実行し、前者の失敗理由と後者の成功を確認する。

```sh
(
  set -eu
  root=$(mktemp -d)
  for sha in "$red" "$green"; do
    git worktree add --detach "$root/$sha" "$sha"
    (
      cd "$root/$sha"
      pnpm install --frozen-lockfile
      pnpm build
      if pnpm test:bdd; then echo "$sha 成功"; else echo "$sha 失敗"; fi
    )
    git worktree remove "$root/$sha"
  done
  rmdir "$root"
)
```

## 初回の確認

[依存境界の試験](../../tools/boundaries.test.ts) と [書式の試験](../../tools/policy.test.ts) で、許可例と禁止例を確認する。GitHubのPRで「Checks」を開き、`validate` の検証ログと集約結果 `pr-ci` を照合する。PR本文だけを編集したときも「Validation」が再実行されることを確認する。失敗時は原因を直して再検証し、追加コミットの後は独立レビューもやり直す。

[独立レビューの登録と自動マージ](review.md) では、PRごとの承認条件と登録に失敗した場合の対処を説明する。
