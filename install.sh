#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")"
[[ "$EUID" == 0 ]] || { echo 'sudo bash install.sh で実行してください'; exit 1; }
for cmd in node docker systemctl; do command -v "$cmd" >/dev/null; done
node -e 'const [a,b]=process.versions.node.split(".").map(Number);if(a<24||(a===24&&b<2))process.exit(1)'
docker compose version
name=casru-discord-archive
root=/opt/$name
unit=/etc/systemd/system/$name.service
bin=/usr/local/bin/$name
if [[ ${1:-} == --resume ]]; then
  [[ -f "$root/pending" ]] || { echo '再開できる導入はありません'; exit 1; }
  dir=$(cat "$root/pending")
else
read -rp '配置先 [/etc/casru-discord-archive]（IT班は共通管理先の discord-archive を指定）: ' dir
dir=${dir:-/etc/casru-discord-archive}
[[ "$dir" =~ ^/[a-zA-Z0-9_./-]+$ && "$dir" != *..* && ! -e "$dir" && ! -e "$root" && ! -e "$bin" && ! -e "$unit" ]] || { echo '配置先が不正か既に導入されています';exit 1; }
read -rp 'Composeプロジェクト名 [discord-archive]: ' project
read -rp 'ローカルポート [4100]: ' port
read -rp '許可するDiscordサーバーID（カンマ区切り）: ' guilds
read -rp '容量のしきい値（%） [80,90,95]: ' capacity
IFS= read -rsp '管理パスワード（16〜256文字、前後の空白なし）: ' admin; echo
IFS= read -rsp 'Discord Botトークン: ' token; echo
[[ ${#admin} -ge 16 && -n "$token" && -n "$guilds" ]] || { echo '入力を確認してください';exit 1; }
printf '%s\n%s\n' "$admin" "$token" | node tools/distribution.ts "$dir" "${project:-discord-archive}" "${port:-4100}" "$guilds" "${capacity:-80,90,95}" "$(cat VERSION)"
unset admin token
mkdir -m 700 "$root" "$root/tools"
printf '%s' "$dir" >"$root/pending"
cp tools/{release,deploy,updater,archive-cli}.ts "$root/tools/"
fi
trap 'echo "導入が中断しました。原因を解消し、sudo bash install.sh --resume で再開してください。"' ERR
compose=(docker compose --env-file /dev/null --project-directory "$dir" -f "$dir/compose.json")
"${compose[@]}" config --quiet
"${compose[@]}" up --no-build --pull never --wait --wait-timeout 300 web search
nodebin=$(command -v node)
cat >"$bin" <<EOF
#!/bin/sh
cd "$dir" || exit 1
exec "$nodebin" "$root/tools/archive-cli.ts" "\$@"
EOF
chmod 755 "$bin"
cat >"$unit" <<EOF
[Unit]
Description=CASru Discord Archive updater
After=docker.service network-online.target
Requires=docker.service
[Service]
WorkingDirectory=$dir
ExecStart=$nodebin $root/tools/updater.ts
Restart=on-failure
UMask=0077
[Install]
WantedBy=multi-user.target
EOF
chmod 644 "$unit"
systemctl daemon-reload
systemctl enable --now "$name"
address=$("${compose[@]}" port web 80)
unlink "$root/pending"
echo "導入が完了しました。http://$address  sudo $name status"
