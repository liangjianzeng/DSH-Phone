---
name: style-packs
description: 风格包索引与用法：prompt 片段 + LoRA 引用 + 反例词，资源基址用包内文件。选风格、写 prompt、补新风格包时加载。
---

# style-packs · 风格包

风格包 = **在册的、可复现的风格单元**：prompt 片段 + LoRA 引用 + 反例词（negative）。
生成时不许裸写风格词——先选包，包不在册就先补包（见第 3 节），否则 lineage 里风格不可追溯。

## 1. 包的结构（包内文件，资源基址 = 本 skill 目录）

每个包是一个目录 `packs/<id>/`：

- `prompt.md`：正向片段（一段话，禁堆砌逗号名词表）
- `lora.json`：`[{ "ref": "<模型库内引用>", "weight": 0.0-1.0 }]`；无 LoRA 则空数组
- `negative.md`：反例词（每行一个，写"不要什么"而不是"要什么"）
- `meta.json`：`{ "id", "title", "kind": "image|music|video", "since": "<里程碑>" }`

## 2. 用法

1. `media_generate` 的 spec 里风格一律走包引用：`stylePack: "<id>"`，不内联整段风格词。
2. 包内 LoRA 引用必须是**模型库在册**的 sha/名字；引用不在册的模型 ⇒ 先走 `media_service` 登记，不许假设盘上有。
3. 出图/出曲后风格漂移 → 按 eval 剧本回 rb 到包的 `negative.md` 补反例词，而不是每次重写 prompt。

## 3. 补新包（风格先于生成）

- [ ] `packs/<id>/` 四件齐（prompt/lora/negative/meta）
- [ ] `meta.json` 的 kind 与通道一致（image 包不许喂给 music）
- [ ] 至少一次实测 run 用过该包且过 eval 量表；没实测过的包标 `draft`，不进正式选择面

## 4. 边界

- 本剧本只定义"包是什么、怎么选"；风格的实测数据（权重、步数、CFG）随 run 的 lineage 落账本。
