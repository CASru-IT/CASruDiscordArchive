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

編集通知は、discord.jsがキャッシュから本文を補う前の `MESSAGE_UPDATE` を使う。編集されていない投稿に後から付くリンクの埋め込みは、版を増やさずに記録する。期限付きの取得URLの署名と中継用のURLは保存しない。埋め込みだけの更新で過去の本文を再記録しないことを[受信処理のテスト](../apps/bot/src/gateway/dispatch.test.ts)で確認する。

返信・転送の元投稿から記録するのは種別と取得できたメッセージIDだけ。参照先IDが不明なら未解決として扱う。IDは文字列のまま渡す。本文のない転送について、スナップショットから元の本文や添付を補わない。

`pnpm --filter @casru/bot test` と `pnpm test:bdd` に加え、DBへの保存と取得元の状態変化は[通知から保存までのシナリオ](../features/discord/gateway.feature)を使い捨ての環境で確認する。実際の権限と取得可否はBotの接続試験で別途確認する。

## 削除通知と取得元の状態

[DiscordのGatewayイベント](https://docs.discord.com/developers/events/gateway-events#message-delete)の `MESSAGE_DELETE` と `MESSAGE_DELETE_BULK` はキャッシュに依存しない。通知のIDを使い、同じ投稿への書き込みは受信順に処理する。DMと記録のない投稿に削除用の空のレコードは作らない。

チャンネル・スレッドの削除通知では取得元に `removed` を設定する。スレッドのアーカイブ、閲覧権限の不足、一覧に見当たらないことだけでは削除と断定しない。サーバーの `source` は一時障害なら `unavailable`、Botが離脱した場合は `left` とする。どの場合も記録済みの階層と[投稿の履歴](storage.md#版の読み出し)は読める。完全な階層を再検出したらアクセス可否と対象復帰時刻を再評価する。

## リアクションの通知

`MESSAGE_REACTION_ADD`・`REMOVE`・`REMOVE_ALL`・`REMOVE_EMOJI` はキャッシュに依存せず受け取り、同じ投稿の保存と順に処理する。`REMOVE` はユーザーIDだけを含み、後の2つは人を含まない。

## 許可先への接続

通常のComposeとCIは模擬入力専用。接続先と認証を明示しない限り実際のBotにログインしない。事前に[運営の確認](operations/release.md#実データを使う前に)を終え、運営の許可済み試験サーバーだけに参加した専用のBotを用意する。サーバー全体の投稿がGatewayから届き得るため、除外設定だけを根拠に参加させない。

- 開発・本番の双方と別のComposeプロジェクト、ボリュームと秘密ファイルを使う。検証したイメージ名を `LOCAL_IMAGE`、秘密のディレクトリを `SECRETS_DIR` に指定する。通常のDB用・管理用に加えて `discord_token` ファイルを用意する。Botだけに読み取りを許可し、値を環境変数、ログ、リポジトリに入れない。
- 認証設定対応の新規配布では `DISCORD_GUILDS=auto` でBot参加先を検出する。参加しただけでは保存しない。Botが未設定・失効中でも管理画面は起動し、認証設定から交換できる。既存のID制限や試用の対象は維持する。
- 個別に制限する場合は `DISCORD_GUILDS` に許可したサーバーIDだけをカンマ区切りで、`CAPACITY_LIMITS` に検討済みの[容量制限](operations/capacity.md)を指定する。[接続用の上書き](../compose.discord.yaml)は `docker compose -p archive-trial -f compose.yaml -f compose.discord.yaml` の順で重ねる。BotとAPIは `APP_ENV=discord`、Discordへの接続はBotが担当する。Webはループバック、管理画面の表示はDISCORD、模擬投稿の操作とAPIは無効。秘密ファイルや許可先の指定が不正な場合は起動に失敗する。
- [Gateway Intents](https://docs.discord.com/developers/events/gateway#gateway-intents) はGuilds、GuildMessages、GuildMessageReactions、MessageContent。Message Content Intentを有効にする。DMは購読しない。参加先を初めて検出したときは無効。保存対象を確認してから管理者が有効にする。
- 階層とBotの権限を再検出し、失敗中は古い階層で新たな本文を取り込まない。接続中の未検出先は約1分ごとに再確認する。一時切断時は欠損の可能性を記録し、再識別またはセッション再開で全シャードが復帰したら再検出する。切断検知中は新着の稼働時刻を進めない。検知の遅れを補うため、DBの監視時刻とは別に全シャードで応答を確認したハートビートのうち最も古い送信時刻（初回応答前は接続開始時刻）を保存する。復帰・再起動時は前回の両時刻の早い方から確認する。通常の応答間隔だけでは欠損扱いにしない。再開の通知に先行して再送された投稿は、再検出後に現在の権限を確認して投稿ごとの受信順で処理する。自動復帰できない切断では原因を確認してBotを再起動する。履歴の確認中に再検出や切断と重なったら権限拒否と区別して手動取得を中断する。復帰後に進捗を確認して再開する。キャッシュから消えた既知のスレッドは再検出時に確認し直す。非公開スレッドには参加か管理権限が必要。[アーカイブ済みの一覧](https://docs.discord.com/developers/resources/channel#list-joined-private-archived-threads)は管理権限に応じて取得範囲を切り替える。

手元の試験では[`pnpm trial:up`](operations/local.md#試験サーバーに接続する)が、上の秘密ファイルとComposeの指定をまとめて行う。

合成入力では[起動条件と通知順](../apps/bot/src/gateway/connection.test.ts)、[模擬操作の分離](../features/api/discord.feature)を確認する。外部通信を遮断してクライアントを差し替える演習と、許可済み試験サーバーでの試験を分けて記録する。後者は未実施。実際の参加、権限の取り消しと復帰、投稿・編集・削除、添付、履歴、切断・復帰、消去と再取得禁止は運営が試験範囲を確認してから試す。
