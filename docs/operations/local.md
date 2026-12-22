# ローカル環境の検証

Node.jsとpnpmは[READMEの指定](../../README.md#ローカルのnodejsを使う場合)に合わせ、リポジトリのルートで `pnpm install --frozen-lockfile` を実行する。DockerとCompose v2以降が必要。macOSまたはLinuxで実行する。

## 普段の環境

1. `pnpm dev:up` でイメージを作成し、PostgreSQLの移行と各サービスの起動確認を行う。表示されたURLで[管理画面](../settings.md)を開く。ループバックURLの `/api/health` が `{"ok":true}` を返す。
2. `pnpm dev:down` でコンテナを停止・撤去する。通常環境の名前付きボリュームと `.local/sessions/dev/` の管理用パスワードとDB資格情報は次回も使う。移動や削除をするときは両方を一緒に扱う。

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
