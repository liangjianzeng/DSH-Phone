#!/bin/bash
# GUI 一条命令体检（2026-12-08 立）：服务器/ token 有效性 / 能力矩阵 / 客户端语法 /
# 客户端全组件渲染。任何一项红 ⇒ 打印红因；全绿 ⇒ verdict:healthy。
# 用法：bash tools/gui-check.sh [port]
set -u
PORT="${1:-3080}"
HOME_D="${HOME:-/home/jianzengliang}"
P="$HOME_D/MyWork/DSH-Phone/plugin"
TOKF="$HOME_D/.dsh/web-token.txt"
FAIL=0
PID=$(ss -ltnp 2>/dev/null | grep ":$PORT " | grep -oP 'pid=\K[0-9]+' | head -1)
if [ -z "${PID:-}" ]; then echo "RED  listener: no process on :$PORT"; FAIL=1; else echo "ok   listener: pid $PID"; fi
if [ ! -s "$TOKF" ]; then echo "RED  token file missing: $TOKF (launch via tools/dsh-web-launch.sh)"; FAIL=1; else
  T=$(cat "$TOKF")
  CODE=$(curl -s -o /dev/null -w "%{http_code}" --max-time 6 "http://127.0.0.1:$PORT/?token=$T")
  if [ "$CODE" = "200" ] || [ "$CODE" = "303" ]; then echo "ok   token: page $CODE (auth ok)"; else echo "RED  token: page $CODE (stale token file or dead server)"; FAIL=1; fi
fi
CAPS=$(curl -s --max-time 6 "http://127.0.0.1:$PORT/media/panel?method=config&action=capabilities")
if echo "$CAPS" | grep -q recipeModes; then echo "ok   capabilities: new matrix (recipeModes) live"; else echo "RED  capabilities: no recipeModes (old server code)"; FAIL=1; fi
node --check "$P/dsh-media-core/client.js" 2>/dev/null && echo "ok   client.js: syntax" || { echo "RED  client.js: syntax"; FAIL=1; }
V=$(timeout 120 node "$P/tools/probe-client-render.mjs" 2>/dev/null | tail -1)
if [ "$V" = "verdict:all-bodies-render" ]; then echo "ok   client render: all bodies green"; else echo "RED  client render: $V"; FAIL=1; fi
[ "$FAIL" = "0" ] && echo "verdict:healthy" || echo "verdict:red"