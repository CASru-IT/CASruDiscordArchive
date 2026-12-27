# 合成画像から検索・消去までの検証（#216）

[親Issue #215](https://github.com/CASru-IT/CASruDiscordArchive/issues/215) の実現性確認。基準は main の `4c32d41`。**既存のOpenSearchに k-NN を残せば、小規模の画像・会話検索と日本語全文検索が同居できた。** 開発用の標準イメージは同梱プラグインを全て削除するため、そのままでは使えない。

## 結果の読み方

合成した魚の画面を青背景と赤背景で各1枚用意した。場所Aに両方を置き、場所Bに青の画像だけの複製を置いた。画像説明の最初の一文と次の発言を手で連結した。検索語は説明生成に使っていない。

| 場所Aでの質問                              | 青のスコア | 赤のスコア | 青を消した後 |
| ------------------------------------------ | ---------: | ---------: | ------------ |
| 画像「青い海底のゲーム画面」               |   0.703506 |   0.663756 | 赤のみ       |
| 意味「青いゲーム画面の見づらさを直した話」 |   0.774378 |   0.771591 | 赤のみ       |

全文索引の再構築前後で両方の順位とスコアは同じ。画像索引の場所Bでは消去後も複製だけが返った。会話索引は場所Aのみ。値は OpenSearch の `_score`。意味検索の差は約0.003で、2候補の順位から品質や足切り値は決められない。

Bot・APIコンテナ内の臨時のNodeクライアントでHTTPを呼び、生成した値を実索引に渡した。説明文の切り出しとモデル切り替えは手作業。アプリの検索経路、権限、消去の即時性や遅延書き込み対策は後続で扱う。小さな索引での成功だけでは近似探索時の再現率、ヒープ外メモリ、大量登録、バックアップとの競合は分からない。

## 隔離して再現する

Linux Dev Container のリポジトリ直下で実行する。シェルは最後まで同じものを使う。既存の環境に対して実行しない。使い捨てのプロジェクトでDBと検索のポートは公開しない。

```sh
d=$(mktemp -d)
project=probe$(basename "$d" | tr -cd 'a-z0-9')
export LOCAL_IMAGE=$project:local SECRETS_DIR=$d OPENSEARCH_URL=http://search:9200
cat > "$d/Dockerfile" <<'EOF'
FROM opensearchproject/opensearch:3.3.2
RUN for p in plugins/*; do [ "$p" = plugins/opensearch-knn ] || rm -rf "$p"; done; bin/opensearch-plugin install --batch analysis-kuromoji
EOF
docker build --target local -t "$LOCAL_IMAGE" .
docker build -t "$LOCAL_IMAGE-search" "$d"
for s in db_password admin_password; do (umask 077; openssl rand -hex 24 > "$d/$s"); done
dc() { docker compose -p "$project" -f compose.yaml "$@"; }
dc up --no-build -d --wait search bot api
dc exec -T search curl -fsS localhost:9200/_cat/plugins
```

実測は analysis-kuromoji 3.3.2 と opensearch-knn 3.3.2.0 のみ。単一ノードの `_nodes/stats/jvm` で最大ヒープは536870912バイト。索引は1シャード、レプリカなし。FaissのHNSWとコサイン類似度を指定した。

### モデルなしで索引だけを試す

以下を `$d/fixed.mjs` に保存し、`dc exec -T api node --input-type=module < "$d/fixed.mjs"` で実行する。

```js
async function os(path, method = "GET", body) {
  let r = await fetch("http://search:9200/" + path, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw Error((await r.text()).slice(0, 600));
  return r.json();
}
const mapping = {
  settings: { "index.knn": true, number_of_shards: 1, number_of_replicas: 0 },
  mappings: {
    properties: {
      place: { type: "keyword" },
      v: {
        type: "knn_vector",
        dimension: 2048,
        method: { engine: "faiss", name: "hnsw", space_type: "cosinesimil" },
      },
    },
  },
};
async function put(idx, id, place, v) {
  await os(idx + "/_doc/" + id + "?refresh=true", "PUT", { place, v });
}
async function search(idx, vector, place = "A") {
  console.log(
    idx,
    place,
    (
      await os(idx + "/_search", "POST", {
        size: 3,
        _source: false,
        query: { knn: { v: { vector, k: 3, filter: { term: { place } } } } },
      })
    ).hits.hits.map((x) => [x._id, x._score]),
  );
}
const unit = (i) => Array.from({ length: 2048 }, (_, j) => Number(i === j));
await os("fixed", "PUT", mapping);
await put("fixed", "blue", "A", unit(0));
await put("fixed", "red", "A", unit(1));
await put("fixed", "copy", "B", unit(0));
await search("fixed", unit(0));
await os("fixed/_doc/blue?refresh=true", "DELETE");
await search("fixed", unit(0));
await search("fixed", unit(0), "B");
await os("fixed", "DELETE");
```

順にAで青1・赤0.5、Aで赤0.5のみ、Bで複製1のみを確認した。失敗したらエラーを確認して新しい隔離環境で再試行する。

### 実モデルのHTTP入出力

Windowsホストのループバックで、リポジトリ外の検証用HTTPアダプターを手動起動した。モデルはローカルファイルから読み込み、RTX 3080、PyTorch 2.6.0+cu124、bf16、SDPAを使用。2モデル同時ロード時にプロセスが終了したため、同じポートで説明用を停止してから埋め込み用を起動した。原因は未特定。外部プロバイダーや同時常駐を前提にしない。

Docker Desktopのホスト名が中継から解決できる環境で、Content-Length付きの小さいJSONを送り、応答はJSON本文とステータスだけを読む。チャンク転送、ヘッダーの透過、中継中の切断は対象外。既定の内部ネットワークではAPIから `host.docker.internal` の名前解決が `EAI_AGAIN` になった。検証時だけ次の中継を追加した。BotとAPIは private のまま。中継は固定したホストと2経路だけにPOSTを転送する。検証用の認証なしの構成なので合成入力限定。常設サービスの追加や本番での通信方式は決めていない。

```sh
cat > "$d/relay.yaml" <<'EOF'
services:
  relay:
    image: ${LOCAL_IMAGE}
    networks: [private, frontend]
    command:
      - node
      - -e
      - |
        const http = require('http')
        http.createServer((q,r) => {
          const paths = ['/v1/embeddings','/v1/chat/completions']
          if (q.method !== 'POST' || !paths.includes(q.url)) return r.writeHead(403).end()
          q.pipe(http.request({
            host:'host.docker.internal', port:18216, path:q.url, method:'POST',
            headers:{'content-type':'application/json','content-length':q.headers['content-length']||'0'}
          }, x => {r.writeHead(x.statusCode); x.pipe(r)}).on('error',()=>r.writeHead(502).end()))
        }).listen(8080)
EOF
dc() { docker compose -p "$project" -f compose.yaml -f "$d/relay.yaml" "$@"; }
dc up --no-build -d relay
```

Botで生成、APIで質問を処理する。各コンテナから `http://relay:8080` に JSON を送る。画像は308×308のPNGで、青または赤の背景、下部に砂、中央に黄色い魚、右に白い泡、左上に白いゲージを描いた。次の `<PNG>` を画像のBase64に置き換える。

1. 説明は Qwen3-VL-2B-Instruct（`89644892e4d85e24eaac8bacfd4f463576704203`）。`POST /v1/chat/completions` の本文は次の通り。サンプリングなし、最大48生成トークンはアダプター内部で固定し、HTTP本文には指定しなかった。応答 `choices[0].message.content` は青で文の途中、赤で箇条書きの途中で切れた。後続で出力長と完了状態を扱う必要がある。

```json
{
  "model": "Qwen3-VL-2B-Instruct",
  "messages": [
    {
      "role": "user",
      "content": [
        { "type": "image_url", "image_url": { "url": "data:image/png;base64,<PNG>" } },
        { "type": "text", "text": "色と主な物を日本語で短く説明してください。" }
      ]
    }
  ]
}
```

2. 埋め込みは Qwen3-VL-Embedding-2B（`9f2f7e710d6d81056aa5c0a4f04764fec6bb7bda`）。`POST /v1/embeddings` に以下を別々に送る。画像形式はアダプター独自の拡張。質問も同じモデルの `input` に渡す。全入力でシステム指示は `Represent the user's input.`、生成開始位置を付けたチャットテンプレートの最後の有効トークンをfloat32でL2正規化した。`data[0].embedding` が有限の数値2048個であることを確認した。

```json
{
  "model": "Qwen3-VL-Embedding-2B",
  "messages": [
    {
      "role": "user",
      "content": [{ "type": "image_url", "image_url": { "url": "data:image/png;base64,<PNG>" } }]
    }
  ]
}
```

```json
{
  "model": "Qwen3-VL-Embedding-2B",
  "input": "画像：この画像は、青い水の中で黄色い魚が泳いでいる様子を描いています。\n投稿：白い縁取りを二重にした"
}
```

赤の入力は「画像：この画像は、赤い背景に黄色い魚と白い泡が描かれています。\n投稿：音量を下げた」。改行はLF。説明専用の起動中は画像の埋め込みがHTTP 400（`unsupported input`）、転送対象外は403、ホスト停止中は502だった。接続先固有の応答なので #217 では用途別に成否を判定する。説明の成功だけで画像埋め込み対応を判断できない。

### 同居と再構築を照合する

1. 固定例の関数と `mapping` を再利用し、`fixed` の代わりに `pictures` と `talks` を作成する。前者には画像ベクトル3件、後者には場所Aの会話ベクトル2件を `put` する。各質問のベクトルで `search` を実行する。
2. [既存の検索復旧試験](../../tools/search-recovery.integration.ts)のログインと模擬投稿を使う。APIコンテナ内で `http://127.0.0.1:3000` を起点に管理セッションを取得し、サーバー4を有効化、401・402へ1件ずつ模擬投稿する。次の例は検索サービス起動後に投稿する。2件の反映待ちがなくなったら結合試験を実行する。

```sh
dc exec -T api node --input-type=module <<'EOF'
import { readFileSync } from "node:fs";
import { login } from "./tools/auth.integration.ts";
const origin = "http://127.0.0.1:3000";
const session = await login(origin, readFileSync("/run/secrets/admin_password","utf8").trim());
const cookie = session.headers.get("set-cookie").split(";")[0];
const headers = { cookie, origin, "x-casru": "1" };
const root = origin + "/api/guilds/4";
const setup = await fetch(root, {
  method: "PUT", headers: { ...headers, "content-type": "application/json" },
  body: '{"enabled":true}'
});
if (!setup.ok) throw Error("setup failed");
for (const id of [401,402]) {
  const r = await fetch(root + "/channels/" + id + "/simulate", { method: "POST", headers });
  if (!r.ok || !(await r.json()).saved) throw Error("save failed");
}
EOF
dc exec -T db psql -U archive -d archive -c 'select count(*) from search_outbox'
```

上の件数が0になったことを確認してから次を実行する。

```sh
dc exec -T -e APP_ENV=verify api node tools/opensearch.integration.ts
dc exec -T -e APP_ENV=verify bot node tools/rebuild.integration.ts
```

3. 日本語の版別検索、消去後の再送、書き込み再試行、更新中の再構築、余分な文書の検出、旧形式からの移行が成功した。両方の質問を再実行し、冒頭の結果と照合する。各索引で `DELETE /<索引名>/_doc/blue?refresh=true` を実行し、画像はAとB、会話はAを再検索する。これは明示的な文書削除の確認で、管理者消去との連動は #219 で検証する。
4. 終了時はこの検証用プロジェクトだけを `dc down -v --remove-orphans` で破棄し、外部の検証用モデルを停止する。一時ディレクトリは共有せず、`rm -f "$d/db_password" "$d/admin_password" "$d/Dockerfile" "$d/relay.yaml" "$d/fixed.mjs" "$d/images.cjs"` と `rmdir "$d"` で検証ファイルを片付ける。

## 付録　入力画像を再現する

次の例を `$d/images.cjs` に保存して `node "$d/images.cjs"` を実行すると、青・赤の順にデータURLが1行ずつ出る。各行でJSON例の `data:image/png;base64,<PNG>` 全体を置き換える。

```js
const { crc32, deflateSync } = require("node:zlib");
function u(n) {
  let b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
}
function chunk(t, d) {
  let b = Buffer.concat([Buffer.from(t), d]);
  return Buffer.concat([u(d.length), b, u(crc32(b))]);
}
function pic(red) {
  let a = [];
  for (let y = 0; y < 308; y++) {
    a.push(0);
    for (let x = 0; x < 308; x++) {
      let v =
        y > 265 + 10 * Math.sin(x / 25) ? [210, 181, 116] : red ? [185, 45, 22] : [7, 87, 187];
      if (
        ((x - 150) / 55) ** 2 + ((y - 150) / 26) ** 2 < 1 ||
        (x >= 66 && x < 110 && Math.abs(y - 150) < (110 - x) * 0.7)
      )
        v = [255, 189, 30];
      if ((x - 181) ** 2 + (y - 144) ** 2 < 23) v = [0, 0, 0];
      if (
        [75, 100, 120].some((h) => Math.abs(Math.hypot(x - 207, y - h) - 7) < 2) ||
        (x > 15 && x < 112 && y > 15 && y < 25)
      )
        v = [255, 255, 255];
      a.push(...v);
    }
  }
  return (
    "data:image/png;base64," +
    Buffer.concat([
      Buffer.from("89504e470d0a1a0a", "hex"),
      chunk("IHDR", Buffer.concat([u(308), u(308), Buffer.from([8, 2, 0, 0, 0])])),
      chunk("IDAT", deflateSync(Buffer.from(a))),
      chunk("IEND", Buffer.alloc(0)),
    ]).toString("base64")
  );
}

console.log(pic(false));
console.log(pic(true));
```
