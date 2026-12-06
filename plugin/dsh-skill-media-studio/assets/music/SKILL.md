---
name: music
description: 音乐生成流程剧本：歌词→结构（前奏/副歌）→风格与 BPM→生成→响度/时长核对→母带 checklist。做曲子、改曲、出成品时加载。
---

# music · 从歌词到母带

音乐通道只走本机 provider（`dsh-media-provider-music`，:8190 二段式取件）。本剧本管流程，
能力协商与注册表见 `media_service`；不宣称没有的能力（如 ACE-Step 家族不在册就是不在册）。

## 1. 歌词 → 结构

- 把歌词切段：`[intro] [verse] [chorus] [bridge] [outro]`，每段标小节数。
- 结构决定生成参数：副歌段数 = 记忆点预算；intro/outro 超过 8 小节要用户确认。

## 2. 风格与 BPM

- 风格词收敛到 style-packs 剧本里**在册**的包；不在册的风格先补包再生成（别口头风格、生成时裸写）。
- BPM 给数值与容差（默认 ±5%）；响度目标给 LUFS（默认 -14 LUFS，流媒体口径）。

## 3. 生成

- 走 `media_generate{kind:'music'}`；声纹翻唱（`/ref` 两段式）必须带 consent 且 ref 在 72h TTL 内，
  过期就重新采集，不许拿旧 refPath 硬跑。
- 提交后 `media_job` 续读进度；外部 id 与 run 的对应关系以账本为准。

## 4. 核对（实测，不许猜）

- [ ] 时长 = 标称 ±5%（用产物实测秒数，不是请求参数）
- [ ] 响度在目标 LUFS ±1
- [ ] 结构段与第 1 节一致（副歌真的出现了）
- [ ] 人声/器乐无爆音断奏（抽听或过 eval 剧本的伪影维度）

## 5. 母带 checklist

- [ ] 过 eval 剧本量表并落一行结论
- [ ] lineage 完整：歌词版本、风格包、BPM、seed 都可复现
- [ ] 发布前过 `media_asset{action:'publish'}` 的合规闸门（AI 标识/许可/consent 三件）
