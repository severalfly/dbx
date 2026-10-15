#!/usr/bin/env bash
# dbx desktop dev launcher (macOS / Linux)
# 一键启动：vite 前端服务(:1420) + 桌面客户端(cargo run -p dbx)
# 用法：chmod +x start-dbx.sh && ./start-dbx.sh
set -euo pipefail
cd "$(dirname "$0")"

# 0) 关掉还在跑的桌面客户端（避免单实例冲突）
pkill -x dbx 2>/dev/null || true
sleep 1

# 1) vite dev server（tauri 模式，固定 1420 端口）
if ! curl -sf -o /dev/null http://localhost:1420/; then
  echo "[start-dbx] starting vite dev server on :1420 ..."
  # vite.config.ts 只判断 TAURI_ENV_ARCH 是否存在，值无所谓，用当前架构即可
  TAURI_ENV_ARCH="$(uname -m)" nohup pnpm dev > /tmp/dbx-vite.log 2>&1 &
  for _ in $(seq 1 60); do
    curl -sf -o /dev/null http://localhost:1420/ && break
    sleep 1
  done
fi
if ! curl -sf -o /dev/null http://localhost:1420/; then
  echo "[start-dbx] vite 启动失败，日志：/tmp/dbx-vite.log" >&2
  exit 1
fi
echo "[start-dbx] vite ready on http://localhost:1420"

# 2) 桌面客户端（macOS/Linux 用默认 cargo 工具链即可，
#    Windows 的 gnu 环境变量是这台 win 机器缺 MSVC 的特例，这里不需要）
# 先增量编译（无改动秒过），再后台分离启动——关掉当前终端不会杀掉 dbx。
echo "[start-dbx] building desktop client (cargo build -p dbx, incremental) ..."
cargo build -p dbx

echo "[start-dbx] launching target/debug/dbx (detached) ..."
nohup ./target/debug/dbx > /tmp/dbx-client.log 2>&1 &
disown
echo "[start-dbx] done. dbx is now independent of this terminal; you can close it."
