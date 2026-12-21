# 個人別のAI委任設定

最初に使うAIは開発者が起動する。この設定が選ぶのは別の担当に渡す作業だけ。起動元のモデルや推論の強さは変更しない。設定を使わない開発者は、そのまま起動元の標準サブエージェントを使える。

## 手元だけで設定する

[開発環境](../../README.md#開発環境の確認)のNode.jsとpnpmを用意し、リポジトリのルートから実行する。下の手順は既存の個人設定を上書きしない。

```sh
mkdir -p .local
test -e .local/aidd.json || cp docs/operations/aidd.example.json .local/aidd.json
git check-ignore .local/aidd.json
pnpm aidd schema
```

[記入例](aidd.example.json)のモデル名は仮の値。`.local/aidd.json` を編集し、契約内で利用できるモデルIDと推論の強さを入れる。個人設定はGitとDockerの対象外。キー、トークン、ログイン情報、コマンドを書かない。形式は[設定の定義](../../tools/aidd/config.ts)から `pnpm aidd schema` でJSON Schemaとして取得できる。

| 項目                | 決め方                                                                                                                                                                                                     |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tasks`             | 必須。作業名をキーに、候補を優先順に並べる。`spec-review`、`design-review`、`implementation-review` のほか、英小文字で始まり英小文字・数字・ピリオド・ハイフン・アンダースコアで構成する名前を追加できる。 |
| 各候補              | `harness` は `codex`、`claude`（Claude Code）、`antigravity` のいずれか。`model` と `effort` を必ず組で書く。同じハーネスで別のモデルや強さを次の候補にしてもよい。                                        |
| `defaults`          | 作業名が未定義のときだけ使う候補列。作業に空配列を指定すると標準サブエージェントを使う。省略時の既定候補は空。                                                                                             |
| `verifiedHarnesses` | 従量課金APIを使わず、追加課金も無効と確かめたハーネス名だけを列挙する。未確認なら空のままにする。契約変更時は再確認する。                                                                                  |
| `timeoutSeconds`    | 各候補の外部実行を待つ上限。正の整数で、既定は180秒。                                                                                                                                                      |

## 外部へ送らずに試す

次の例は候補と応答後の行動をローカルで試算する。GitHub、AIのCLI、外部APIには接続しない。`simulation` は常に `true` で承認には使えない。設定ファイルがないときは `native`、設定に誤りがあるときは停止する。

```sh
pnpm context --delegation design-review
pnpm aidd plan design-review transient
pnpm aidd plan design-review unsupported
pnpm aidd plan design-review unsupported skip transient
pnpm aidd plan design-review findings
```

[記入例](aidd.example.json)なら、順にClaude Code、Antigravity、起動元の判断待ち、標準の別担当、指摘を受け取って終了となる。両コマンドは[同じ判定](../../tools/aidd/route.ts)を使う。

- `transient` のときだけ自動で次の候補に進む。`unsupported` は `decide` を返し、起動元が見送りを決めた場合に限り `skip` を続ける。モデルや強さを無断で変えない。
- `auth`（認証）、`billing`（課金条件）、`unknown`（原因不明）、`invalid`（応答不正）は停止する。`findings`（指摘）と `complete`（完了）は結果を受け取り、他の候補へ渡さない。
- 候補が尽きたら `native` を返す。呼び出したハーネスが標準機能で別の担当を起動する。独立した担当を用意できない場合は未承認で人へ引き継ぐ。

[個人設定と候補順の例](../../features/workflow/delegation.feature)は `pnpm test:bdd`、不正な設定と経過は `pnpm test:tools` で再現する。

## 別の担当へ依頼する

1. 起動元は [開発手順](../../.agents/skills/casru-development/SKILL.md#独立した担当へ依頼する) で作業名を選び、`pnpm context --delegation design-review` のように候補順を確認する。`native` は下記の標準機能を使う手順へ進む。
2. 外部候補を使う場合は、対応するCLIをPATHに置く。ログイン先、契約内の利用と追加課金の無効化を各サービスで確かめてから `verifiedHarnesses` に加える。スクリプトは申告内容を使う。契約や実際の消費額を自動で照合する機能はない。
3. 対象、40桁の小文字のコミットSHA、検査に必要な仕様と差分、確認条件を1行のJSONにまとめて標準入力に渡す。実際の投稿、認証情報、個人設定は除く。代表的な秘密情報の形式は拒否するが、入力は送信前に起動元が確認する。

次の実行例は合成資料を使う。設定済みの候補には実際に送られるため、候補順だけ試すときは上の `plan` を使う。

```sh
node -e '
  const sha = require("node:child_process").execFileSync("git", ["rev-parse", "HEAD"], {encoding:"utf8"}).trim()
  console.log(JSON.stringify({
    target:"設計練習用の合成例", sha, mode:"review",
    context:"要件は各チャンネルで未保存の投稿を2件取得すること。案では保存済みを含めて最新2件で止める。要件と照合する。"
  }))
' | pnpm --silent aidd run design-review
```

`mode` は独立レビューなら `review`（既定）、調査・提案だけなら `report` にする。実際のPRは最新の対象SHAと差分を照合し、テストを先に追加した版と実装した版の結果も渡す。起動元が応答ごとに以下を判断する。

- `decide` ではCLI未導入やモデル・推論の強さの非対応を調べる。入力を開いたまま実行していれば、その候補を見送ると判断した場合だけ次の行に `skip` を送る。先回りして送らない。上のパイプのように入力が閉じていれば終了するので、設定を見直して再実行する。
- `native` では起動元が自身の標準機能で独立したサブエージェントを起動し、同じ資料を渡す。CLIから起動元を直接操作することはできない。別担当を確保できなければ未承認で人に依頼する。
- `stop` では原因を解消してから再実行する。自動切り替えは一時障害に限る。タイムアウトは標準出力・標準エラーとも空のときだけ次へ進む。指摘やエラーの受信後、または応答の途中で止まったら未承認で確認する。失敗したCLIが最終エラーを返したときはその内容を確認する。古い一時障害ログだけで次の候補へ進まない。HTTP 429 は短期の制限と判断できるよう、再試行まで1〜60秒と明示された場合だけ次へ進む。月間の上限や待ち時間が不明な場合は停止する。認証・課金・不明な失敗や対象不一致を承認扱いにしない。
- `finish` では `result` の対象・SHA・判断・根拠を確認する。`changes` は修正、`hold` は未解決事項の確認へ戻す。調査の `report` は承認に使えない。`approve` でも自動登録は行わず、[独立評価の受け取り](review.md#独立評価の受け取り) に従う。終了コードは承認候補と調査完了が0、指摘と保留が2、引き継ぎ・判断待ち・停止は1。

## 接続の確認範囲

[呼び出し処理](../../tools/aidd/harness.ts) は一時ディレクトリでCLIを直接起動し、資料を標準入力に渡す。環境変数は実行パス・ホーム・言語・一時領域・利用者名と再委任防止の印に絞る。ホーム内の設定や既存のログインを利用できるため、完全に隔離された環境ではない。

[Codexのイベント](https://developers.openai.com/codex/noninteractive/)、[Claude Codeのストリーム](https://code.claude.com/docs/en/headless)、[Antigravityのツール実行記録](https://antigravity.google/docs/cli/headless/#tool-calls-in-the-stream)を終了結果と合わせて検査する。ツール利用・再委任を検出したら、最後が承認や一時障害でも未承認で停止する。これは出力された記録に基づく検査で、外部CLIで既に実行した操作は取り消せない。

- [Codex](https://developers.openai.com/codex/noninteractive/) は `codex exec --help`、[Claude Code](https://code.claude.com/docs/en/cli-reference) は `claude --help`、[Antigravity](https://antigravity.google/docs/cli/headless/) は `agy --help` で導入済みの版の引数を確認する。変更時はモデル・推論設定、ツール制限、入出力形式を照合する。
- `pnpm test:tools` と `pnpm test:bdd` は[模擬CLI](../../features/workflow/mock-harness.ts)で引数・入力・応答と異常時の挙動を検証する。実機では契約を確認済みの候補を1つずつ指定して上の合成例を試し、対象とSHAが一致し、保存済みを数える誤りを指摘するか確かめる。模擬試験、実機での引数確認、実際のアカウントでの応答確認は区別して報告する。
