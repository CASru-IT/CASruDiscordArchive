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

[個人設定による委任](aidd.md#別の担当へ依頼する)は判断と根拠を受け取るところまでを扱う。起動元は結果に示された対象と最新SHA、確認者、差分、実際の検証、残る指摘を照合する。シミュレーション、終了コード、引き継ぎの通知だけで承認を登録しない。依頼時の候補と実際の担当が違う場合や資料が不足する場合も保留する。

## ローカルで登録する

Node.js とGitHub CLIを[開発環境](../../README.md)のとおりに準備し、対象リポジトリへの書き込み権限があるアカウントで認証する。実装者から独立したレビュアーが、対象の差分、Issue、テスト結果、PRコメントを読み、未解決の指摘と期待結果の弱体化がないことを確認する。既存要件の範囲外の仕様は人間の決定を得る。

1. GitHubの `pr-ci` が成功したら、リポジトリ内の追跡対象外の `.local/review.json` に判断を記録する。下の例の値は実際に確認した結果から記入する。SHAは40桁。承認を保留する場合は `decision` を `hold` とし、理由を引き継ぐ。
2. 新規要件は `requirement` を `new`、要件変更は `changed` とする。機能の節目なら `milestone`、チャット等で個別に確認を求められた場合は `requested` を `true` にする。これらのいずれか、またはPR・対応Issueで一度でも `needs-human` を指定された場合、[確認手順](../../.agents/skills/casru-preview/SKILL.md)に従う。明示的な了承を受けてからラベルを外し、下の `human` を記載する。人の確認を要しない場合だけ `human` を省く。GitHubの未解決のレビュースレッドは自動で確認する。チャットや通常のコメントを含めて指摘が残る場合は `unresolved` に件数を記載する。
3. 以下のコマンドをリポジトリのルートから実行する。登録には信頼できる `main` 上のスクリプトを使う。入力値は公開されるため、秘密情報や実際の投稿は含めない。GitHubは登録者が判断した内容までは検証しない。

```json
{
  "pr": 42,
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
  git archive -o "$dir/trusted.tar" FETCH_HEAD tools/review.ts tools/registration.ts tools/confirmation.ts tools/policy.ts tools/cycle.ts
  tar -xf "$dir/trusted.tar" -C "$dir"
  cd "$dir"
  node tools/review.ts < "$OLDPWD/.local/review.json"
)
```

同一リポジトリ、PR、Issue、ブランチ、最新SHAとラベル履歴を再確認し、PRに判断と根拠を記録する。記録を確認できた場合だけ、そのSHAに `local-review` を登録する。ドラフトを解除し、[GitHub CLIの自動マージ](https://cli.github.com/manual/gh_pr_merge)を同じSHAに限定して有効にする。[CI](ci.md#画面試験と検査の重複を調べる)はドラフト作成時から実行し、レビュー可能への切り替えだけでは再実行しない。必須検査 `pr-ci` の開始待ちで自動マージ設定が失敗した場合は、2.5秒おきに最大2回、登録済みの承認を使って設定だけを再試行する。対象が変わった場合と別のエラーでは停止する。GitHubのChecksとマージ後のmainのValidationまで確認する。追加コミットがあれば新しいSHAをレビューし直す。失敗時は原因を解消してから再実行する。同じ登録者の同一内容の記録は再利用する。
