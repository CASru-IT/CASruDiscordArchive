# 生成APIへの接続

Botと管理APIで共有する `@casru/search/generation` の `configuredGeneration()` が、環境変数 `GENERATION_CONFIG_FILE` の指すJSONファイルを読む。ファイルの読み込みだけでは通信しない。現段階で提供するのは接続用の関数まで。呼び出すジョブと検索は後続で接続する。通常検索・バックアップの起動設定や既定のComposeネットワークは変わらない。

## 設定例

```json
{
  "common": { "url": "http://relay:8080/v1" },
  "conversation": { "model": "Qwen3-VL-Embedding-2B", "version": "1", "dimensions": 2048 },
  "image": { "model": "Qwen3-VL-Embedding-2B", "version": "1", "dimensions": 2048 },
  "caption": { "model": "Qwen3-VL-2B-Instruct", "version": "1" }
}
```

[検証環境](verification/vector-search-216.md)と同様、到達可能なURLを明示する。例の中継は検証専用で、標準環境には存在しない。接続先は運用者が管理する。実データの送信には[配布・運用の判断](operations/release.md)が必要。設定はリポジトリ外に置き、プロセスごとに必要な用途だけを読み取り専用のsecretとして渡す。外部と通信するときはHTTPSを使う。

- 各用途で `url` を省くと `common.url` を使う。認証は任意の `key` をBearerとして送る。共通URLを使う場合は用途のキーを優先し、省略時だけ共通キーを使う。URLを指定し直した用途に共通キーは送らない。リダイレクトも追わない。
- 会話と画像はそれぞれ構築時と検索語で同じモデルを使う。互換性を表す `profile` は用途・モデル名・版・次元・入力形式・指示・正規化に依存する。接続先やキーを変えても同じ。生成側の処理や重みを変更したら運用者が `version` を更新する。説明の変更は別に識別し、後続の索引側で関連する会話にも反映する。
- ファイルの欠落・JSON構文エラーは全用途、用途ごとの設定不足はその用途の呼び出しで `unconfigured` になる。通信失敗・HTTPエラーは `unavailable`、不正な入力・応答は `invalid`、サイズ超過は `limit` として扱う。エラーに送信内容や応答本文を含めない。自動再送や別の接続先への切り替えはしない。

## 入出力

`/embeddings` には会話の配列または検索語を `input` として渡す。単独画像だけは `messages` にデータURLを置く拡張に対応した生成先が必要。応答の `index` で入力順に戻し、件数・次元・有限性を確認してL2正規化する。返されたモデル名が設定と違えば拒否する。説明は `/chat/completions` に画像と指示を渡す。最大128生成トークンで `finish_reason` が `stop` の空でない説明だけを使う。#216の簡易アダプターには終了理由の返却が必要。

1回あたり本文合計256 KiB、画像はPNG・JPEG・WebP・GIFの1枚でBase64化前8 MiB、応答4 MiB、通信60秒まで。保存済み画像を読み出す側も `maxImageBytes` を上限にする。[バックアップの保存条件](attachments.md)は別に扱う。
