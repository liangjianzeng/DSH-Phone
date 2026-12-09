#!/usr/bin/env bash
# media-core 验收门（P1-6，2026-12-07）：CI 与本地跑同一份，杜绝"本地绿 CI 红"。
# ────────────────────────────────────────────────────────────────────────────
# 与 tool/ci_gate.sh（Flutter 主体门禁）分开：本脚本只管 plugin/dsh-media-core 的
# 零依赖纪律 + 声明面/校验面机检。设计约束（都是踩出来的）：
#   1) 只跑**纯读盘、CI 干净 checkout 可复现、当前全绿**的组件——硬门禁拦合并，
#      不能放进依赖本地活体服务（:8188 真 ComfyUI）或有既有红案（promptcaps 并行
#      漂移 / gate:不出公网 空闸）的 run_all 全量，否则 CI 恒红、门禁失去信号价值
#      （ci.yml 的 analyze-test-latest 预警先例就是为这个）。run_all 全量走预警 job。
#   2) node --check 扫**全部** bundle 源码（不只 media-core）：零依赖纪律是整仓的，
#      任一 bundle 语法坏都该拦。
#   3) GitHub Actions 日志匿名 403：失败原因落到 ::error:: 注解（同 ci_gate.sh）。
#
# 用法：
#   tool/ci_media_gate.sh          # 全量（node --check + deps_guard + m0_schemas）
set -uo pipefail
cd "$(dirname "$0")/.."

SUMMARY="${GITHUB_STEP_SUMMARY:-}"   # 本地跑时为空 → 不写注解/摘要
fail=0

note() { printf '%s\n' "$*"; }

annotate() { # $1=log $2=grep 模式
  [[ -n "$SUMMARY" ]] || return 0
  grep -E "$2" "$1" 2>/dev/null | sed 's/%/%25/g' | head -40 |
    while IFS= read -r line; do printf '::error::%s\n' "$line"; done
  return 0
}

summary_block() { # $1=标题 $2=文件
  [[ -n "$SUMMARY" ]] || return 0
  {
    echo "### $1"
    echo '```'
    cat "$2"
    echo '```'
  } >> "$GITHUB_STEP_SUMMARY"
  return 0
}

run_gate() { # $1=名称 $2=日志 $3=注解模式 $4=命令（bash -c 形式）
  local name="$1" log="$2" pattern="$3" cmd="$4"
  note "━━━ $name ━━━"
  bash -c "$cmd" > "$log" 2>&1
  local code=$?
  tail -30 "$log"
  if (( code != 0 )); then
    annotate "$log" "$pattern"
    summary_block "$name 失败（exit $code）" "$log"
    note "✗ $name 失败（exit $code）"
    fail=1
  else
    note "✓ $name"
  fi
}

# 1) node --check：全部 plugin bundle 的 .mjs/.js 源码语法（零依赖纯 ESM，语法坏即拦）。
#    跳过 node_modules/.git；client.js 与各 src/**/*.mjs 都进。
run_gate "node --check（全 bundle 语法）" /tmp/gate_media_syntax.log 'SyntaxError|FAIL' \
  'set -e; found=0; for f in $(find plugin -type d \( -name node_modules -o -name .git \) -prune -o -type f \( -name "*.mjs" -o -name "*.js" \) -print); do node --check "$f" || { echo "FAIL: $f"; found=1; }; done; exit $found'

# 2) deps_guard（M0-11 零依赖机检）：经 m0_core --case deps 真跑真判（逐 bundle：
#    package.json 无 dependencies 字段 / 无未声明 @deepseek-ai/* import / files 不含模型媒体）。
run_gate "deps_guard（零依赖纪律）" /tmp/gate_media_deps.log '✗|FAIL|fail|违规|dependencies' \
  'node plugin/tools/accept/m0_core.mjs --case deps'

# 3) m0_schemas（seam schema 机检，含 P1-7 声明面⊆校验面 spec-decl 组）：纯读盘，
#    不依赖活体服务，CI 干净 checkout 可复现。
run_gate "m0_schemas（seam schema 机检）" /tmp/gate_media_schemas.log '✗|FAIL|fail' \
  'node plugin/tools/accept/m0_schemas.mjs'

# 4) 8 个 selfcheck（2026-12-09 体检 P1-3）：纯读盘 + git 已提交的回放夹具
#    （tools/accept/out/**、docs/attest/** 全部在册），离线、CI 干净 checkout 可复现。
#    此前硬门禁不跑任何 selfcheck —— tools/selfcheck（2ee778a 缺注入）与
#    comfyui/selfcheck（4f81dd6 缺显式 recipeId）两条红一红两天没人发现，就是这个缺口。
run_gate "selfchecks（8 个自检）" /tmp/gate_media_selfchecks.log 'FAIL|verdict:FAIL' \
  'node plugin/tools/test_all.mjs --only selfchecks'

note ""
if (( fail == 0 )); then
  note "✓ media-core 验收门全部通过"
else
  note "✗ media-core 验收门失败（见上面的注解 / Job 摘要）"
fi
exit "$fail"