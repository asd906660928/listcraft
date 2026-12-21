#!/usr/bin/env bash
# 交叉编译 Linux 版本并打包：./build.sh
# 生成 dist/listcraft-linux-amd64.tar.gz 和 dist/listcraft-linux-arm64.tar.gz
set -euo pipefail
cd "$(dirname "$0")"

VERSION="${VERSION:-$(date +%Y.%m.%d)}"
rm -rf dist
mkdir -p dist

for arch in amd64 arm64; do
  name="listcraft-linux-$arch"
  out="dist/$name"
  mkdir -p "$out/deploy" "$out/public"
  CGO_ENABLED=0 GOOS=linux GOARCH="$arch" \
    go build -trimpath -ldflags "-s -w -X main.version=$VERSION" -o "$out/listcraft" .
  cp config.example.json .env.example README.md "$out/"
  cp deploy/* "$out/deploy/"
  tar -C dist -czf "dist/$name.tar.gz" "$name"
  echo "dist/$name.tar.gz  ($(du -h "$out/listcraft" | cut -f1) 程序文件)"
done
