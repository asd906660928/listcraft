#!/usr/bin/env bash
# 在服务器上以 root 运行：bash deploy/install.sh
# 第一次运行会安装；之后再运行等于升级（只替换程序，保留配置和数据）。
set -euo pipefail

SRC="$(cd "$(dirname "$0")/.." && pwd)"
DEST=/opt/listcraft

if [ "$(id -u)" -ne 0 ]; then
  echo "请用 root 运行：sudo bash $0" >&2
  exit 1
fi
if [ ! -x "$SRC/listcraft" ]; then
  echo "没有找到程序文件 $SRC/listcraft。请先在本地执行 ./build.sh，或下载对应架构的压缩包。" >&2
  exit 1
fi

id listcraft >/dev/null 2>&1 || useradd --system --home "$DEST" --shell /usr/sbin/nologin listcraft
mkdir -p "$DEST/data" "$DEST/public"

install -m 755 "$SRC/listcraft" "$DEST/listcraft.new"
mv "$DEST/listcraft.new" "$DEST/listcraft"

if [ ! -f "$DEST/config.json" ]; then
  cp "$SRC/config.example.json" "$DEST/config.json"
  echo "已创建 $DEST/config.json，请修改站点名称、域名和联系方式。"
fi
if [ ! -f "$DEST/.env" ]; then
  cp "$SRC/.env.example" "$DEST/.env"
  sed -i "s/^ADMIN_TOKEN=$/ADMIN_TOKEN=$(head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \n')/" "$DEST/.env"
  echo "已创建 $DEST/.env，并生成了随机的后台口令。"
fi
# .env 由 systemd 以 root 身份读取，程序本身不需要读它
chown root:root "$DEST/.env"
chmod 600 "$DEST/.env"
chown root:listcraft "$DEST/config.json"
chmod 640 "$DEST/config.json"
chown -R listcraft:listcraft "$DEST/data" "$DEST/public"

install -m 644 "$SRC/deploy/listcraft.service" /etc/systemd/system/listcraft.service
systemctl daemon-reload
systemctl enable listcraft >/dev/null 2>&1
systemctl restart listcraft
sleep 1

if systemctl is-active --quiet listcraft && curl -fsS http://127.0.0.1:8080/healthz >/dev/null 2>&1; then
  echo
  echo "Listcraft 已启动：http://127.0.0.1:8080"
  echo "后台口令：grep ADMIN_TOKEN $DEST/.env"
  echo "下一步：配置 Nginx 反向代理（见 deploy/nginx.conf），或在宝塔面板里添加反向代理到 http://127.0.0.1:8080"
else
  echo "服务没有正常启动，请查看日志：journalctl -u listcraft -n 50 --no-pager" >&2
  exit 1
fi
