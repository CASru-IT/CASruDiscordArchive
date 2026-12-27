import { once } from "node:events";
import { createServer } from "node:http";
import { expect } from "@playwright/test";
import { generation } from "../../packages/search/src/adapters/generation/index.js";
import { Given, Then, When } from "../fixtures.ts";

const image = { mime: "image/png", bytes: Buffer.from([1, 2]) };
const url = "data:image/png;base64,AQI=";
const part = { type: "image_url", image_url: { url } };
Given("会話と画像と説明に別々の生成先を設定した", async ({ search }) => {
  search.versions = [];
});
async function exercise(calls: { body: string; file: string }[], redirect: boolean) {
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const data of req) body += data;
    calls.push({ body, file: req.url + " " + req.headers.authorization });
    if (redirect && req.url === "/image/v1/embeddings") {
      res.writeHead(307, { location: "/leak" }).end();
      return;
    }
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify(
        req.url?.endsWith("completions")
          ? { choices: [{ finish_reason: "stop", message: { content: "青い魚" } }] }
          : { data: [{ index: 0, embedding: [3, 4] }] },
      ),
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const a = server.address();
    if (!a || typeof a === "string") throw Error();
    const target = (name: string) => ({
      url: "http://127.0.0.1:" + a.port + "/" + name + "/v1/",
      key: name,
      model: name,
      version: "1",
      dimensions: 2,
    });
    const client = generation({
      conversation: target("talk"),
      image: target("image"),
      caption: target("caption"),
    });
    expect(calls).toHaveLength(0);
    if (redirect) await expect(client.image(image)).rejects.toThrow("unavailable");
    else {
      expect(await client.caption(image)).toBe("青い魚");
      await client.conversations(["発言"]);
      await client.image(image);
      await client.query("image", "海底");
    }
    expect(await client.query("conversation", "修正")).toEqual([0.6, 0.8]);
  } finally {
    server.close();
    server.closeAllConnections();
  }
}
When("画像を説明し会話と画像を登録用に変換して両方の検索語を変換する", async ({ search }) =>
  exercise(search.versions, false),
);
When("画像の生成先が別の場所に転送を求める", async ({ search }) => exercise(search.versions, true));
Then("各生成先には担当する入力と認証だけが届く", async ({ search }) => {
  expect(search.versions.map((x) => x.file)).toEqual([
    "/caption/v1/chat/completions Bearer caption",
    "/talk/v1/embeddings Bearer talk",
    "/image/v1/embeddings Bearer image",
    "/image/v1/embeddings Bearer image",
    "/talk/v1/embeddings Bearer talk",
  ]);
  expect(search.versions.map((x) => JSON.parse(x.body))).toEqual([
    {
      model: "caption",
      messages: [{ role: "user", content: [part, { type: "text", text: expect.any(String) }] }],
      max_tokens: 128,
    },
    { model: "talk", input: ["発言"] },
    { model: "image", messages: [{ role: "user", content: [part] }] },
    { model: "image", input: "海底" },
    { model: "talk", input: "修正" },
  ]);
});
Then("画像は転送されず会話の検索語だけを引き続き変換できる", async ({ search }) => {
  expect(search.versions.map((x) => x.file)).toEqual([
    "/image/v1/embeddings Bearer image",
    "/talk/v1/embeddings Bearer talk",
  ]);
});
