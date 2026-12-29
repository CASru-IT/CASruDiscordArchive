# ローカル環境の検証

## Dev Container の準備

ホストには Git と Linux コンテナを起動できる Docker を用意する。Windows 11 x64 では [Docker Desktop](https://docs.docker.com/desktop/setup/install/windows-install/) の Docker VMM を選ぶ。Windows ハイパーバイザー プラットフォームと仮想マシン プラットフォームを有効にし、再起動が必要なら Windows を再起動する。WSL は不要。macOS では Docker Desktop、Linux では Docker Engine も使える。ホストで `docker run --rm hello-world` が完了することを確認する。

信頼できるチェックアウトを Cursor または VS Code の Dev Containers で開く。CLI を使う場合はホストに Node.js と [Dev Container CLI](https://github.com/devcontainers/cli) を用意する。以下はリポジトリ直下で実行する。

```sh
npm install -g @devcontainers/cli
devcontainer up --workspace-folder .
devcontainer exec --workspace-folder . bash
```

以降の pnpm、GitHub CLI と Docker Compose の操作はコンテナ内で行う。GitHub へのアクセスが必要な場合は中で `gh auth status` を確認する。依存定義の変更後は `pnpm install --frozen-lockfile`、開発イメージやブラウザーの変更後はコンテナを再ビルドする。

- ソースはホストと共有する。改行は LF。古い CRLF のチェックアウトでは変更を退避して新しくクローンする。
- Docker in Docker Feature が特権付き開発コンテナ内で専用の Docker を起動する。ホストの Docker ソケットは共有しない。DB、添付、検索、ビルドキャッシュは内側の Docker にあり、ホスト側の既存データは引き継がない。
- 依存、Rust の生成物、`.local`（セッションや PR 確認用の作業ツリーを含む）を作業場所別のボリュームに分ける。pnpm のストアは共有フォルダー上での書き込みエラーを防ぐため、Linux 側の `.local/pnpm-store` に置く。ワークスペースを追加したら [マウント一覧](../../.devcontainer/devcontainer.json) も確認する。
- [委任先の個人設定](aidd.md)はホストの `.local/aidd.json` を起動元が確認する。コンテナからはホストの `.local` の中身が見えない。検証や承認登録で使うファイルは引き続きコンテナ側に置く。
- `pnpm check` の後、画面と再起動は `pnpm exec playwright test --project=ui roundtrip`、DB と検索の結合試験は `pnpm dev:verify` で確認する。初回は内側でもイメージを取得する。

## ホストから管理画面を開く

開発・PR確認・試用では管理用パスワードに `0000` を使う。既存の開発環境も次の `pnpm dev:up` で切り替わる。DBのパスワードは環境ごとに生成し、再起動時も維持する。管理画面はアクセスできる人が誰でも操作できるため、外部に直接公開しない。

Web は開発コンテナ内の 127.0.0.1 の空きポートに公開される。エディタのポート転送で表示された番号を転送する。CLI の場合はホストの別のターミナルで、起動時の containerId と Web のポート番号を指定する。例えば次のように実行し、表示された URL を開く。

```sh
node .devcontainer/forward.mjs abcdef123456 49152
```

転送はホストのループバックに限る。Ctrl+C で転送を終了する。開発を終えるときは中で `pnpm dev:down` を実行し、ホストで `docker stop <containerId>` を実行する。

## 普段の環境

1. `pnpm dev:up` でイメージを作成し、PostgreSQLの移行と各サービスの起動確認を行う。表示されたURLで[管理画面](../settings.md)を開く。ループバックURLの `/api/health` が `{"ok":true}` を返す。
2. `pnpm dev:down` でコンテナを停止・撤去する。通常環境の名前付きボリュームと `.local/sessions/dev/` のDB資格情報は次回も使う。移動や削除をするときは両方を一緒に扱う。

OpenSearchはセキュリティプラグインを無効にした開発専用構成。PostgreSQLとOpenSearchは内部ネットワークに限定し、Webだけを `127.0.0.1` の空きポートに公開する。実データや本番の資格情報は渡さない。

開発環境を全サービスで起動すると、Botに `OPENSEARCH_URL=http://search:9200` が渡り、保存した投稿が自動で索引に反映される。検索を起動しない画面試験では接続先を空にし、更新依頼をDBに残す。`pnpm dev:verify` では[復旧試験](../../tools/search-recovery.integration.ts)で検索停止中の保存と消去、Botの強制終了後の再処理も確認する。

BotとAPIを同時に再起動すると、コンテナのIPアドレスが変わる場合がある。[Webの設定](../../infra/web.conf)ではNginxのワーカー間でAPIの接続先を共有し、Dockerの名前解決で変更を反映する。再起動後はWebの `/api/health` も確認する。[新着保存の動作確認](preview.md#自動で再起動まで確認する)は、保存済みの投稿がWebを通して読めることまで検査する。

## 独立した試験

`pnpm dev:verify` で試験環境を2つ作る。片方に合成データを入れ、もう一方のDB・検索索引・添付領域に存在しないことを確認する。コンテナを作り直してもデータが残り、移行が二重に適用されないことを検証する。正常終了時も失敗時も試験用のボリュームだけを片付ける。起動に失敗したら、ログで最初に失敗したサービスとDockerの空き容量を確認し、原因を解消して同じコマンドを実行する。

## PRごとの確認

GitHub CLIにログインし、信頼できる作業ディレクトリから起動する。起動に使うスクリプト、Dockerfile、Compose定義は起動元の作業ツリーから読み込む。通常は統合済みの版を使う。PRでコンテナの起動方法も変わる場合は [起動方法が変わるPR](#起動方法が変わるpr) に従う。レビュー済みの同一リポジトリのPRだけを対象とする。

1. `gh pr view <番号> --json headRefOid` で対象を確認する。ソースと依存定義の差分を確認してから `pnpm preview:pr <番号> <確認した40桁のSHA>` を実行する。
2. 指定したSHAの作業ツリーと専用の環境を作成する。手元の作業ブランチはそのまま使える。確認したURL・PR・SHA・試験データの版・環境IDは `.local/previews/` に記録される。PRが更新されたら新しいSHAで確認し直す。
3. 終了時は表示された `pnpm preview:stop <環境ID>` を実行する。その環境のコンテナとボリュームを撤去する。変更のある作業ツリーは残す。

### 起動方法が変わるPR

PRで必要なワークスペースが追加されたり、プロセスの終了条件・起動順・ヘルスチェックが変わったりする場合、既存の起動定義では正しく確認できない。独立レビューで対象コミットの `Dockerfile`、`.dockerignore`、`compose.yaml`、マウント先、公開ポート、依存定義、起動スクリプトの差分を確認する。合成データのみを使い、未確認のPRのスクリプトを実行しない。

確認済みのブランチを別の作業ツリーで開くか、すでにチェックアウト済みの作業ツリーをそのまま使う。次の例では確認対象の番号と完全なSHAを環境変数に指定する。停止操作も同じ場所で行う。マージ承認の登録は引き続き [信頼済みmainのスクリプト](review.md) で行う。

```sh
(
  set -eu
  : "${PR_NUMBER:?確認したPR番号}" "${REVIEWED_SHA:?確認した40桁のSHA}"
  test "$(git rev-parse HEAD)" = "$REVIEWED_SHA"
  test -z "$(git status --porcelain)"
  pnpm install --frozen-lockfile
  pnpm preview:pr "$PR_NUMBER" "$REVIEWED_SHA"
)
```

## 試験サーバーに接続する

模擬入力ではなく実際のDiscordで確かめる場合だけ使う。[許可先への接続](../discord-input.md#許可先への接続)の手順で試験用のBotを用意し、Developer PortalでMessage Content Intentを有効にする。

```sh
pnpm trial:up
```

初回はBotのトークンを尋ねる。入力は表示しない。2回目以降は聞かない。接続先は選ばず、Botが参加している全サーバーにつなぐ。保存は管理画面で有効にしたサーバーだけで始まる。起動中の環境は作り直す。表示されたURLを[ホストから開き](#ホストから管理画面を開く)、管理用パスワードは `0000`。画面はこのPCからだけ開けるが、このPCを使う人は誰でも入れる。`CAPACITY_LIMITS` を指定しない場合は `80,90,95`。

- トークンとパスワードは `.local/trial/` に保存する。gitとイメージには含まれない。Dev Containerではコンテナの再起動後も残り、そのボリュームを消すと失われる。暗号化はしないので、このPCのDockerを操作できる人は読める。
- Botに渡す写しは、使える環境ではメモリ上の `/dev/shm` に置く。
- Discordがトークンを拒否した場合は保存分と写しを消して環境を止める。`pnpm trial:forget` は環境を止めてトークンを消し、データは残す。停止だけなら `pnpm trial:down`。
- 通常の開発環境とは別のComposeプロジェクトとデータを使う。取得した実データをIssue、PR、試験に持ち込まない。

## 検索索引を再構築する

`pnpm dev:up` で起動中の開発環境に対して、リポジトリのルートで `pnpm dev:rebuild` を実行する。新旧両方の索引を置く空き容量を確保しておく。合成投稿の収集は止めず、[保存記録からの再構築](../storage.md#検索索引の再構築)を行う。「照合した索引に切り替えました」が成功の目印。 正規表現検索の索引定義を追加した版では、既存の索引を再構築してから検索を再開する。旧定義が参照先の間は正規表現を含む検索を利用できない。切り替え前に発行された検索カーソルは無効になる。

中断時はDB、Bot、OpenSearchの稼働を確認して同じコマンドを再実行する。一時的な通信障害では投入済みの範囲を引き継ぐ。構築先の消失やマッピング不一致を確認した場合は、新しい索引で先頭からやり直す。照合不一致で終了した場合は旧索引が参照先のまま残り、次の実行で別の索引を作成する。開発用の[結合試験](../../tools/rebuild.integration.ts)は `pnpm dev:verify` に含まれる。

## UIの変更をすぐに確認する

信頼できる作業ブランチで、上記の手順で起動したPR確認環境のIDを指定する。現在の作業ツリーの管理画面が確認用URLに配信される。APIとDBは起動したPR版のままなので、互換性のある版を使う。

```sh
pnpm preview:live <環境ID>
```

「反映しました」の後に一度再読み込みする。以降は apps/web の src、index.html、vite.config.ts の保存を検知する。CSSのみなら表示状態を保って差し替え、JavaScriptの変更時は再読み込みする。ビルド失敗時は前回の表示を維持する。エラーを直して再保存する。

同じ環境で複数起動しない。Ctrl+C で終了し、再読み込みして元のPR版に戻す。強制終了時は同じコマンドを再起動してから終了する。作業版を最終承認の対象にせず、最終確認には最新SHAで起動し直した環境を使う。
