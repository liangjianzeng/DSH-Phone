#!/usr/bin/env python3
"""Aggregate DSH session-log token usage across all historical sessions.

Reads ~/.dsh/sessions/<workspace-slug>/session-<id>/session.v4.jsonl.zstd
(falling back to the legacy session.jsonl.zstd when v4 is absent), counts
every assistant/message event's `usage` block once, and prints a report:
overall totals, by month, by day, by model, by workspace, top sessions.
"""
import glob
import json
import os
import subprocess
import sys
from collections import defaultdict
from datetime import datetime, timezone, timedelta

TZ = timezone(timedelta(hours=8))  # Asia/Shanghai
SESSIONS_ROOT = os.path.expanduser("~/.dsh/sessions")


def decompress(path):
    try:
        p = subprocess.run(["zstd", "-dc", path], capture_output=True, timeout=300)
        if p.returncode != 0:
            return None
        return p.stdout.decode("utf-8", errors="replace")
    except Exception:
        return None


def fmt(n):
    return f"{n:,}"


def main():
    by_month = defaultdict(lambda: defaultdict(int))   # month -> field -> n
    by_day = defaultdict(lambda: defaultdict(int))     # day -> field -> n
    by_model = defaultdict(lambda: defaultdict(int))   # model -> field -> n
    by_ws = defaultdict(lambda: defaultdict(int))      # workspace -> field -> n
    sessions = []                                        # per-session rows
    seen_dirs = set()
    total = defaultdict(int)

    dirs = sorted(glob.glob(os.path.join(SESSIONS_ROOT, "*", "session-*")))
    for d in dirs:
        v4 = os.path.join(d, "session.v4.jsonl.zstd")
        legacy = os.path.join(d, "session.jsonl.zstd")
        path = v4 if os.path.exists(v4) else (legacy if os.path.exists(legacy) else None)
        if path is None:
            continue
        text = decompress(path)
        if text is None:
            print(f"WARN: cannot decompress {path}", file=sys.stderr)
            continue
        header = {}
        cwd = ""
        created = 0
        first_time = None
        last_time = None
        n_requests = 0
        st = defaultdict(int)
        for line in text.splitlines():
            if not line:
                continue
            try:
                ev = json.loads(line)
            except json.JSONDecodeError:
                continue
            t = ev.get("type")
            if t == "session":
                cwd = ev.get("cwd", "")
                created = ev.get("createdAt", 0)
                continue
            if t != "assistant/message":
                continue
            data = ev.get("data") or {}
            usage = data.get("usage")
            if not isinstance(usage, dict):
                continue
            src = ((data.get("message") or {}).get("source") or {})
            model = src.get("model") or "?"
            provider = src.get("provider") or "?"
            route = f"{provider}/{model}" if provider else model
            ts = ev.get("time") or 0
            if ts:
                first_time = ts if first_time is None else min(first_time, ts)
                last_time = ts if last_time is None else max(last_time, ts)
            dt = datetime.fromtimestamp(ts / 1000, TZ) if ts else None
            day = dt.strftime("%Y-%m-%d") if dt else "?"
            month = dt.strftime("%Y-%m") if dt else "?"
            ws = cwd or os.path.basename(os.path.dirname(d))
            inp = usage.get("inputTokens") or 0
            out = usage.get("outputTokens") or 0
            cache = usage.get("cacheReadTokens") or 0
            total_tok = inp + out + cache
            for bucket, key in ((by_month, month), (by_day, day),
                               (by_model, route), (by_ws, ws)):
                bucket[key]["input"] += inp
                bucket[key]["output"] += out
                bucket[key]["cache"] += cache
                bucket[key]["total"] += total_tok
                bucket[key]["requests"] += 1
            total["input"] += inp
            total["output"] += out
            total["cache"] += cache
            total["total"] += total_tok
            total["requests"] += 1
            n_requests += 1
            st["input"] += inp
            st["output"] += out
            st["cache"] += cache
            st["total"] += total_tok
        if n_requests == 0:
            continue
        sessions.append({
            "dir": d, "id": os.path.basename(d), "cwd": cwd,
            "created": created, "first": first_time, "last": last_time,
            "requests": n_requests, **st,
        })

    # ---- report ----
    W = []
    w = W.append
    w("# DSH 历史 API 消耗统计（token 口径）")
    w("")
    w(f"生成时间：{datetime.now(TZ).strftime('%Y-%m-%d %H:%M')}（Asia/Shanghai）  ")
    w(f"数据来源：`~/.dsh/sessions`（{len(sessions)} 个有消耗记录的会话，v4 日志优先）")
    w("")
    w("## 总计")
    w("")
    w(f"- 请求次数：**{fmt(total['requests'])}**")
    w(f"- 输入 token：**{fmt(total['input'])}**")
    w(f"- 输出 token：**{fmt(total['output'])}**")
    w(f"- 缓存命中 token：**{fmt(total['cache'])}**")
    w(f"- 合计（输入+输出+缓存读）：**{fmt(total['total'])}**")
    if total["requests"]:
        cache_ratio = total["cache"] / (total["input"] + total["cache"]) * 100 if (total["input"] + total["cache"]) else 0
        w(f"- 缓存命中率（cacheRead / (input+cacheRead)）：{cache_ratio:.1f}%")
    w("")
    w("> 注：inputTokens 为未命中缓存的新输入；cacheReadTokens 为命中缓存的重复前缀读取。")
    w("> 各提供商计价不同，金额需按对应平台单价折算（DSH 日志不含金额）。")
    w("")
    w("## 按月份")
    w("")
    w("| 月份 | 请求数 | 输入 | 输出 | 缓存读 | 合计 |")
    w("|---|---:|---:|---:|---:|---:|")
    for m in sorted(by_month):
        v = by_month[m]
        w(f"| {m} | {fmt(v['requests'])} | {fmt(v['input'])} | {fmt(v['output'])} | {fmt(v['cache'])} | {fmt(v['total'])} |")
    w("")
    w("## 按模型/路由")
    w("")
    w("| 路由 | 请求数 | 输入 | 输出 | 缓存读 | 合计 |")
    w("|---|---:|---:|---:|---:|---:|")
    for k in sorted(by_model, key=lambda x: -by_model[x]["total"]):
        v = by_model[k]
        w(f"| {k} | {fmt(v['requests'])} | {fmt(v['input'])} | {fmt(v['output'])} | {fmt(v['cache'])} | {fmt(v['total'])} |")
    w("")
    w("## 按工作区")
    w("")
    w("| 工作区 | 请求数 | 输入 | 输出 | 缓存读 | 合计 |")
    w("|---|---:|---:|---:|---:|---:|")
    for k in sorted(by_ws, key=lambda x: -by_ws[x]["total"]):
        v = by_ws[k]
        w(f"| {k} | {fmt(v['requests'])} | {fmt(v['input'])} | {fmt(v['output'])} | {fmt(v['cache'])} | {fmt(v['total'])} |")
    w("")
    w("## 消耗最高的会话（Top 20）")
    w("")
    w("| 会话 | 工作区 | 起止日期 | 请求数 | 输入 | 输出 | 缓存读 | 合计 |")
    w("|---|---|---|---:|---:|---:|---:|---:|")
    for s in sorted(sessions, key=lambda x: -x["total"])[:20]:
        f = datetime.fromtimestamp(s["first"] / 1000, TZ).strftime("%m-%d") if s["first"] else "?"
        l = datetime.fromtimestamp(s["last"] / 1000, TZ).strftime("%m-%d") if s["last"] else "?"
        w(f"| {s['id'][8:20]} | {s['cwd'] or '?'} | {f} ~ {l} | {fmt(s['requests'])} | {fmt(s['input'])} | {fmt(s['output'])} | {fmt(s['cache'])} | {fmt(s['total'])} |")
    w("")
    w("## 按日明细（最近 45 天）")
    w("")
    w("| 日期 | 请求数 | 输入 | 输出 | 缓存读 | 合计 |")
    w("|---|---:|---:|---:|---:|---:|")
    days = sorted(by_day, reverse=True)[:45]
    for day in days:
        v = by_day[day]
        w(f"| {day} | {fmt(v['requests'])} | {fmt(v['input'])} | {fmt(v['output'])} | {fmt(v['cache'])} | {fmt(v['total'])} |")
    w("")

    report = "\n".join(W)
    out_md = os.path.expanduser("~/MyWork/DSH-Phone/plugin/usage-report.md")
    with open(out_md, "w", encoding="utf-8") as f:
        f.write(report)
    print(report)
    print(f"\n[saved] {out_md}", file=sys.stderr)

    # CSV for further analysis
    out_csv = os.path.expanduser("~/MyWork/DSH-Phone/plugin/usage-report.csv")
    with open(out_csv, "w", encoding="utf-8") as f:
        f.write("scope,key,requests,inputTokens,outputTokens,cacheReadTokens,totalTokens\n")
        for scope, bucket in (("month", by_month), ("day", by_day), ("model", by_model), ("workspace", by_ws)):
            for k in sorted(bucket):
                v = bucket[k]
                f.write(f"{scope},{k},{v['requests']},{v['input']},{v['output']},{v['cache']},{v['total']}\n")
        for s in sessions:
            f.write(f"session,{s['id']},{s['requests']},{s['input']},{s['output']},{s['cache']},{s['total']}\n")
    print(f"[saved] {out_csv}", file=sys.stderr)


if __name__ == "__main__":
    main()