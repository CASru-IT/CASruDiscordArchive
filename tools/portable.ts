import { readFileSync, writeFileSync } from "node:fs";
import { definition } from "./distribution.ts";
import type { Manifest } from "./release.ts";

// The setup container alone writes credentials. Publish all directories together.
const setup = `set -e
case "$CHANGE" in
  "") if [ -e /settings/live ]; then echo '設定済みです。上書きしません。'; exit 1; fi ;;
  guilds|discord_token) test -f "/settings/live/bot/$CHANGE" ;;
  *) exit 1 ;;
esac
guilds=auto admin= token=
if [ -z "$CHANGE" ]; then
${readFileSync(new URL("./install-notices.sh", import.meta.url), "utf8")}
fi
if [ "$CHANGE" = guilds ]; then
printf 'Discord サーバー ID (複数はカンマ区切り): '
IFS= read -r guilds
fi
if [ -t 0 ]; then trap 'stty echo' EXIT; stty -echo; fi
if [ -z "$CHANGE" ]; then
printf '管理パスワード (16〜256文字): '
IFS= read -r admin
fi
if [ "$CHANGE" = discord_token ]; then
printf '\\nDiscord Bot トークン: '
IFS= read -r token
fi
printf '\\n'
printf '%s\\n%s\\n%s\\n' "$guilds" "$admin" "$token" | node -e '
const fs = require("node:fs");
const [guilds,admin,token] = fs.readFileSync(0,"utf8").split("\\n");
const change=process.env.CHANGE;
if ((change==="guilds" && !guilds.split(",").every(x=>/^[1-9][0-9]{0,19}$/.test(x) && BigInt(x)<=18446744073709551615n))
    || (!change && (admin.trim()!==admin || admin.length<16 || admin.length>256))
    || (change==="discord_token" && (!token || /\\s/.test(token)))){
  console.error("入力が不正です。ID、パスワードの長さ、空白を確認してください。"); process.exit(1);
}
const root=fs.mkdtempSync("/settings/tmp-");
if(change){
  fs.writeFileSync(root+"/value",change==="guilds"?guilds:token,{mode:0o444});
  fs.renameSync(root+"/value","/settings/live/bot/"+change);
  fs.rmdirSync(root);
  console.log("Bot 設定を変更しました");
  process.exit(0);
}
const db=require("node:crypto").randomBytes(32).toString("hex");
for(const role of ["db","bot","api"]){
  const dir=root+"/"+role;
  fs.mkdirSync(dir,{mode:0o755});
  const save=(name,value)=>fs.writeFileSync(dir+"/"+name,value,{mode:0o444});
  save("db_password",db);
  if(role==="bot"){save("discord_token",token);save("guilds",guilds);}
  if(role==="api")save("admin_password",admin);
}
fs.renameSync(root,"/settings/live");
console.log("初期設定が完了しました");
'`;

export function portable(version: Manifest, search: string) {
  const c = definition(
    { dir: "/portable", project: "casru-archive", port: 4100, guilds: "1", capacity: "80,90,95" },
    version,
    search,
  );
  delete c.secrets;
  for (const group of [c.networks, c.volumes])
    for (const key of Object.keys(group)) delete group[key].name;
  c.volumes.settings = {};
  const s = c.services;
  s.api.volumes = s.api.volumes.filter((v: { type: string }) => v.type !== "bind");
  for (const key of ["db", "migrate", "bot", "api"]) {
    const service = s[key];
    delete service.secrets;
    service.volumes ??= [];
    service.volumes.push({
      type: "volume",
      source: "settings",
      target: "/run/secrets",
      read_only: true,
      volume: { nocopy: true, subpath: `live/${key === "migrate" ? "db" : key}` },
    });
  }
  delete s.bot.environment.DISCORD_GUILDS;
  s.bot.command = [
    "sh",
    "-ec",
    "DISCORD_GUILDS=$$(cat /run/secrets/guilds); export DISCORD_GUILDS; exec node apps/bot/dist/main.js",
  ];
  s.setup = {
    profiles: ["setup"],
    image: version.images.api,
    user: "0:0",
    network_mode: "none",
    volumes: ["settings:/settings"],
    command: ["sh", "-ec", setup.replaceAll("$", () => "$$")],
  };
  if (version.tag === "v0.1.0")
    for (const key of ["api", "bot", "web", "search", "migrate", "setup"])
      s[key].platform = "linux/amd64";
  return c;
}

if (import.meta.main) {
  const [, , input, output] = process.argv;
  if (!input || !output) throw new Error("manifest.json と出力先を指定してください");
  const version = JSON.parse(readFileSync(input, "utf8"));
  writeFileSync(output, `${JSON.stringify(portable(version, version.search), null, 2)}\n`);
}
