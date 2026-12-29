# 開発資料と検証方法

## 機能の要件と確認例

- [生成APIの設定と失敗時の扱い](generation.md)と[用途別の送信例](../features/search/generation.feature)を参照する。
- [会話と画像の生成単位](conversation-windows.md)に区切り方と返信元の範囲を示す。
- [ベクトルと消去](vector-storage.md)で登録・照合・遅延書き込みの扱いを確認する。
- [手動構築と不足分の補完](vector-jobs.md)で管理APIと再開の条件を確認する。
- [自動更新](vector-updates.md)で対象ごとの待機と障害後の扱いを確認する。
- [意味検索と画像検索の結果](vector-results.md)で候補の照合、統合、順位を確認する。
- [検索・ZIPと保存の同時検証](verification/vector-search-226.md)に、応答停止時の挙動、復旧、初回検索の時間切れと容量を示す。
- [合成画像から検索・消去までの検証](verification/vector-search-216.md)に、実モデルのHTTP入出力と日本語全文検索の同居条件をまとめた。
- [目的・実装状況・用語](requirements.md)から[保存範囲](capture.md)と[手動取得の件数・中断と再開](requirements.md#手動取得)をたどる。保存済み300件に未保存1,000件を追加する場合は[件数の確認例](requirements.md#件数の確認例)を使う。
- [手動取得の依頼](backfill.md)は `pnpm test:bdd` と `pnpm dev:verify` で、階層の展開、並行送信、保存済み投稿の走査と追加件数、中断と手動再開を確認する。[手動取得の画面](operations/preview.md#手動取得を試す)と[停止時の記録](backfill.md#新着が途切れた可能性のある区間)も参照する。
- [横断検索とZIP出力](search-export.md)では[削除後の扱い](erasure.md)と[結果の照合例](search-export.md#検索と出力の照合例)を確認する。
- [管理画面のデザイン](ui.md)から画面構成、入力と動き、検索と会話の往復を確認する。実装済みの操作は[保存設定の確認手順](settings.md)で試せる。

## 設計判断と運用

- [公開後の更新とmainの取り込み](operations/git.md)
- [開発の流れと人が確認する節目](operations/development.md)で、要件・引き継ぎ・独立レビュー・今後の作業順を確認する。
- [機能とプロセスの境界・技術選定](adr/0001-architecture.md)は `pnpm arch` と `pnpm api:verify`、[保存・ジョブ・検索・Rustの境界](adr/0002-data-flow.md)は保存の結合試験と今後の競合・出力試験で確かめる。
- [性能目標と容量制限](operations/capacity.md)は合成データで検証する。[配布・切り戻しと実データ利用の条件](operations/release.md)に沿って、[復旧後に再取得禁止を再適用する手順](operations/release.md#障害復旧と再取得禁止)を隔離環境で試す。

- [CIの段階と測定基準](adr/0003-ci-strategy.md)

## 開発の入口

作業を別のAIに渡すときは、[委任の約束と個人設定の使い方](operations/aidd.md)を確認する。

| 作業               | 仕様・判断の根拠                                                                                             | 検証                                 |
| ------------------ | ------------------------------------------------------------------------------------------------------------ | ------------------------------------ |
| モノレポの構成     | [開発環境](../README.md)                                                                                     | `pnpm check`                         |
| DB移行とPR別の環境 | [ローカル環境](operations/local.md)                                                                          | `pnpm dev:verify`                    |
| AIの着手と引き継ぎ | [作業手順](../AGENTS.md)・[開発Skill](../.agents/skills/casru-development/SKILL.md)                          | `pnpm context 4`                     |
| 成果確認の有効範囲 | [成果確認の仕様](../features/workflow/review.feature)・[確認Skill](../.agents/skills/casru-preview/SKILL.md) | `pnpm test:tools` と `pnpm test:bdd` |
| 起動確認           | [APIとブラウザーの例](../features/workflow/health.feature)                                                   | `pnpm test:acceptance`               |

[投稿の保存と索引依頼](storage.md) は `pnpm check` と `pnpm dev:verify` で確認します。

[保存対象の決定](capture.md) は [カテゴリからの除外と例外](../features/scope/selection.feature) で確認します。

[Discord入力の権限と変換](discord-input.md) は [合成イベントの例](../features/discord/input.feature) で確認します。

管理画面の状態変化には原則すべて短く滑らかなアニメーションを使い、文字の切り替えはクロスフェードします。[Web実装の指針](../apps/web/AGENTS.md)と[切り替えの検証](operations/preview.md#画面の切り替えを検証する)を参照してください。

## 仕様からテストまで

[Dev Container](operations/local.md) を開く。依存と Chromium は作成時に入る。開発環境でのGitHub参照には認証済みのGitHub CLIを使う。

1. `pnpm context 4` を実行し、子Issue #4と親Issue #1の背景、受け入れ条件、判断の記録、資料の索引を確認する。番号を変えればほかのIssueも調べられる。
2. [仕様のルール](../features/AGENTS.md) に沿って例を追加する。`pnpm bdd:gen` は未定義のステップを行番号付きで報告する。生成先の `.features-gen/` は直接編集しない。
3. ステップを用意して `pnpm test:bdd` でドメインとAPIを検証する。画面を含むときは `pnpm test:acceptance` を使う。実装前に期待値の不一致を確認する。設定ミスや未定義ステップだけでは振る舞いのテストにならない。
4. `pnpm test` で各パッケージ、`pnpm test:tools` で開発ツールの単体テストを実行する。失敗を確認したテストを通し、整理後に同じ条件で再検査する。確認した内容をPRに残す。

[PRの検査とローカルでの再現方法](operations/ci.md) には、[書式確認のGherkin](../features/workflow/policy.feature) と依存境界テストの使い分けを記載しています。

[承認の登録](operations/review.md) は [自動マージの条件](../features/workflow/merge.feature) と `pnpm test:tools` で確認します。

[SSH転送・管理者認証とAPI契約](operations/admin.md) は `pnpm api:verify` と `pnpm dev:verify` で確認します。

[サーバーごとの保存設定](settings.md) は `pnpm test:acceptance` で確認します。

[新着と再起動後の動作確認](operations/preview.md) は `pnpm test:acceptance` で確認します。

[添付の保存と取り出し](attachments.md) は `pnpm check` と `pnpm dev:verify` で確認します。

[投稿の通常削除と再取得禁止](erasure.md) は[消去後の結果のシナリオ](../features/archive/erasure.feature)から読み、`pnpm test:acceptance` と `pnpm dev:verify` で確認します。
