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
