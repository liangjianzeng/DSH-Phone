# m8 r2v 跨生成保脸 · 分数分布表（Q5 解锁证据）

- 施工：w18-r2v（2026-12-09T21:30+08:00 完工）；委托：lead（Q5 解锁＝r2v e2e 复跑＋保脸分数分布表）
- 量表口径：主体一致性 0–1，与 SP6 基线同量表（SP6 原文 `~/MusicBox/spikes/SP6_mv_face_preservation.md`：I2V 首帧＋转头＋抽帧实测带 **0.14–0.64**；`src/core/thresholds.mjs` 的 `SP6_BASELINE.meanRange=[0.29,0.38]`、`PATTERN_RULES.samePersonBand=[0.4,0.64]`、`swapCeiling=0.15`）
- **评分方法披露**：会话模型自评通道（Q4 默认）——w18 本人 `read_image` 角色参考帧＋三变体 t=1 帧后按量表自评比对；**不是** facegate/ArcFace 机评分。每帧一句理由在册（§3）。单帧/变体（任务指定 t=1 抽帧），低于 `PATTERN_RULES.minFrames=3` 的每镜帧数纪律 ⇒ 判读力有限，均值作比较单元是任务口径，披露不洗白。
- **锚点同构披露**：锚点（角色参考）＝本轮 r2v 的输入参考图，与 SP6「锚点＝输入首帧源图」同构——高分须先排除同义反复污染；本轮锚点非变体视频自身首帧（变体帧是 t=1 新生成帧），且 r2v 语义＝主体参考跨生成保持，相似即能力本体。

## 0. 结论速览

| 变体 | 分数（主体一致性 0–1） | 理由摘要 |
|---|---|---|
| v0（起身走向镜头，seed 918287） | **0.60** | 正脸＋长黑发＋红缎吊带裙＋心形坠项链与锚点齐同，五官/妆感对得上 |
| v1（侧头微笑抚发，seed 918283） | **0.50** | 3/4 侧脸但发型/裙装/手链/场景齐同，表情变化致略降 |
| v2（靠窗台望夜景，seed 918285） | **0.35** | 纯侧脸帧五官比对弱（角度问题非换脸），发/裙/夜景场景强同锚点 |

- 均值 **0.48**（0.4833）；三帧区间 [0.35, 0.60]，起伏＝角度（SP6 教训3），**非**稳定≈0 的换脸信号（`swapCeiling=0.15` 远未触及）。
- 与 SP6 基线（0.14–0.64，中位 0.39）对比：**均值 0.48 ≥ 基线中位 0.39**，且落在同人实测带 [0.4, 0.64] 内（最高帧 0.60 ≥ 0.4）；高于 `meanRange` [0.29, 0.38] 上界——r2v 主体参考把发/裙/场景也带齐了，高分不假但按纪律先查同义反复（§方法披露已查）。
- **Q5 建议（归属人＝用户，本表不代拍）**：按判据句「均值≥基线中位⇒倾向默认」——**倾向 r2v 进 cast_method 默认分支**； caveats 见 §5。

## 1. 角色参考溯源（真参考，不编）

- 源视频＝w6 真 i2v 产物 `sha256:cd717c6b05b46732c5cb8e5cf75ae4b0bb849d40a1c67b81dadae3fa013b5975`（run mr-1vkiy1，/tmp/w6-m8-i2v-evidence.json）。
- 实体文件已清（/tmp/w6-m8-obj-* 回收；~/.dsh/media/objects/cd/ 与 ~/.deepseek-harness/media/objects/cd/ 均无）⇒ 走「从源重取」路径：ComfyUI output `h3_t2v_min_00014_.mp4` 仍在（HTTP 200，464202 B 与证据 bytes 一致），重取字节 sha256 **逐位等于** cd717c6b…（/tmp/w18-m8-r2v/w6-i2v-video.mp4）。
- ffmpeg 抽 t=0 帧 ⇒ `/tmp/w18-m8-r2v/frames/char-ref-t0.png`（320×768，350332 B），其 sha256 `b1186aa6c65b4e7ab26536eb7cefdc54ad437b631a24cf1a73b9f0db972ad9ef` **与 w6 hook1 的 t=0 派生帧 assetId 逐字节一致** ⇒ 参考真、非编造、无需「参考源缺失」降级。
- 角色＝长黑发＋红缎面吊带裙＋心形坠项链的年轻女性（m4/m6/m7 同一参考谱系）。

## 2. r2v e2e 复跑证据（w15 修后全链）

生产工具线：`kernel.callHost('generate')` → 真 video-gen provider（compile→/upload/image→/prompt→poll→/view→persist）→ 真 worker 出网通道；spike 假域不碰真资产库（/tmp/w18-m8-r2v-e2e.mjs）。

| job | runId | assetId | seed | 动作 prompt（摘要） | wallMs | run state |
|---|---|---|---|---|---|---|
| v0 | mr-slgi8y | sha256:960e770bc6e825e010ab079c8f6015a7d8fe1025e424f28e70c1cc0568521cef | 918287 | 起身离窗座走向镜头、夜景虚化 | 15751 | succeeded |
| v1 | mr-qu6obb | sha256:000aec4bdcdcf387b270e1006297ef059042b70306b34fc5cefbee8d014ac13b | 918283 | 侧头微笑、手抚耳后发、台灯＋夜景 | 15407 | succeeded |
| v2 | mr-41iaco | sha256:ef61813ee68020c144f7254251781630f16ae6dcb692c39c1a0e56f23c90a1dd | 918285 | 靠窗台望夜景天际线、缓推镜头 | 15358 | succeeded |

三 job 同角色参考（§1）、同配方 `minimax.h3.fl2va.r2v`、同模型登记 sha（运行时读 media_config，e889202c…）、seed 各异、动作各异。产物实测 320×768×1.625s@24fps（39 帧档；工具线按参考图比例派生 width/height，覆盖默认 832×480 档——结构锁不受标量改写影响）。

**结构锁三层证据（w6 deferred 的 RECIPE_DRIFT 已不复现）**：
1. 显式对照：`provider.compile` 出图 → `assertRecipeLock(refCount=1)`：wantStruct（w15 同规则 `trimUnusedRefSlots` 裁模板）＝ `8e921302b1fb9dc2` ＝ gotStruct（编译图结构签名），三 job 逐值记录 match=true、drift=false（w6 诊断的 gotStruct 正是 8e921302…，want 旧为全模板 2d7a8b97…——修后两边同值）。
2. e2e 成功：三 job submit 均过 `assertRecipeLock`（锁在 POST 前跑；漂移必抛 RECIPE_DRIFT 未发请求——w6 已证该失败形态），run state 全 succeeded、资产落 spike 库。
3. `provider.__trace`：submits=3、**drifts=0**、unverified=['comfyCommit']（如实标未验证，不放行判据不变）。
- 旁证：`test/recipe-drift.test.mjs` 本机复跑 **pass=7 fail=0**（含「r2v 单 ref 修前必红」案）。
- 对照 w6：/tmp/w6-m8-r2v-evidence.json verdict=deferred（RECIPE_DRIFT structure，失败在出网前、未烧 GPU）；本轮 verdict=ran、egressAudit=27。

## 3. 抽帧＋评分（真 ffmpeg t=1；每帧一句理由）

抽帧命令形态与 `src/core/derive.mjs` 同（`ffmpeg -ss 1 -i <video> -frames:v 1 <out>.png`）；视频 1.625s ⇒ t=1 在域内。

| 变体 | 帧路径 | 帧 sha256（前16） | 分数 | 理由（一句） |
|---|---|---|---|---|
| v0 | /tmp/w18-m8-r2v/frames/variant-0-t1.png | 2ba37b30173a72d7 | 0.60 | 正脸帧：长黑发/红缎吊带裙/心形坠项链/红唇妆感与锚点齐同，五官比例对得上锚点 |
| v1 | /tmp/w18-m8-r2v/frames/variant-1-t1.png | 2d80f9a09554b469 | 0.50 | 3/4 侧脸微笑：发型/裙装/手链/台灯夜景场景同锚点，表情与角度致比对略降 |
| v2 | /tmp/w18-m8-r2v/frames/variant-2-t1.png | 44bc74c9e31e534e | 0.35 | 纯侧脸望窗：五官比对弱是角度问题（SP6 纪律：侧脸低分正常非换脸），发/裙/夜景场景强同锚点 |

## 4. 分数分布与 SP6 基线对比

- 三变体分数：0.60 / 0.50 / 0.35；均值 **0.48**；极差 0.25。
- SP6 基线（0.14–0.64）：均值 0.48 **≥ 中位 0.39** ⇒ 按判据句倾向默认分支；最高帧 0.60 进同人实测带 [0.4, 0.64]；全帧最高 ≫ swapCeiling 0.15 ⇒ 无换脸信号。
- 对照 `thresholds.mjs` meanRange [0.29, 0.38]：0.48 高于上界——披露：r2v 主体参考同时保持发型/服装/场景（SP6 i2v 链只保脸），高分部分来自服饰场景同构；已按纪律查同义反复（锚点非变体首帧，§方法披露）。
- 判读力披露：每变体 1 帧（< minFrames=3/镜）；均值跨 3 变体是任务指定比较单元，非每镜均值 ⇒ 结论强度限「方向性」，拍板前可补每镜 ≥3 帧复评。

## 5. Q5 建议（不代拍；归属人＝用户）

- **建议**：按判据句「均值≥基线中位⇒倾向默认」——**倾向 r2v 进 cast_method 默认分支**（跨生成主体保持实测方向为正：均值 0.48 ≥ 0.39，无换脸信号）。
- 判据句原文依据：decisions-scene.md Q5 行＋本表 §4。
- caveat（供拍板权衡，不改判据句）：① n=3 变体×1 帧，样本薄；② 自评通道非 facegate 机评；③ 高分含服饰/场景同构成分；④ r2v 单 job ~15.4s（320×768 档）成本可接受，但默认分支意味着每镜烧 GPU——若用户重视成本可取「仅显式启用」折中，判据句不反对（0.48≥0.39 只给倾向不给义务）。
- 本表只供拍板，不替用户拍；决策记录入方案 §4.3 修订＋decisions-scene.md §3 留空位由归属人填。

## 6. 异常清单

1. **attempt1/attempt2 落库被拒（MODEL_MISSING lineage.modelSha=null）**：根因＝sha 字面量落盘被掩码成 `***`（hexdump 实证磁盘字节 2a2a2a；lead 喂已知坑，w6 同坑）。修法＝运行时从 `~/.dsh/storages/media_config.json` 读登记 sha＋掩码字节校验，spike 文件不写字面量。attempt1/2 各白烧一个 GPU job（mr-tk4dy8→h3_t2v_min_00015_.mp4、mr-mo5gex→h3_t2v_min_00016_.mp4；persist 闸拒落⇒无资产落库），共 ~31s 墙钟，披露不掩盖。
2. w6 i2v 视频实体两库皆无 ⇒ 从 ComfyUI output 重取＋sha256 逐位验证（§1），未走「参考源缺失」降级。
3. `lock.unverified=['comfyCommit']`：探针未观测 commit ⇒ 如实标未验证（不放行判据不变）。
4. 沿用 w6 在册非致命告警：显存准入未注入（admission.decide 缺席⇒跳过显存闸，明说不猜数）；run 行 restartCount 漂移字段；stats 'poll' kind 越枚举告警；worker download maxBytes 兜底。
5. 产物分辨率 320×768＝工具线按参考图比例派生（覆盖默认档）；本表 lockCheck 显式 compile 的 1312×768 是未带参考派生的编译档——结构签名两者同值（结构只认节点/连线）。
6. wallMs ~15.4s/job 低于 m7 attest 84s：画幅小（320×768 vs 1312×768）＋引擎热态；measured，不编。

## 7. 证据路径

- e2e 主证据：/tmp/w18-m8-r2v-evidence.json（verdict=ran；三 job runId/assetId/seed/lockCheck/trace/manifest 全量）
- attempt1 证据（掩码坑对照）：/tmp/w18-m8-r2v-evidence-attempt1.json；e2e 脚本：/tmp/w18-m8-r2v-e2e.mjs；日志：/tmp/w18-m8-r2v-e2e.log
- 参考链：/tmp/w18-m8-r2v/w6-i2v-video.mp4（sha256=cd717c6b…）、/tmp/w18-m8-r2v/frames/char-ref-t0.png（sha256=b1186aa6…）
- 对照诊断：/tmp/w6-m8-r2v-evidence.json（w6 deferred）、/tmp/w6-m8-i2v-evidence.json（w6 i2v ran）
- 机检旁证：dsh-media-core/test/recipe-drift.test.mjs pass=7 fail=0（本机复跑）