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
read -rp '配置先 [/etc/casru-discord-archive]（IT班は共通管理先の discord-archive を指定）: ' dir
dir=${dir:-/etc/casru-discord-archive}
[[ "$dir" =~ ^/[a-zA-Z0-9_./-]+$ && "$dir" != *..* && ! -e "$dir" && ! -e "$root" && ! -e "$bin" && ! -e "$unit" ]] || { echo '配置先が不正か既に導入されています';exit 1; }
read -rp 'Composeプロジェクト名 [discord-archive]: ' project
read -rp 'ローカルポート [4100]: ' port
read -rp '許可するDiscordサーバーID（カンマ区切り）: ' guilds
read -rp '容量のしきい値（%） [80,90,95]: ' capacity
read -rsp '管理パスワード（16文字以上）: ' admin; echo
read -rsp 'Discord Botトークン: ' token; echo
[[ ${#admin} -ge 16 && -n "$token" && -n "$guilds" ]] || { echo '入力を確認してください';exit 1; }
mkdir -m 700 "$dir"
printf '%s' "$admin" >"$dir/admin_password"
printf '%s' "$token" >"$dir/discord_token"
unset admin token
mkdir -m 700 "$root" "$root/tools"
cp tools/{release,deploy,distribution,updater,archive-cli}.ts "$root/tools/"
cp compose.yaml compose.discord.yaml "$root/"
node "$root/tools/distribution.ts" "$dir" "${project:-discord-archive}" "${port:-4100}" "$guilds" "${capacity:-80,90,95}" "$(cat VERSION)"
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
echo "導入が完了しました。sudo $name status"
