# Discord入力の検証

[入力の受け入れ仕様](../features/discord/input.feature)と [Vitestの例](../apps/bot/src/gateway/normalize.test.ts)は合成データで実行する。実際のBotには接続しない。

| 条件                                             | 判定                                                              |
| ------------------------------------------------ | ----------------------------------------------------------------- |
| 閲覧権限とMessage Content Intentあり             | 新着の本文を扱える                                                |
| 履歴取得時に上記に加えRead Message Historyあり   | 履歴の本文を扱える                                                |
| 閲覧権限なし、または本文の取得を許可されていない | 対象の本文を渡さない                                              |
| DM                                               | 対象外                                                            |
| 部分更新で本文が省略、または編集時刻が不明       | 本文の変更を発行しない                                            |
| 編集で明示的に空文字が届く                       | 空文字を新しい本文として扱う                                      |
| 削除通知                                         | サーバー・チャンネル・メッセージのIDだけを渡す                    |
| HTTP 429                                         | retry_afterの秒数をミリ秒に切り上げる。待機や再試行は取得側の責務 |

編集通知は、discord.jsがキャッシュから本文を補う前の `MESSAGE_UPDATE` を使う。埋め込みだけの更新で過去の本文を再記録しないことを[受信処理のテスト](../apps/bot/src/gateway/dispatch.test.ts)で確認する。

返信・転送の元投稿から記録するのは種別と取得できたメッセージIDだけ。参照先IDが不明なら未解決として扱う。IDは文字列のまま渡す。本文のない転送について、スナップショットから元の本文や添付を補わない。

`pnpm --filter @casru/bot test` と `pnpm test:bdd` に加え、DBへの保存と取得元の状態変化は[通知から保存までのシナリオ](../features/discord/gateway.feature)を使い捨ての環境で確認する。実際の権限と取得可否はBotの接続試験で別途確認する。

## 削除通知と取得元の状態

[DiscordのGatewayイベント](https://docs.discord.com/developers/events/gateway-events#message-delete)の `MESSAGE_DELETE` と `MESSAGE_DELETE_BULK` はキャッシュに依存しない。通知のIDを使い、同じ投稿への書き込みは受信順に処理する。DMと記録のない投稿に削除用の空のレコードは作らない。

チャンネル・スレッドの削除通知では取得元に `removed` を設定する。スレッドのアーカイブ、閲覧権限の不足、一覧に見当たらないことだけでは削除と断定しない。サーバーの `source` は一時障害なら `unavailable`、Botが離脱した場合は `left` とする。どの場合も記録済みの階層と[投稿の履歴](storage.md#版の読み出し)は読める。完全な階層を再検出したらアクセス可否と対象復帰時刻を再評価する。
