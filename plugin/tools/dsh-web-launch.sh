#!/bin/bash
# dsh web 唯一启动通道（2026-12-08 立）：终结"每次重启 token 只打印在启动者 stdout、
# 事后无人可读"的缝。契约：
#   · 任何拉起方式（人手/脚本/agent）都走本脚本 ⇒ 单实例（按端口判老）；
#   · 服务器 stdout/stderr 必落 ~/.dsh/web-restart.log；
#   · 启动后轮询日志取 token 行 ⇒ 写 ~/.dsh/web-token.txt（权威 token 文件）；
#   · 读 token 一律读文件，不再问人、不再翻滚动屏。
# 用法：bash tools/dsh-web-launch.sh [port]   默认 3080。
set -u
PORT="${1:-3080}"
HOME_D="${HOME:-/home/jianzengliang}"
LOG="$HOME_D/.dsh/web-restart.log"
TOKF="$HOME_D/.dsh/web-token.txt"
BIND="$(hostname -I 2>/dev/null | awk '{print $1}')"
[ -z "${BIND:-}" ] && BIND=127.0.0.1
OLD=$(ss -ltnp 2>/dev/null | grep ":$PORT " | grep -oP 'pid=\K[0-9]+' | head -1)
BEFORE=$(stat -c %s "$LOG" 2>/dev/null || echo 0)
if [ -n "${OLD:-}" ]; then echo "kill old pid $OLD" >> "$LOG"; kill "$OLD" 2>/dev/null; fi
for _ in $(seq 1 20); do ss -ltn 2>/dev/null | grep -q ":$PORT " || break; sleep 0.5; done
setsid bash -c "exec >> '$LOG' 2>&1; echo '=== relaunch '\"$(date -Is)\"' port $PORT ==='; exec node '$HOME_D/.npm-global/bin/dsh' web --trusted-host '$BIND:$PORT' --no-open" </dev/null &
TOKEN=""
for _ in $(seq 1 40); do
  # 只认本次启动新写入的 token 行（偏移闸：防拿上一代旧 token 冒充）
  TOKEN=$(tail -c "+$((BEFORE + 1))" "$LOG" 2>/dev/null | grep -a "token=" | tail -1 | sed 's/.*token=//')
  [ -n "$TOKEN" ] && ss -ltn 2>/dev/null | grep -q ":$PORT " && break
  sleep 1
done
if [ -n "$TOKEN" ]; then
  printf '%s\n' "$TOKEN" > "$TOKF"
  echo "token written to $TOKF: $TOKEN"
else
  echo "WARN: token not found in log after 40s" >&2
  exit 1
fi