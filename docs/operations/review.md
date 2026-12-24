# PRの承認とマージ

`main` への変更はPRで行う。ブランチ保護は最新のベースに対して `pr-ci` と `local-review` を要求し、管理者にも適用する。GitHubの必要承認数は0で、独立レビューはローカルで行う。マージ方法はSquashだけを許可する。実装担当者は動作確認を行えるが、自分で独立レビューの結果を作ってはいけない。

[成果確認の例](../../features/workflow/merge.feature) では、人が確認するように指定されたPRからラベルを外した後も、同じPR・コミットに対する明示的な了承が必要になる。

## CodeRabbitの指摘を確認する

[CodeRabbitの設定](../../.coderabbit.yaml)は、既定ブランチ `main` に向けたドラフト以外のPRを日本語でレビューする。自動承認、担当レビュアーの自動割り当て、ラベルの自動変更は無効。必須チェックは `pr-ci` と `local-review` のままとする。

1. 組織の管理者が[公式GitHub App](https://github.com/apps/coderabbitai)で `CASru-IT` を選び、`Only select repositories` で `CASru-IT/CASruDiscordArchive` だけを指定する。申請済みならオーナーが対象と権限を確認して承認する。設定ファイルだけでは連携は始まらない。追加のAPIキーや有料契約は設定しない。
2. 導入後、ドラフトで差分とテストを整え、独立レビューの登録前に「Ready for review」にする。PRのChecksとレビュー欄で `CodeRabbit` の実行結果と日本語の指摘を確認する。結果がない場合は、アプリの対象、ベースブランチ、[設定の読み込み](https://docs.coderabbit.ai/configuration/guides/validate-and-test)を確認する。スキップや利用上限はレビュー完了に数えない。
3. 指摘はIssueとテストに照らす。修正したら新しいSHAで検査・独立レビューと必要な人の確認をやり直す。見送る場合は理由を書き、対応を終えたスレッドだけを解決する。公開PRに実際の投稿や秘密情報を書かない。

CodeRabbitの結果を承認として登録しない。アプリが利用できない場合も従来の承認手順を使う。未解決スレッドがあれば登録は保留される。設定の変更時は[公式のV2設定リファレンス](https://docs.coderabbit.ai/reference/configuration)とファイル先頭のJSON Schemaで検証する。

## 独立評価の受け取り

[別の担当への依頼](aidd.md#別の担当へ依頼する)で受け取るのは判断と根拠まで。起動元は結果に示された対象と最新SHA、確認者、差分、実際の検証、残る指摘を照合する。終了コードや完了の通知だけで承認を登録しない。対象や担当者が確かめられない場合、資料が不足する場合も保留する。

## 既存動作の追加検証

信頼できる main の検査器と各コミットの親との差分を照合する。PR内で検査器を変更しても、その変更だけを根拠に承認しない。表示の調整では[対象の制限](ci.md#表示の調整と既存の動作確認)と実際の操作を確認し、見た目の自動テストやテスト先行は求めない。

`test(existing)` の独立確認者は、追加・変更した試験と変更した補助を使う全例を特定する。動的な例とアウトラインは全行を含める。候補版を隔離して実行し、親と製品実装が同じこと、対象の全例が検出され成功したことを最終版と照合する。最終版では同じ対象を確認できる必須検査を再利用する。対象がゼロ、特定不能、一部未実行、スキップ、環境不備、失敗、期待値の弱化、検査対象の置換、通常起動やビルドからの直接・間接参照があれば承認しない。通常の先行試験も失敗版・解消版・最終版を対象ごとに追う。

`fix(existing)` では試験を変更せず、親で不具合を再現し、修正版と最終版で解消することを独立確認する。親での失敗を確認したら次の記録に `parentFailed` を `true` として加える。環境の問題や未検出は失敗の証拠に含めない。

候補がある場合だけ、次節の入力に `existing` 配列を加える。各要素の `sha` と `parent` に候補版と親の40桁のコミットID、`tests` に試験名と確認範囲、`candidatePassed` と `finalPassed` に両版の確認結果を真偽値で記録する。例として `tests` に「保存済み投稿の閲覧、権限別の全3例」と記す。登録処理は全コミットの親子関係と件数、記録の過不足、両版の成功を照合する。試験の意味と網羅性は独立確認者と登録者が判断する。

## 変更ごとの検証記録

着手時と追加修正時に実装担当AIが[検証方法を選ぶ](ci.md#テストと実装の順序)。IssueやPRの欄は増やさない。CIが出力する検証対象を参照し、ローカルの承認入力の `verification` に変更ごとの記録を用意する。信頼できるmainの登録処理が履歴から同じ対象を再構成する。自動取り込みだけで差分のない版は対象外。競合解消も含む。

- 同じ版で方法と根拠が共通のファイルだけを `files` にまとめる。対象ごとの全パスを重複なく網羅する。同じファイルに複数の変更があれば個々のリスクと結果を記載し、同じファイル内で方法が違う変更はコミットを分ける。実害は `risk`、既存検証で分かる範囲・不足と選択理由は `reason` に残す。
- `sha` は対象、`parent` は実際の第1親、`head` は最終版。手順・期待・結果を `procedure`、`expected`、`actual` に書き、成功版を `passedAt`、成功版と最終版の成功を `candidatePassed`、`finalPassed` に記す。
- 方法は直接確認 `direct`、実測や運用試験 `measured`、既存試験 `existing`。これらは対象版で成功を確認する。既存試験での不具合修正は `regression` とし、親での失敗SHAを `failedAt`、観測した失敗を `failure` に書く。新規先行試験は `new` を使い、試験版自身での失敗と、履歴から特定した最初の実装候補（`green`）以降の実際の成功版を記す。実装版にも試験の再実行結果を残す。従来の `existing` 配列が必要な区分ではその照合も維持する。
- 初回の実装で失敗が続いたら、その中間版は `intermediate` とし、`candidatePassed` は false、`failedAt` は中間版自身、`failure` は失敗内容とする。`passedAt` は成功の記録がある後続の実装版に限る。最終版の成功も必要。先行試験A・Bが別々の版で通る場合はそれぞれ実際の成功版を示す。
- 試験前に実装変更がある場合や最初の候補より後に成功した場合、`new` の `sequence` に各版で変わった振る舞いと対応する差分を記す。試験より前の実装版は成功版に指定できない。「実装 → 後付け試験 → 別の実装」の場合、後の実装でその失敗を直した証拠がなければ独立確認者は保留する。件名やファイルだけで関連性を断定しない。
- 独立確認者は各差分と結果を照らし、後付け試験、検査の弱化、リスクの見落とし、根拠の薄い省略を差し戻す。文字列の内容や実行の真偽は機械照合だけでは決められない。最新版の全記録を確認してから承認する。登録は `pr-ci` の成功後に限り、CIは登録を待たない。

## 混在時の追加独立レビュー

通常の実装コミットにテスト変更が混在したら、公開前でも元の履歴を保持する。CIは警告と検証対象の `mixed: true` を出し、承認を待たず実行する。混在だけで試験の削除、競合解消違反、特殊な件名の違反を免除しない。登録時は信頼済みmainの処理が全履歴から再判定する。

通常レビューに加え、実装担当・通常確認者のどちらとも異なる独立した担当に依頼する。まず仕様から期待結果を導き、混在ごとに親と変更後の試験を比較する。隔離した環境で修正前の実装に該当試験を適用し、目的の失敗と修正後の成功を再現する。境界値と異常系を確認し、不具合を意図的に戻して検出を確かめる。再現不能、検証力の低下、指摘の残存、独立性の不明な場合は保留する。履歴だけでは作業順を証明できない。混在を検出しなかった場合も通常レビューで各版の根拠を確認する。

登録者が通常記録に実装担当の識別名 `implementer` と次の `additional` を追加する。実際の担当と回答を照合し、別名による自己承認を禁止する。スクリプトが検査できるのは申告名・版・項目の一致までで、本人性と検証内容は登録者が確認する。HEAD変更時は両方の判断を取り直す。各混在SHAの記録は1件ずつ必要。次は項目例で、実際の操作・観測値に置き換える。

```json
{
  "implementer": "実装担当名",
  "additional": {
    "pr": 42,
    "sha": "最終HEADの40桁",
    "reviewer": "追加確認者名",
    "decision": "approve",
    "unresolved": 0,
    "findings": [
      {
        "sha": "混在コミットの40桁",
        "specification": "仕様から独立に導いた期待結果",
        "expectations": "期待値の変更有無と根拠",
        "reproduction": "修正前の失敗と修正後の成功",
        "boundaries": "境界値と異常系の結果",
        "mutation": "意図的に戻した不具合と試験の失敗",
        "regression": "既存試験の検証力を比較した結果"
      }
    ]
  }
}
```

## ローカルで登録する

Node.js とGitHub CLIを[開発環境](../../README.md)のとおりに準備し、対象リポジトリへの書き込み権限があるアカウントで認証する。実装者から独立したレビュアーが、対象の差分、Issue、テスト結果、PRコメントを読み、未解決の指摘と期待結果の弱体化がないことを確認する。既存要件の範囲外の仕様は人間の決定を得る。

1. GitHubの `pr-ci` が成功したら、リポジトリ内の追跡対象外の `.local/review.json` に判断を記録する。下の例の値は実際に確認した結果から記入する。SHAは40桁。承認を保留する場合は `decision` を `hold` とし、理由を引き継ぐ。
2. 新規要件は `requirement` を `new`、要件変更は `changed` とする。機能の節目なら `milestone`、チャット等で個別に確認を求められた場合は `requested` を `true` にする。これらのいずれか、またはPR・対応Issueで一度でも `needs-human` を指定された場合、[確認手順](../../.agents/skills/casru-preview/SKILL.md)に従う。明示的な了承を受けてからラベルを外し、下の `human` を記載する。人の確認を要しない場合だけ `human` を省く。GitHubの未解決のレビュースレッドは自動で確認する。チャットや通常のコメントを含めて指摘が残る場合は `unresolved` に件数を記載する。
3. 以下のコマンドをリポジトリのルートから実行する。登録には信頼できる `main` 上のスクリプトを使う。入力値は公開されるため、秘密情報や実際の投稿は含めない。GitHubは登録者が判断した内容までは検証しない。

```json
{
  "pr": 42,
  "verification": [
    {
      "sha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "parent": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      "head": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "files": ["apps/web/src/Header.css"],
      "method": "direct",
      "risk": "狭い幅での見出しの折り返し",
      "reason": "余白のみ。既存試験では配置が分からず、実画面で確認",
      "procedure": "ヘッドレスで幅375pxの一覧を開く",
      "expected": "見出しが1行に収まる",
      "actual": "1行で表示され、隣の操作とも重ならなかった",
      "passedAt": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "candidatePassed": true,
      "finalPassed": true
    }
  ],
  "branch": "feat/30-example",
  "sha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "reviewer": "独立レビュアーの名前",
  "reason": "受け入れ条件をどの結果に照らして承認したか",
  "decision": "approve",
  "requirement": "existing",
  "milestone": true,
  "requested": false,
  "unresolved": 0,
  "human": {
    "pr": 42,
    "sha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "reviewer": "確認者名",
    "result": "確認した操作と結果",
    "source": "human-chat",
    "kind": "accepted"
  }
}
```

```sh
(
  set -eu
  dir=$(mktemp -d)
  git fetch https://github.com/CASru-IT/CASruDiscordArchive.git refs/heads/main
  git archive -o "$dir/trusted.tar" FETCH_HEAD tools/review.ts tools/registration.ts tools/confirmation.ts tools/policy.ts tools/cycle.ts tools/history.ts
  tar -xf "$dir/trusted.tar" -C "$dir"
  cd "$dir"
  node tools/review.ts < "$OLDPWD/.local/review.json"
)
```

[main取り込み](git.md)を含め、空の一時リポジトリにmainとPRの参照を取得する。両方のSHA、件数、各親、競合解消と検査順をCIと同じ処理で確認する。同一リポジトリ、PR、Issue、ブランチ、最新SHAとラベル履歴を再確認し、PRに判断と根拠を記録する。記録を確認できた場合だけ、そのSHAに `local-review` を登録する。ドラフトを解除し、[GitHub CLIの自動マージ](https://cli.github.com/manual/gh_pr_merge)を同じSHAに限定して有効にする。[CI](ci.md#画面試験と検査の重複を調べる)はドラフト作成時から実行し、レビュー可能への切り替えだけでは再実行しない。必須検査 `pr-ci` の開始待ちで自動マージ設定が失敗した場合は、2.5秒おきに最大2回、登録済みの承認を使って設定だけを再試行する。対象が変わった場合と別のエラーでは停止する。GitHubのChecksとマージ後のmainのValidationまで確認する。追加コミットがあれば新しいSHAをレビューし直す。失敗時は原因を解消してから再実行する。同じ登録者の同一内容の記録は再利用する。

## 事前確認から統合まで

1. [委任時の資料](aidd.md#ciと並行して確認する)で事前確認を始める。PR の検査は独立レビューの登録を待たない。確認者は CI 実行中に不足を報告できるが、条件付き回答は保留として扱う。
2. CI 完了後、起動元は PR 番号と base・HEAD の SHA を取り直し、その版の計画、各担当の結論、失敗や再実行の経緯、検証記録、最新の指摘と対応を確認者に渡す。確認者は省略理由と実結果を突き合わせ、未解決点と最終判断を返す。main の取り込みを含め版が変われば以前の回答を使わず、差分と統合結果を再確認する。
3. 必須検査の欠落・未完了・失敗・中止、未解決指摘、必要な人の了承の不足があれば登録しない。起動元は独立した承認を得た版だけを信頼済みのmainから取り出した手順で登録する。登録時にも tools/review.ts が pr-ci の成功と保留状態を取得し、tools/registration.ts が対象版と検証根拠を照合する。人への追加記入は求めない。
4. Squash は1本ずつ行う。統合後の main 検査中は次の Issue と親の調査、仕様整理、検証計画まで進められる。失敗したら配布と次の統合を止め、原因の切り分けと修復を優先する。PR の選択漏れも調べ、修復後の main の全件成功を確認して再開する。
