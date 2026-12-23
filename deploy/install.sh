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

# 程序实际监听的地址，用于健康检查和提示。
# 取 config.json 里的 listen；.env 里的 LISTEN、PORT 会覆盖它，与程序的读取规则一致。
listen_addr() {
  local cfg="$1" env="$2" addr="" v
  if [ -f "$cfg" ]; then
    addr="$(sed -n 's/.*"listen"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$cfg" | head -n 1)"
  fi
  if [ -f "$env" ]; then
    v="$(sed -n 's/^LISTEN=//p' "$env" | tail -n 1 | tr -d "\"'[:space:]")"
    [ -z "$v" ] || addr="$v"
    v="$(sed -n 's/^PORT=//p' "$env" | tail -n 1 | tr -d "\"'[:space:]")"
    [ -z "$v" ] || addr=":$v"
  fi
  case "$addr" in
    "") addr="127.0.0.1:8080" ;;
    # 监听所有网卡时，从本机访问用 127.0.0.1
    :*) addr="127.0.0.1$addr" ;;
    0.0.0.0:* | "[::]:"*) addr="127.0.0.1:${addr##*:}" ;;
  esac
  echo "$addr"
}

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

ADDR="$(listen_addr "$DEST/config.json" "$DEST/.env")"
healthy=""
for _ in 1 2 3 4 5 6 7 8 9 10; do
  sleep 1
  if curl -fsS --max-time 3 "http://$ADDR/healthz" >/dev/null 2>&1; then
    healthy=1
    break
  fi
done

if [ -n "$healthy" ] && systemctl is-active --quiet listcraft; then
  echo
  echo "Listcraft 已启动：http://$ADDR"
  echo "后台口令：grep ADMIN_TOKEN $DEST/.env"
  echo "下一步：配置 Nginx 反向代理（见 deploy/nginx.conf），或在宝塔面板里添加反向代理到 http://$ADDR"
  if [ "$ADDR" != "127.0.0.1:8080" ]; then
    echo "注意：监听地址不是默认的 127.0.0.1:8080，Nginx 里的 proxy_pass 要改成 http://$ADDR"
  fi
else
  echo "服务没有正常启动（检查地址 http://$ADDR/healthz），请查看日志：journalctl -u listcraft -n 50 --no-pager" >&2
  exit 1
fi
