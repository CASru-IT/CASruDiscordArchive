import { randomInt } from "node:crypto";
import type { IncomingFile } from "@casru/archive";

const samples = [
  ["小林 葵", "展示会の会場、土曜日の午後に予約できました。"],
  ["三浦 透", "ありがとう！ 当日のレイアウトをまとめておきます。"],
  ["佐々木 凛", "ポスターの初稿ができたので、次のミーティングで見てもらえると嬉しいです。"],
  ["小林 葵", "次の打ち合わせは水曜日の18時からでお願いします。"],
] as const;
let cursor = 0;
export function sample(guildId: string, channelId: string) {
  const createdTimestamp = Date.now();
  const [username, content] = samples[cursor++ % samples.length] ?? samples[0];
  const id = String((BigInt(createdTimestamp - 1420070400000) << 22n) + BigInt(randomInt(1 << 22)));
  return { guildId, channelId, id, createdTimestamp, author: { username }, content };
}
export function sampleFile(id: string): IncomingFile {
  const bytes = Buffer.from("展示会の準備\n会場の予約、ポスター、当日の配置を確認する。\n");
  return {
    id,
    name: "メモ.txt",
    size: bytes.length,
    open: async () =>
      (async function* () {
        yield bytes;
      })(),
  };
}
