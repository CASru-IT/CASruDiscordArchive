# PRの検査

[Validation](../../.github/workflows/pr.yml) はmain向けのPRを開いたとき、コミットを追加したとき、本文やタイトルを更新したとき、再開したときに実行する。mainへの反映後は全体を検査する。権限はコードとIssueの読み取りだけに限定する。

## ローカルで再現する

[開発環境](../../README.md) を用意し、Dockerを起動する。ブラウザーの初回は `pnpm exec playwright install chromium` を実行する。GitHub CLIで対象リポジトリを読み取れることを確認し、履歴とPRの最新コミットを取得したクリーンな作業ツリーで `pnpm ci:verify <PR番号>` を実行する。対象PRのベースとHEADがローカルに必要。GitHubではマージ予定のツリー、ローカルでは現在の作業ツリーがテスト対象になる。

- PR本文は `Closes #番号` を独立した行に1件書き、「変更内容」「検証」「関連資料」の各見出しに本文を置く。全コミットとPRタイトル、ブランチ名の規則は [AGENTS.md](../../AGENTS.md) を参照。
- 対象Issueの不在、PR番号や親Issueの指定、ブランチ番号との不一致、記述欄の空白、日本語の要約や実装と同じPRでの関連資料の更新漏れは失敗になる。「関連資料」に更新したファイルのリポジトリ相対パスを記載する。該当する資料がないときは「更新不要。内部変数の改名のみで仕様への影響なし」のように理由も明記する。Issue自体のタイトルや「背景」「目的」「受け入れ条件」の不足は警告にとどめる。説明と差分が一致するかは独立レビューで確認する。
- `pnpm arch` と開発ツールのテストは常に実行する。機能の公開入口は `src/index.ts` に限定し、PostgreSQL用の組み立て入口はアプリの起動処理と同じ機能内のアダプターに限定する。ドメインから外部への依存とアプリ間の参照は禁止する。
- アプリやパッケージのソースだけを変更した場合はTurborepoでその依存先のビルドと影響を受ける利用側を含める。WebだけならUI試験を行い、API・Bot・共有機能の変更には受け入れ試験、[使い捨てのDBを使うシナリオ](../../features/AGENTS.md)、保存先の分離試験を加える。共通設定や依存定義の変更、判別できない範囲は全体を検査する。
- 集約ジョブ `pr-ci` は検証が成功した場合だけ通る。失敗、スキップ、中断を成功にしない。実装とGitHubの保護設定は別の作業で、保護設定を有効化する前に人間が初回の実行を確認する。

## 画面試験と検査の重複を調べる

同じコミットのPR検査が複数あるときは、まず「Actions」で発火した時刻とPRの操作を照合する。[PRのイベント](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#pull_request)のうち、作成時にはドラフトでも検査する。レビュー可能への変更だけなら検査済みの内容は変わらない。ドラフトを理由に作成時の検査を省かない。新しいコミットとタイトル・本文の編集はそれぞれ検査対象にする。

GitHub Actions の `validate` は通常検査、UI 3分割、使い捨てのDBを使うシナリオ2分割、保存先の分離試験の7台で並行実行する。各台で同じ変更範囲を判定し、使い捨てのDBを使うシナリオと保存先の分離試験が不要なら理由をログに残す。UIは別々のランナーで実行し、各ワーカーが最初にビルドしたアプリとWebのイメージだけを再利用する。DB、添付、認証情報、ネットワークは共有しない。ローカルの `pnpm ci:verify <PR番号>` は全工程を順に実行する。

依存キャッシュの対象は `pnpm store path` のみ。OS、CPU、Node.js、pnpm、ロックファイルごとに分け、通常検査のジョブだけが保存する。復元の成否にかかわらず全台で `pnpm install --frozen-lockfile` を行う。依存の不一致は失敗とする。

速度を比較するときは全体検査同士で、起動から `pr-ci` 完了までの時間と各ジョブの合計時間を分けて記録する。復元ログのヒットの有無とUIと使い捨てのDBの各ジョブの件数も確認する。分割を変更するときは `pnpm bdd:gen` の後に `pnpm exec playwright test --project=ui --list` と各分割の同じコマンド（例 `--shard=1/3` を追加）の一覧を比較し、重複と欠落がないことを確かめる。使い捨てのDBのシナリオも、`--project=integration` で全体と `--shard=1/2`、`--shard=2/2` の一覧を同じように比べる。

UIシナリオは[専用のCompose環境](../../features/fixtures.ts)を一つずつ作り、失敗時も破棄する。あるシナリオの遷移中に別のシナリオがネットワークを変更する状況を避けるため、[UIプロジェクトの同時実行数](https://playwright.dev/docs/api/class-testproject#test-project-workers)を1にする。ドメインとAPIはDocker環境を作らず、並列実行を維持する。接続エラーも操作や検証の失敗もそのまま報告する。`pnpm test:tools` は作業中の `tools/` に限定し、起動中のPRのコピーを実行しない。

[起動条件と並列数の例](../../features/workflow/validation.feature)は `pnpm test:bdd` で確認する。実行時の切り分けは次のとおり。

1. DockerとChromiumを準備し、別の試験の開始や終了が重ならないようにする。同じPC、同じDockerキャッシュ条件で変更前後を比較する。初回ビルドに時間がかかる場合は各版を一度実行してから測る。
2. 次のコマンドで初回表示・再読み込みを含む3件を2回ずつ実行する。全体に2枠を渡しても、変更後はUIが1枠のみ使うことを最初の行で確認する。

```sh
pnpm bdd:gen
time pnpm exec playwright test --project=ui --workers=2 --repeat-each=2 'web/(motion|roundtrip)\.feature'
```

3. 成否と所要時間を記録する。ログの各環境の `_frontend Created` から `_frontend Removed` が重なるかを調べる。失敗したら、操作名・時刻と別環境の作成・破棄の時刻も照合する。ネットワークの変更とエラーが近いだけで原因を断定しない。

## シナリオが通らない分岐を調べる

PRの検査では、Gherkinだけで動かしたAPI・Bot・共通パッケージの通過を記録する。Vitestと `*.integration.ts` だけの検査は含めない。`coverage` ジョブの概要に、PRで変えた行のうちどのシナリオも通らない部分を場所付きで示す。[独立レビュー](../../.agents/skills/casru-development/SKILL.md#ないシナリオを探す)で、シナリオを足すか、内部の守りとして残すかを決める。

- 割合に目標を置かず、合否にも使わない。必須検査は `pr-ci` のまま変えない。
- 担当の1つでも、記録がない、途中で失敗した、コンテナの分がない、環境を止められなかった、のどれかなら「計測できず」と示す。0%や漏れなしとは扱わない。シナリオがBotやAPIの処理を強制終了した分は残らないため、その回数を添える。環境の破棄時に10秒以内で終わらず止められた処理の分は、欠けても検出できない。
- 通過しても結果を確かめたとは限らない。`else` を書かない条件の、成り立たない側は表示できない。画面のコードは対象外で、仕様との照合で補う。
- コンテナの記録は[追加の設定](../../compose.coverage.yaml)で使い捨ての環境からだけ取り、ソースマップも計測用のイメージだけに入れる。ローカルでは次のように試す。

```sh
rm -rf coverage && pnpm build:maps && GHERKIN_COVERAGE="$PWD/coverage/raw" pnpm test:bdd
node tools/coverage.ts pack check && node tools/coverage.ts report origin/main check
```

## テストと実装の順序

「変更内容」は理由と変更点を一行にまとめ、「検証」は確認できた振る舞いだけを書く。いずれも短い箇条書きにする。コメントや空の項目だけでは検査を通らない。

```md
## 変更内容

- 通知中も操作を続けられるよう、背後のボタンを押せるようにした

## 検証

- 保存通知が出ている間に履歴を開けた
```

1. 振る舞いを変えるときは日本語の例とテストだけを先に `test` または `spec` でコミットし、要件に対応する失敗を観測する。環境不備やテストの未検出は除く。
2. 最小の実装で同じコマンドと期待値のまま成功を確認し、実装を別コミットにする。必要な整理は成功後に `refactor` で分け、再検証する。追加の不具合も新しい失敗例から始める。
3. [CIの判定](../../tools/cycle.ts) は各コミットと直前の親との差分を古い順に調べる。マージコミット、混在、実装先行、対応する実装の欠落、実装を伴うPRでのテストファイル削除を拒否する。HTML、設定、API契約、DB移行、プロキシ設定、ワークフローも対象。資料だけ、テストだけ、振る舞いを保つ整理だけのPRでは失敗例を求めない。整理だけの場合はPRタイトルと実装コミットを `refactor` にする。
4. 各版のSHA、実行コマンド、期待と実際の結果を手元で控え、独立レビュアーに示す。PR本文への転記は不要。レビュアーは各版の実行結果と差分を突き合わせ、意図した失敗の解消、期待値や検査の弱体化、変更種別の偽装、CI自体の変更を調べる。記録が足りなければ再実行して判断する。追加修正は最新の差分で再レビューし、[承認は対象SHAに限定](review.md)する。

### Squash後に確認する

PRの「Commits」でテスト版と実装版のSHAを調べる。次はPR番号と2つのSHAを対象の値に置き換え、リポジトリのルートで実行する。実行前に差分とテスト内容を確認し、認証情報や実データを持ち込まない。初回の環境準備は[開発環境](../../README.md)を参照。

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
