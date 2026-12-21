# 手動取得の依頼

[取得範囲と件数](requirements.md#手動取得)に従って管理用APIが依頼を保存する。Botが対象を順に取り出して[共通の保存処理](storage.md)に渡す。ローカルで動くBotは合成データ専用。実サーバーへの接続はまだ有効にしていない。

## 一つの操作を一つの依頼にする

管理者セッションで `POST /api/backup-jobs` に `Content-Type: application/json` と `x-casru: 1` を付ける。次の合成例はサーバー1のカテゴリ110と、サーバー2の全体を指定する。

```json
{
  "requestId": "bcc032fa-3771-432d-8d4f-37b146a60ecb",
  "selection": [{ "guildId": "1", "nodeId": "110" }, { "guildId": "2", "nodeId": null }],
  "limit": 1000
}
```

`limit` は各チャンネル・スレッドの新規件数（1以上の安全な整数）。全期間は `null`。選択のIDは10進文字列で、サーバー全体は `nodeId: null`、それ以外は該当する階層のIDを使う。

1. 新しい取得操作ごとにUUIDを作る。APIは202で `{ "id": "依頼のUUID" }` を返す。応答が届かず再送するときは同じUUIDを使う。順序と重複を除いて同じ選択・件数なら、設定が変わった後も最初の依頼が返る。内容を変えて同じIDを使うと409。
2. 最初の登録で `backup_jobs` に元の選択・件数・DB受付時刻を保存する。受付時刻のミリ秒を含む履歴を対象にする。`backup_job_targets` はジョブ・サーバー・取得先の組を一意とする。同時に送っても選択の展開から各行の登録まで同じトランザクションで確定する。
3. 既知のチャンネル・スレッドに展開し、[保存判定](capture.md)を各行に適用する。カテゴリで打ち切らず配下の例外を調べる。チャンネルは配下のスレッドも含む。単独のスレッドを選んだときはその1件だけ。Botが後で発見したアーカイブ済みのスレッドも、選択に含まれる親を基に同じ開始点を使う。

待機は `queued`。対象外は `skipped` とし、未有効 `disabled`、除外 `excluded`、権限不足・消失 `denied`、階層不明 `unknown` を記録する。全件が対象外でも行があれば202。空のカテゴリには行を作らない。指定先が1件でも未知、または全体を展開しても0行なら422で依頼全体を取り消す。

ヘッダー不備は403、認証切れは401、空配列や不正な件数は400。[受付の例](../features/api/backfill.feature)は `pnpm test:bdd`、[並行送信・設定変更・再起動の確認](../tools/backfill.integration.ts) は `pnpm dev:verify` で試せる。

## 履歴を取得する

- Botはジョブを短時間ロックして対象を1つ確保し、外部通信の前に解放する。チャンネルの場合はアクティブなスレッド、[公開アーカイブと閲覧可能な非公開アーカイブ](https://docs.discord.com/developers/resources/channel#list-public-archived-threads)を列挙する。参加済み非公開の続きはスレッドID、それ以外のアーカイブは最終行のアーカイブ時刻でたどる。既知の階層やアクセス拒否を部分的な一覧で上書きしない。
- 受付の次のミリ秒に相当する最小の[Discord ID](https://docs.discord.com/developers/reference#snowflakes)を最初の `before` として、[メッセージ履歴](https://docs.discord.com/developers/resources/message#get-channel-messages)を100件ずつ降順で取得する。[429](https://docs.discord.com/developers/topics/rate-limits#exceeding-a-rate-limit)は指定時間待って同じ位置から再試行する。設定と読み取り権限は取得前と保存時に再確認する。
- 1ページ内の投稿・版・添付の予約、最後に走査したID、走査数と新規件数を同時に確定する。追加は新規保存だけ。禁止、先に届いた新着、版や添付の補完は数えない。ファイル本体は確定後に転送する。
- `running` は実行中、`completed` は件数到達（`limit`）または終端（`end`）。権限を失った対象は `skipped` にしてほかの対象を続ける。取得に失敗して中断した依頼を自動では再開しない。

[取得件数の例](../features/backfill/history.feature)は `pnpm test:bdd`、[スレッドとレート制限の合成応答](../apps/bot/src/history/discord.test.ts)は `pnpm --filter @casru/bot test` で確認する。`pnpm dev:verify` は隔離したDocker環境で[300件から2,300件までの追加](../tools/history.integration.ts)と[100 MBの添付の補完](../tools/files.integration.ts)を確認する。
