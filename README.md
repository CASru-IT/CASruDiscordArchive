# CASruDiscordArchive

CASるのDiscordサーバーにあるメッセージを保存し、管理者が閲覧・検索・エクスポートできるようにするプロジェクトです。将来はAIボットからの参照も想定しています。

## 配布版の利用

**v0.1.0** は Docker Desktop（Linux コンテナ）または Linux の Docker Engine と Compose を起動し、以下のどちらかを実行します。初回は許可済みの Discord サーバー ID、管理パスワード（16〜256文字）、Bot トークンを順に入力します。次回も同じコマンドで起動できます。

Mac・Linux のターミナル

```sh
bash -c "$(curl -fsSL https://raw.githubusercontent.com/CASru-IT/CASruDiscordArchive/main/install/mac.sh)"
```

Windows の PowerShell

```powershell
irm https://raw.githubusercontent.com/CASru-IT/CASruDiscordArchive/main/install/windows.ps1 | iex
```

このコマンドはリポジトリの [シェルスクリプト](install/mac.sh) または [PowerShell スクリプト](install/windows.ps1) を実行します。[管理画面](http://127.0.0.1:4100)と[導入条件・設定の訂正方法](docs/operations/release.md#docker-compose-で導入)を確認してください。

Windows・Mac・Linux では [Docker Compose で導入](docs/operations/release.md#docker-compose-で導入)できます。管理画面から更新する場合は [Ubuntu の更新サービス付き導入](docs/operations/release.md#初回導入)を使います。いずれもリポジトリのクローンは不要です。

## 開発環境の確認

Windows・macOS・Linux ともに Linux の Dev Container を使います。Windows は WSL を使わず Docker Desktop の Docker VMM を選べます。[初回の準備、CLI での画面表示、停止方法](docs/operations/local.md)を参照してください。

Cursor や VS Code でコンテナを開くか、ホストのリポジトリ直下で以下を実行します。コンテナの作成時に依存をインストールします。

```sh
devcontainer up --workspace-folder .
devcontainer exec --workspace-folder . pnpm check
devcontainer exec --workspace-folder . pnpm dev:up
```

コンテナ内のターミナルでは直接 `pnpm check` を実行します。基本検査だけならホストから `docker build --target check .` でも実行できます。Discord トークンや DB は不要です。

基本検査では、Biomeの検査、循環依存と未解決の参照の検出、型検査、ビルド、VitestとRustの検査を順に実行します。成功すると終了コードは0です。Vitestの単体テストではポートを開かずに `GET /api/health` がHTTP 200と `{"ok":true}` を返すことを確認します。APIの受け入れテストでは `127.0.0.1` の空きポートを一時的に使用します。外部サービスへの接続状態は検査しません。

## 構成

| 場所                                                           | 役割                                       |
| -------------------------------------------------------------- | ------------------------------------------ |
| [apps/web/src/main.tsx](apps/web/src/main.tsx)                 | 管理画面の起動と表示の切り替え             |
| [apps/bot/src/main.ts](apps/bot/src/main.ts)                   | Botの起動と模擬投稿の受け取り              |
| [packages/archive/src/index.ts](packages/archive/src/index.ts) | 投稿の保存処理の公開入口                   |
| [apps/api/src/app.ts](apps/api/src/app.ts)                     | Fastifyの組み立て                          |
| [apps/api/src/app.test.ts](apps/api/src/app.test.ts)           | APIの起動確認                              |
| [packages/zipper/src/main.rs](packages/zipper/src/main.rs)     | 出力ごとに起動するZIP作成処理（Rust）      |
| [packages/tsconfig/node.json](packages/tsconfig/node.json)     | Node.js用の厳格なTypeScript設定            |
| [turbo.json](turbo.json)                                       | ワークスペース間のタスクの順序とキャッシュ |
| [AGENTS.md](AGENTS.md)                                         | Issueに沿った作業範囲と検証の手順          |

[新着保存の動作確認](docs/operations/preview.md)では、管理画面で対象を選び、模擬投稿が保存されるかを試せます。実際のDiscordへの接続、検索、エクスポートの画面は後続の開発対象です。実際の投稿や認証情報はGitにも公開Issueにも含めないでください。

## 仕様とテスト

[開発資料の索引](docs/INDEX.md) から、Issueを起点にした作業、GherkinとVitest、ブラウザーでの確認手順をたどれます。`pnpm check` はブラウザー不要の受け入れテストも実行します。

## 継続的インテグレーション

[Validation](.github/workflows/pr.yml) で、main向けのPRとmainへの反映時に[書式・依存境界・影響範囲の検査](docs/operations/ci.md)を実行します。実行権限はリポジトリの読み取りに限定します。

## ローカル環境

[起動・永続化試験・PRごとの確認手順](docs/operations/local.md) を参照してください。

## AI エージェントからの管理

導入した版のタグで [管理用 SKILL.md](.agents/skills/casru-archive-admin/SKILL.md) を開き、Raw から取得できます。リポジトリのクローンは不要です。同じ版の [OpenAPI](packages/api-client/openapi.json) と使ってください。外部 AI の利用前に、送信先と扱える情報を導入団体に確認してください。
