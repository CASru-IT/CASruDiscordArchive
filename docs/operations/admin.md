# 管理用APIを開発環境で試す

[開発環境](local.md)に従い、`pnpm dev:up` を実行する。表示されたURLのホストとポートを使う。ホストで公開するのはループバック上のWebだけで、APIへは同じオリジンの `/api/` 経由でアクセスする。

別の端末から利用する場合は、SSHログインできる管理者がローカル転送を使う。例えばサーバーで表示されたポートが49152なら、手元の端末で次を実行する。ログイン名とホスト名を実際の接続先に置き換え、接続中は手元の `http://127.0.0.1:4100/api/health` で起動を確認できる。

```sh
ssh -N -L 127.0.0.1:4100:127.0.0.1:49152 username@server
```

## 認証と失効

- 開発・PR確認・試用の管理用パスワードは `0000`。画面にアクセスできる人は誰でも管理操作ができる。本番と自動テスト専用の環境ではそれぞれ16文字以上のパスワードを使い、`compose.trial.yaml` は重ねない。本番の認証情報やCookieはGitやログに残さない。
- `POST /api/session` にJSONの `password` を渡す。変更要求には `X-Casru: 1` が必要で、ブラウザーのOriginがある場合は同一のホストとポートに限定する。ログインは1分につき8回まで。認証後の操作権限は全員共通。
- セッションCookieはHTTPから利用するローカル専用。異なる転送ポートでは別名を使って開発環境同士の上書きを避ける。同一ホストのCookieは別ポートにも送られるため、本番を確認するときは開発やPR確認とブラウザープロファイルを分ける。HttpOnly、SameSite=Strict、パスは `/api`、期限は8時間。DBにはトークンのダイジェストと期限を保存する。`DELETE /api/session` で当該セッションを破棄する。未ログイン、期限切れ、失効後の管理APIは401を返す。

## WebとAPIの変更手順

[ルート定義](../../apps/api/src/app.ts) と [TypeBoxの型定義](../../apps/api/src/schemas.ts) を変更したら `pnpm api:generate` を実行し、[OpenAPI](../../packages/api-client/openapi.json) と [Web用の型](../../packages/api-client/src/schema.ts) の差分も同じPRに含める。`pnpm api:verify` はDBに接続せずに再生成し、一致しなければ失敗する。

`pnpm check` で[未認証アクセス](../../features/api/auth.feature)と契約の一致を確認する。[ログインの回数制限・期限切れ・ログアウト](../../features/api/session.feature)は[使い捨ての環境](../../features/AGENTS.md)で試す。`pnpm dev:verify` で別々のDBを持つ環境を起動し、他の環境のCookie、誤ったパスワード、別オリジン、期限切れとログアウト後の拒否を実際のDBで試す。[0002_admin_sessions.sql](../../infra/migrations/0002_admin_sessions.sql) はセッション表を追加する。切り戻し時はAPIの公開を止めてから、DBを維持して以前の開発環境に戻す。
