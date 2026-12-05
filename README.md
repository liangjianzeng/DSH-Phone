# DSH-Phone

> 在 Android 上通过 SSH 隧道访问 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) Web UI 的移动客户端。

DSH-Phone 是一个 Flutter Android 应用：首次启动时配置 SSH 地址 / 用户名 / 认证方式（SSH 密钥或密码），应用自动建立 SSH 隧道（`127.0.0.1:<localPort>` → 远程 `127.0.0.1:3080`），并通过 WebView 加载 DSH Web UI。内置本地缓存加速、SSH 保活、界面缩放与全屏显示、主题自适应，以及手动修改连接配置 / 刷新缓存 / 查看关于的入口。

- **开源地址**：https://github.com/liangjianzeng/DSH-Phone
- **当前源码版本**：v0.2.9（build 25）
- **安装包**：
  - **当前正式版 v0.2.9（本机构建，已入仓）**：`apk/app-release-v0.2.9.apk` —— 23,704,371 bytes（≈22.61 MiB），release 签名 `CN=TongYiLite`，sha256 `14a4c09b532f45ab4d1f92771cab0bc974166d5daa461a5ef31bdafa85efa2e7`，对应提交 `944ac1d`（包=已提交树）；覆盖安装即可，数据保留。**raw 直链（绑定 tag，主分发）**：<https://github.com/liangjianzeng/DSH-Phone/raw/v0.2.9/apk/app-release-v0.2.9.apk>。⚠️ Releases 里**暂时没有 v0.2.9 的 asset**：tag 触发的 CI `构建 release APK（发版）` job 在「还原 release 签名证书」这步按设计失败（仓库 Secrets `ANDROID_KEYSTORE_BASE64` / `ANDROID_KEY_PROPERTIES_BASE64` 未配置），配好后 `git tag -f -a v0.2.9 <提交> && git push -f origin v0.2.9` 重跑即可补上；此期间以上面的 raw 直链为准
  - **上一版本机构建包 v0.2.8**：`apk/app-release-v0.2.8.apk` —— 23,694,917 bytes（≈22.60 MiB），release 签名 `CN=TongYiLite`，sha256 `b1114e770fe4aed613c2bd81fbfc63ea93849131e4b8a423dabc9652b1d1d540`（raw 直链：<https://github.com/liangjianzeng/DSH-Phone/raw/v0.2.8/apk/app-release-v0.2.8.apk>）
  - **更早机构建包 v0.2.7**：`apk/app-release-v0.2.7.apk` —— 23,686,104 bytes（≈22.59 MiB），release 签名 `CN=TongYiLite`，sha256 `b60f28902226936aa804da6fa9702c3b2f73adcdd971ee235fe873784d496dd1`（raw 直链：<https://github.com/liangjianzeng/DSH-Phone/raw/v0.2.7/apk/app-release-v0.2.7.apk>）
  - **更早的 v0.2.3 Releases 直接下载**：<https://github.com/liangjianzeng/DSH-Phone/releases/download/v0.2.3/app-release-v0.2.3.apk> —— 23,631,615 bytes（≈22.54 MiB），release 签名 `CN=TongYiLite`，sha256 `5132995ce5bf69f275d38ae76aed009f76bce7bf3912e78bef9e9c9cc99a0cde`；覆盖安装即可，数据保留
  - **v0.2.4 本机构建包**：`apk/app-release-v0.2.4.apk` —— 23,683,666 bytes（≈22.59 MiB），release 签名 `CN=TongYiLite`，sha256 `dc3088240c493ee7a637198342a28fe72927cdbaaac5728da6e89906929f6638`
  - **v0.2.5 / v0.2.6 本机构建包**（尚未发 Release，仅真机验证用）：`apk/app-release-v0.2.5.apk` —— 23,684,111 bytes，sha256 `6ae6995e53a34a04cc1a76bce461ad6548b23f1c44cfecfd0a41b82739137f78`；`apk/app-release-v0.2.6.apk` —— 23,685,118 bytes，sha256 `854a09772feda07e4c7ac37694b68efe734dc86d2095be83f0dee40232973e57`；同为 release 签名 `CN=TongYiLite`
  - **仓库内镜像**（同版本同 sha256，走 raw CDN 时可能有几分钟缓存时差，故不作主链宣传）：`apk/app-release-v0.2.3.apk`，见 <https://github.com/liangjianzeng/DSH-Phone/tree/main/apk>
  - **APK 目录**：<https://github.com/liangjianzeng/DSH-Phone/tree/main/apk>　｜　**Releases**：<https://github.com/liangjianzeng/DSH-Phone/releases>
  - 自己编译：`./tool/build_apk.sh`，产物 `build/app/outputs/flutter-apk/app-release.apk`，结尾自动打印绝对地址 / 大小 / sha256 / 签名
  - 发新版：`GITHUB_TOKEN=<token> ./tool/publish_release.sh v<版本> --notes-file <说明> --delete <旧版本>` 上传 Release，再把 APK 提交到 `apk/app-release-v<版本>.apk` 并更新上面两条直链（`tool/build_apk.sh` 结尾会提醒）

<!-- 发版检查清单：1) pubspec.yaml 的 version（唯一版本来源，构建 versionName/versionCode）；2) 同步下方「当前版本」；3) lib/config.dart 的 fallbackAppVersion 仅作读取失败兜底，正常 release 自动读取构建版本无需改；4) 打 tag（v*）触发 CI 的 build-apk job 构建并上传 Releases；5) 上传成功后必须回到本文件核对「安装包」的最新正式版说明（版本号、大小、sha256、asset 名），未同步视为发版未完成——规范见 BUILD.md「打完包必须交付」。 -->

## 工作原理

```
手机 127.0.0.1:<localPort> ──SSH 隧道──▶ 远程 127.0.0.1:3080 (DSH Web UI)
        ▲                        │
        │  WebView 以 loopback 身份访问
        │  （loopback 为浏览器安全上下文）
```

1. 应用内通过 `dartssh2` 建立 SSH 连接；
2. 把手机本地端口转发到远程 DSH 的 `127.0.0.1:3080`；
3. WebView 加载 `http://127.0.0.1:<localPort>`；
4. 因访问为 loopback，DSH 的模型/设置等特权接口（如 `settings.describe`）也可用。

## 推荐部署方式（公网组网 + SSH 隧道）

云主机上的 DSH 默认只监听 `127.0.0.1:3080`，手机无法直连。推荐用 **Tailscale 组建公网 VPN** 实现公网穿透组网，再经由 VPN IP 走 SSH 隧道穿越：

```
手机 ──Tailscale VPN──▶ 云主机(VPN IP) ──SSH 隧道──▶ 云主机 127.0.0.1:3080 (DSH)
   │                      │
   │                      └── DSH-Phone 配置 SSH 地址为该 VPN IP
   └── WebView 加载 http://127.0.0.1:<localPort> 接入 DSH
```

1. **组网**：手机与云主机均加入同一个 Tailscale 网络（或其它基于 WireGuard 的组网方案），双方获得稳定的 VPN 地址，实现公网穿透、免公网端口映射。
2. **穿越**：DSH-Phone 的 SSH 地址配置为云主机的 **VPN IP**，通过 SSH 隧道把手机本地端口转发到云主机 `127.0.0.1:3080`。
3. **接入**：端侧 WebView 加载 `http://127.0.0.1:<localPort>` 接入云主机 DSH，且以 loopback 身份访问，模型/设置等特权接口可用。

> ⚠️ **跨运营商 UDP QoS 提醒**：Tailscale 走的是 UDP（WireGuard），当手机与云主机**跨运营商**时，运营商往往对 UDP 做 QoS（限速/丢包），会导致 SSH 隧道吞吐骤降，**加载长上下文会话历史时直接超时失败**。同一运营商下通常可达数 MB/s 且不丢包。因此：
> - 建议在**同一运营商网络**下使用（手机与云主机同运营商）；
> - 跨运营商遇到慢/超时，可切换网络、调大页面加载超时，或改用同一运营商线路。

## 功能特性

- 🔐 **首次启动引导**：设置 SSH 地址、端口、用户名，认证方式支持 **SSH 密钥（默认）** 与 **密码**。
- 📦 **多连接实例（最多 3 路）**：配置指向不同服务端的多路 SSH 实例，顶栏状态栏一键自由切换；可为每路实例设置**别名**（最多 7 个中文或 15 个英文字母），顶栏优先显示别名而非地址，避免多路 IP 混淆；敏感信息仍加密存储。
- 🔑 **DSH Token 鉴权适配**：新版 DSH 服务端启用 token 鉴权后，在设置中为实例填入「DSH 访问 Token」（显隐切换、随实例切换回填），访问时自动拼接 `?token=` 换取会话 cookie；仅配置了 token 才拼接（旧版服务保持裸地址直连）；token 变更自动重载重新鉴权；401/403 显示专属提示引导填 Token。
- 🔀 **三服务模式（实例级：DSH 必选主模式 + Zcode / WorkBuddy 可选开关）**：每路实例可分别开启 **Zcode**（转发到远端 `127.0.0.1:8787` 的 **zcode-phone-server** 桥接服务，鉴权链与 DSH 一致）与 **WorkBuddy**（远端 `127.0.0.1:8790`），**DSH**（远端 `127.0.0.1:3080`）恒在。三模式的**远端端口与访问 Token 各自独立存储**（3080 / 8787 / 8790），隧道按当前模式取对应端口。顶栏模式切换入口按**可用模式数**自动变形：只开 DSH 时**不显示**（只有一个模式时不摆"自己切自己"的图标）、两个模式时一键翻转、三个模式时下拉直接选（当前模式打勾）。切换只改转发目标，SSH 会话原样保留、就地生效不断线；远端端口可按机器修改。详见下方 [Zcode 模式与 zcode-phone-server](#zcode-模式与-zcode-phone-server)。
- ⏱️ **可配置页面加载超时**：默认 60s、范围 30–180s，设置页滑块调整；大上下文会话历史加载较慢时可调大。
- 🔄 **自动 SSH 隧道**：基于 `dartssh2` 建立本地端口转发，无需 Root。
- ⚡ **隧道监督器与自愈（单一事实来源）**："重连几次、什么时候报错、要不要整条重建"全部收归 `TunnelService` 决策层，UI 只渲染 `TunnelState` 快照、不自行决策——消除旧实现里界面重试计数与隧道内部状态并发打架（表现为"一直提示连不上、手动重试也没用"）。故障先分类（DNS / 不可达 / 被拒 / 超时 / 认证 / 主机密钥 / 私钥 / 本地端口 / 远端无应答）：链路抖动走**指数退避 0.8s→封顶 60s、带抖动、永不放弃**，配置类错误当场提示去改设置。每 10s SSH keep-alive；每 15s 走**端到端探活**（探本地转发端口，半开/假死连接也能查出来），并区分「SSH 传输层已死」→ 重建 与「远端服务没起」→ 不白重建。本地端口被占时**自己破局**：端口占用绝大多数是自己人没释放干净，于是先回收本进程在用与遗留的监听再重试；仍不通就在**保留段 3090–3099** 里随机借一个端口把隧道跑起来（状态栏如实标注"临时借用保留段"，所有入口都取实际生效端口；设置页禁止把本地端口填进这个段，避免与临时端口互抢），连保留段都用满才停下来让用户换端口——端口占用这类"重试一万次也不会变好"的故障不再空转退避。
- 🩺 **连接诊断（事件流）**：隧道全程记录事件环形缓冲（400 条：建链 / 认证 / 转发 / 探活 / 重建 / 退避），入口 **设置 → 主机 → 连接诊断**（主界面横幅的「详情」也进这里）。真机挂 VPN、没有 adb 时，这是事后定位"到底在哪一步断的"的唯一入口。
- 🔁 **顶栏主动刷新与非阻塞提示**：顶栏连接状态图标即状态（绿=正常 / 橙=抖动或重连中 / 红=配置类失败 / 灰=未连），点一下立即端到端探活、探不通当场强制重建（旧版顶栏没有任何重连入口，假死只能杀 App）。链路不健康时**不弹红色全屏、不显示加载遮罩、不烧页面重试次数**，只在页面顶部挂一条非阻塞横幅，恢复健康后自动补载；WebView 一旦连上即**常驻**，网络闪断不再 dispose 整棵 WebView 导致 SPA 状态全丢、整站重载。
- 🔒 **前台服务后台保活**：隧道需要保持期间（**含重连过程中**，旧实现只在已连接时保活，后台一断就被摘掉唤醒锁、越断越连不上）启动 Android 前台服务（低优先级静默通知 + 唤醒锁），App 进入后台或关屏时进程与网络保持运行、SSH 保活持续发送，恢复前台**不再重连**；滑动清除任务后隧道随任务停止。
- 🚀 **隧道吞吐优化**：本地 fork 的 `dartssh2`（认证后 zlib 压缩 + 整包批量解密），双向透传不做应用层节流，显著提升大体积加载速度。
- 🧭 **WebView 加载 DSH Web UI**：`flutter_inappwebview`，loopback 访问，模型/设置等特权接口可用。
- 💾 **本地缓存加速**：WebView 遵循标准 HTTP 缓存头（服务端 `Cache-Control` 决定资源复用与回源，`no-store` 资源的更新可靠到达手机，修复长期加载旧页面）；主文档请求带 `no-cache`，保证 token→Set-Cookie 鉴权链不被缓存跳过；支持手动清缓存刷新。
- 🔍 **界面缩放**：双指缩放 + 顶栏/设置页 放大、缩小、重置；缩放比例**自动保存**，下次沿用。
- 🎛️ **对话区缩放控件开关**：对话区左侧的放大/缩小/重置浮动按钮默认隐藏，可在设置 → 界面设置中一键开启，避免遮挡内容。
- 📷 **图片直传（视觉工具入口）**：对话区左侧淡蓝色圆形发光相机按钮，一眼即可识别视觉能力；点击拍照/相册选图，自动压缩（≤4096px / 90% 质量）后直传 DSH 消息输入窗口附件槽，支持 png/jpeg/webp/gif；按钮可拖拽并**左右边缘吸附**，单手操作友好；默认开启，设置 → 界面设置可关。
- 🎙️ **语音输入（按住说话）**：对话区**右侧悬浮麦克风图标**（纯图标无底框，默认比月相按钮略高，可拖拽上下移动，空闲时缓慢呼吸提示可用），**长按**即按住说话——sherpa-onnx 流式 Zipformer 端侧识别（模型 ~160MB 首次使用断点续传下载，之后完全离线），实时回显转写、上滑取消、松手注入消息输入框（不自动发送）；浮层为**聆听声浪动效**（音量驱动，引擎就绪前静默等待、无多余提示）；按下时短促"嘀"声提示开始录音。可选**并入相机按钮**（设置 → 语音输入开关）：隐藏麦克风图标，相机按钮右下角叠加麦克风角标（随月相底色自动深浅反色），短按=相机、长按=按住说话。可选**识别增强**档位（beam search + 热词）：内置常用词 + 自定义中文热词优先识别（标准/增强两档均生效，切档自动重启识别）。
- 🌙 **真实月相天文模型**：相机入口按钮按你所在观测位置呈现真实月相（太阳/月球实际位置计算照明度与盘面朝向，含农历日）；观测位置支持默认北京 / 手动经纬度 / GPS 定位（失败自动回退）。
- 🌅 **日出日落联动**：按观测位置的日出日落时刻，白天相机按钮显示全亮（月相暂停），夜间恢复真实月相；本地天文计算无需联网，设置 → 界面设置可关（关闭则始终显示真实月相）。
- 🌦️ **天气动效**：按观测位置经纬度查询真实天气（Open-Meteo 免费数据源，免 API Key；以实测降水量校正雨雪判定，避免无降水误显），在相机按钮周边显示云/雨/雪/雾/雷动效——雨越大动效越强，动效正对相机按钮上方并随按钮拖拽移动、不遮挡对话内容；动效已做**渲染性能优化**（约 20fps 重绘 + 独立合成图层 + 低分配绘制路径），开启后界面依旧流畅；启动时查询一次、之后每小时刷新，设置 → 界面设置可关（默认开启）。
- 📤 **文件上传对话处理**：相机入口选择器新增「选择文件上传」——从手机本地选文件（浏览器/网盘等下载到手机的文件），经 SSH 隧道（SFTP）上传至服务器临时目录（自动探测 home 下 `dsh_phone_uploads/`），并把**服务器本地绝对路径**注入消息输入框；补充指令（如 `/home/u/dsh_phone_uploads/xxx.doc 请阅读后总结输出md`）发送后由云端模型处理，产物再经已有下载能力回传手机，形成"端侧上送 → 云端处理 → 结果下载"闭环；上传大小上限**默认 10M、可配置 1–30M**（设置 → 工具）。
- 📄 **成果查看器（WebView 主渲染 + 原生快速模式）**：点击对话中的成果直接打开预览。HTML / Markdown / CSV / JSON 交给**系统 WebView** 渲染（`loadData` + `baseUrl` 指向隧道 origin）——外链 CSS、字体、表格、报告里的相对路径截图、图表脚本全部可用；代码走原生语法高亮，带**行号 + 横向滚动 + 可选中复制**；CSV 渲染成真正的表格、JSON 自动美化。右上角可一键在「网页渲染 / 原生渲染」之间切换（超长文件用原生更稳）。**图片成果可直接预览**（双指缩放，不再只能下载），SVG 按矢量渲染；状态栏提供**另存为**。
- 🩺 **预览失败可自查**：查看失败不再只留一句红字——失败卡片显示**试过的云端路径/链接**（可选中、一键复制），按失败分类给下一步建议（不存在 / 是目录 / 无权限 / 超时 / SSH 通道耗尽 / 隧道未连 / 文件超大），链接可达时再给「用网页方式打开」兜底；顶栏只留三个高频图标（渲染切换、网页兜底、复制路径等收进 ⋯ 菜单），标题显示**文件名**且支持长按复制「文件名 + 路径 + 链接」，没有 adb 也能把现场说清楚。
- 💾 **编码自动检测**：通过 SFTP 读取云端文件，自动识别 UTF-8 / GBK（GB2312）/ ASCII，中文路径与内容不再乱码。
- 📦 **资源下载（断点续传 + 另存为）**：点击 apk / 压缩包等二进制成果进入下载页，显示进度与大小；支持**暂停 / 继续（断点续传）**、取消、失败重试；续传以已接收字节为准并在完成时校验总大小（截断会明确提示「下载不完整」而非谎报成功），同时最多下载 2 个（避免把远端 SSH 通道占满），已下载完成的任务再次点击**直接复用不重下**；下载完成通过系统文件选择器（SAF）**选择保存位置**。
- 🧩 **隐藏产物与相对路径解析**：DSH 产物 chips 被隐藏时，自动用可见产物的目录 + 文件名拼接并经 SSH 验证定位云端路径；`outputs/报告.md`、`build/app.apk` 这类**相对路径**同样走目录反查（一次 listdir 批量匹配 + 8 秒预算）。反查补全不成完整地址（绝对路径 / 盘符 / UNC / `~` / 完整 URL）的相对地址——如 `var-real\k40_lib.png`——**不再从家目录硬开后伪造「云端不存在该文件」**：点击整体放行，交给 WebView / DSH Web 自身处理；链接型图片则清空云端路径改由 WebView 按 URL 直显（复用同源登录态）。
- 🔔 **锁屏任务通知**：AI 智能体任务进行中 / 完成时推送系统通知（依赖前台服务保活，锁屏/熄屏可见，任务完成响铃 + 震动）。
- 📊 **主机监控（10 分钟趋势）**：每 10s 采集远程主机 CPU / 内存 / GPU 使用率 / GPU 温度，顶栏背景显示最近 10 分钟趋势曲线（紫色=GPU 使用率 · 黄色=CPU · 蓝色=内存 · 中国红=GPU 温度）；采集命令对 ARM / 精简 / 容器环境健壮（/proc/stat + /proc/meminfo），Windows 走 PowerShell 性能计数器。
- 🎯 **实例级"默认主机资源监控"**：每路实例可单独开启（默认关闭，全局仅允许一个实例开启）；开启后该实例成为全局监控目标，顶栏曲线始终显示它的主机数据（与当前连接实例无关），切换实例曲线不断。
- 🧪 **Unsloth Studio 远程加载**：顶栏设置旁新增 ⚗️ 图标，一键加载远程 Unsloth Studio（复用 WebView 能力）；支持缓存加载与缓存刷新；配置按实例独立——连接端口（默认 8888）、连接方式（HTTP 直连 / SSH 隧道）；登录页**自动登录**（配置登录密码后自动填写并提交，用户名固定 `unsloth`）；默认关闭、全局仅允许一个实例开启（同"默认主机资源监控"模式），顶栏图标始终打开启用实例的 Unsloth Studio。
- 🐙 **GitHub 仓库快捷访问**：全局开关（默认关闭，设置 → 外部访问），开启后顶栏设置旁新增 `</>` 图标，点击在应用内 WebView 打开 github.com；按 GitHub 自身的 HTTP 缓存策略加载（**不再"缓存优先"**——那样一旦命中就永远不上网，页面看着像卡住、怎么刷都不出新）+ 顶栏**强制刷新**绕过缓存重载 + **登录持久化**（Cookie / DOM Storage 保留登录态，网页登录一次长期有效）；加载失败时卡片显示**真正去访问的地址**（PAT 已剥离）并可一键复制，超时提示会引导检查 VPN/代理与镜像地址；支持 **PAT 令牌免登录**——GitHub 页面顶栏钥匙图标填入 Fine-grained Personal Access Token（勾选 contents: read 即可），存安全存储并自动以 `x-access-token` 前缀重载进入登录态，清空令牌则回落网页登录；访问地址可覆盖（兼容 GitHub Enterprise）。
- ⚡ **设置自动保存**：表单编辑停止即自动落盘（无右上角"保存"按钮），返回设置页自动重连应用最新配置；实例级监控开关切换即生效。
- 🖥️ **全屏边缘到边缘**：顶栏延伸到系统状态栏区域，最大化显示面积。
- 🌗 **主题自适应**：跟随系统深色 / 浅色模式，背景与状态栏图标自动切换。
- ⚙️ **设置管理**：修改地址 / 用户名 / 认证、实例服务模式（DSH / Zcode / WorkBuddy）与各模式远端服务端口、**连接诊断**入口、清空缓存、缩放控制、对话区缩放控件 / 相机入口 / 语音输入入口（含并入相机开关）开关、识别增强档位与自定义热词、天气动效开关、日出日落联动开关、月相观测位置、GitHub 仓库快捷访问开关（PAT 令牌 / 地址覆盖）、刷新缓存。
- ℹ️ **关于**：显示版本、项目原理、开源地址，可直接跳转 GitHub / README。
- 🔒 **敏感信息加密**：密码 / 私钥存于 Android Keystore（`flutter_secure_storage`）。

## 主机端（服务端）SSH 支持

DSH-Phone 通过 SSH 隧道接入主机端，因此主机端需要能接受 SSH 连接：

- **Linux 主机**：原生支持 SSH（OpenSSH 服务端通常已内置或 `apt install openssh-server` 即可），开箱即用，无需额外安装。
- **Windows 主机**：建议下载安装 **OpenSSH 作为服务端**（Windows 设置 → 可选功能 → 添加"OpenSSH 服务器"，或 `winget install Microsoft.OpenSSH.Beta`），并确认 SSH 服务已启动、防火墙放行 22 端口，即可配合端侧 DSH-Phone 的 SSH 隧道建立与使用。

> 主机端 DSH 默认监听 `127.0.0.1:3080`，仅 loopback 访问；DSH-Phone 通过 SSH 隧道把手机本机端口转发到主机端，使 WebView 以 loopback 身份访问，从而获得完整功能。

## Zcode 模式与 zcode-phone-server

Zcode 模式的对端是独立仓库 [zcode-phone-server](https://github.com/liangjianzeng/zcode-phone-server)（嵌套在 DSH-Phone 工作区下的桥接服务，默认远端端口 **8787**）：它在电脑上以 stdio 驱动 ZCode 桌面引擎（`zcode.cjs` app-server），封装成 token 鉴权的 HTTP/SSE 服务，并自带一套移动优先的聊天 Web 页面。

**为什么必须有它**——DSH-Phone 的 Zcode 模式没有它就无服务可连：

1. **引擎没有可访问的入口**：ZCode 引擎（app-server）是桌面端内的 stdio 进程，官方不提供任何可直接访问的 web/移动端服务；手机无法直连。
2. **协议无法由浏览器直接说**：stdio 上的 ND-JSON 帧强约束（strict schema、必须先 `session/subscribe` 才有事件、账号授权要主动推送、引擎反向请求必须应答），这些只能在本地桥进程里完成。
3. **手机场景需要引擎没有的能力**：token 鉴权、断线重放（SSE 重放环 + delta 合帧）、运行中排队补发、429 限流自动重试（余额类错误识别不重试）、权限/提问转发手机人工、桌面任务索引同步（共享 sqlite 对账）、移动优先聊天页（事件/轮询双通道跟随、部件通道唯一事实来源、主题、回合结束线、复制分享）。
4. **与桌面共存而非替代**：共享桌面 ZCode 的凭据（免重新登录）与会话库——手机和桌面看到同一批会话，可互相旁观任务进度；桌面跑的任务手机能实时跟看。

工作方式：SSH 隧道把手机本地端口转发到电脑 `127.0.0.1:8787`，WebView 加载 `http://127.0.0.1:<localPort>/?token=<token>`；App 端 JS 桥与页面靠 DOM 约定协作（运行哨兵词、批准/拒绝按钮文案、成果 chip、composer 注入点），DSH/Zcode 两个模式共用同一套桥脚本，App 侧几乎零改动。

## 快速开始

### 构建 APK

推荐用仓库自带的一键脚本（先自检环境，再构建）：

```bash
tool/build_apk.sh                # release APK（默认只 AOT arm64）
tool/build_apk.sh --check        # 只自检：SDK / JDK 17 / gen_snapshot / 签名是否齐
tool/build_apk.sh --debug        # debug 包（JIT，不需要 AOT 快照生成器）
```

等价的手动命令：

```bash
flutter pub get
dart run flutter_launcher_icons        # 从 icon/logo.png 生成启动图标
flutter build apk --release --target-platform=android-arm64
```

产物：`build/app/outputs/flutter-apk/app-release.apk`（发版时上传 GitHub Releases，仓库不提交 APK 二进制）

打包环境按平台见 [BUILD.md](BUILD.md)（[Windows](BUILD.windows.md) / [Linux、macOS、CI](BUILD.linux.md)），两条通用注意：

- **release 签名**：需要 `android/key.properties` + `key.jks`（不入库）。缺失时 `build.gradle` 会**静默回退 debug 签名**——能装机自测，但不能覆盖安装已发布的正式版，也不要拿去发版。
- **aarch64 Linux 打包机**（ARM 服务器 / Jetson / DGX 等）：Google 不发 linux_arm64 的 aapt2 / NDK clang，Flutter 也不发 arm64 Linux 主机的 Android AOT `gen_snapshot`，需一次性安装 amd64 多架构运行库与 FEX 模拟器，再用 `tool/build_apk.sh --fix-artifacts` 补齐官方产物（自动包一层 FEX 包装，因为 qemu-user 跑 `gen_snapshot` 会自身崩溃）。清单与报错对照表见 [BUILD.linux.md](BUILD.linux.md)。

### 使用

1. 首次打开 → 配置 SSH 地址（如 `100.81.83.59`）、用户名（如 `jianzengliang`）、认证方式与本地端口（默认 `3081`）；最多可配置 3 路实例。
2. 保存并连接，隧道建立后自动加载 `http://127.0.0.1:3081` 的 DSH Web UI。若服务端启用了 token 鉴权（访问提示 `dsh web authentication required`），先在设置对应实例填入 DSH 启动时打印的 `?token=` 值。
3. 顶栏：实例切换器（点当前实例标签弹菜单换实例，别名过长自动省略）+ 连接状态（点一下 = 立即探活/重连）+ 模式切换（仅当该实例开了 Zcode 或 WorkBuddy 时出现）+ Unsloth Studio 入口 + GitHub 入口（两者按全局开关显示）+ 设置入口（**始终钉在最右**，图标再多也不会被挤出屏幕，其余图标过宽时横向滚动）。设置页含 SSH 配置、DSH 访问 Token、服务模式与远端端口、**连接诊断**、Unsloth Studio 配置、GitHub 仓库快捷访问开关（PAT 令牌可在 GitHub 页面内直接填写）、加载超时、界面开关（缩放控件 / 相机入口 / 语音输入入口 / 天气动效 / 日出日落联动）、月相观测位置、上传大小上限、关于信息。

> 说明：远程 DSH 默认只监听 `127.0.0.1:3080`，且配置类接口（如 `settings.describe`）被设计为仅 loopback 访问。DSH-Phone 通过 SSH 隧道把手机本机端口转发到远程，使 WebView 以 loopback 身份访问，从而获得完整功能。
>
> 提示：隧道吞吐受运营商 QoS 影响——**跨运营商时 UDP 可能被限速/丢包**，导致加载超时；同一运营商下通常可达数 MB/s 且不丢包。遇到慢/超时可尝试切换网络或调大加载超时。

## 依赖

| 包 | 用途 |
|----|------|
| `dartssh2`（本地 fork，`third_party/`） | 纯 Dart SSH 客户端：认证 + 本地端口转发 + 保活 + zlib 压缩 / 批量解密优化 |
| `flutter_inappwebview` | WebView、本地缓存控制、缩放、JS 成果识别桥 |
| `flutter_secure_storage` | 密码 / 私钥加密存储 |
| `shared_preferences` | 非敏感配置持久化（含缩放比例 / 多实例 / 缩放控件开关） |
| `url_launcher` | 打开 GitHub / README 链接 |
| `flutter_markdown` | 成果查看器：Markdown 原生渲染（跟随主题） |
| `flutter_highlight` + `highlight` | 成果查看器：代码语法高亮（深浅色主题） |
| `flutter_widget_from_html_core` | 成果查看器：HTML 原生渲染（快速模式） |
| `markdown` | 成果查看器：Markdown → HTML（供系统 WebView 主渲染，含表格等 GitHub 扩展） |
| `charset` | 文件编码自动检测（UTF-8 / GBK / ASCII） |
| `file_picker` | 下载 / 另存为：系统文件选择器（SAF）保存位置 |
| `path_provider` | 下载临时目录 |
| `flutter_foreground_task`（官方包 ^9.2.2） | 前台服务后台保活（隧道连接期间保持进程/网络，避免后台断线重连；2026-10 弃本地 fork 回归官方） |
| `sherpa_onnx` + `record` | 端侧流式语音识别（sherpa-onnx 流式 Zipformer 中文模型 CPU 推理）+ 16kHz PCM 录音流 |
| `background_downloader` | ASR 中文模型下载（~160MB 断点续传，hf-mirror 主源 + huggingface 兜底） |
| `geolocator` | 月相观测位置定位获取（GPS，失败自动回退） |
| `image_picker` | 相机/相册选图直传 DSH 附件槽 |
| `receive_sharing_intent` | 系统分享入口（其它 App 分享图片/文本拉起注入） |
| `flutter_local_notifications` | 锁屏任务通知（任务进行中/完成） |
| `lunar` | 农历日计算（月相按钮提示展示） |
| `permission_handler` | 麦克风运行时权限申请 |
| `package_info_plus` | 「关于」运行时读取构建版本号（单一来源 pubspec） |

## 目录结构

```
lib/
├── main.dart                 # 应用入口：主题/全屏、首次启动判断
├── config.dart               # SSH 配置模型 + 持久化（最多 3 路实例 / 加载超时 / 上传大小上限 / DSH 访问 Token / 旧配置迁移）
├── tunnel_service.dart       # SSH 隧道监督器（唯一事实来源：建链 / 转发 / 保活 / 端到端探活 / 退避重建 / SFTP 读写 / 主机密钥 TOFU）
├── tunnel_policy.dart        # 隧道决策层（纯 Dart 零依赖：失败分类 / 指数退避 / 四级提示分级）
├── tunnel_diagnostics.dart   # 隧道事件观测层（环形缓冲 400 条，事后定位断连原因）
├── tunnel_diagnostics_screen.dart # 连接诊断页（事件流回放，入口：设置 → 主机 / 横幅「详情」）
├── setup_screen.dart         # 设置 / 首次引导页（实例编辑 / 服务模式与端口 / 超时 / 上传大小上限 / 界面控制 / 连接诊断入口 / 关于）
├── webview_screen.dart       # WebView 主界面（顶栏与模式切换 / 实例切换 / 非阻塞链路横幅 / 缓存 / 缩放 / 成果识别桥 / 文件上传注入 / 路由）
├── webview_bridges.dart      # WebView 注入的 JS 桥脚本常量（成果点击 / 任务状态 / 图片直传 / 文本注入）
├── host_monitor.dart         # 主机监控（10 分钟趋势采样 / 环形缓冲 / 趋势绘制）
├── artifact_recognizer.dart  # 成果类型识别（markdown/html/代码/文件/资源）
├── artifact_viewer_screen.dart # 成果查看器（WebView 主渲染 / 原生快速模式 + 图片预览 + 另存为）
├── artifact_render_html.dart  # 成果 → HTML 文档构造（md 转换 / CSV 表格 / JSON 美化 / 样式）
├── download_manager.dart     # 会话级下载管理（断点续传 / 暂停 / 取消）
├── download_screen.dart      # 资源下载页（进度 / 暂停继续 / 另存为）
├── unsloth_screen.dart       # Unsloth Studio 页面（独立 WebView / 缓存刷新 / 自动登录）
├── github_screen.dart        # GitHub 仓库快捷访问页（独立 WebView / PAT 令牌对话框 / x-access-token 自动认证 / 登录持久化）
├── asr/asr_engine.dart           # 语音识别引擎抽象（StreamingAsrEngine 接口）
├── asr/sherpa_streaming_asr.dart # sherpa-onnx 流式中文识别封装（录音→PCM→实时 partial）
├── asr/asr_model_manager.dart    # 中文模型管理（~160MB 断点续传下载 / 就绪校验）
├── asr/hold_to_talk.dart         # 按住说话会话（浮层回显 / 上滑取消 / 下载引导）
├── moon_astronomy.dart       # 真实月球观测计算（Meeus 算法：相位/照明度/盘面朝向）
├── moon_location.dart        # 观测位置解析（默认北京 / 手动经纬度 / GPS）
├── moon_painter.dart         # 月相盘面 CustomPainter（明暗界线椭圆画法）
├── sun_times.dart            # 日出日落计算（NOAA 公式，含极昼/极夜边界）
├── weather_service.dart      # 天气查询（Open-Meteo，WMO 码映射，每小时刷新）
├── weather_effects.dart      # 相机按钮周边天气动效（云/雨/雪/雾/雷）
├── task_notifier.dart        # AI 任务进行中/完成系统通知（锁屏可见）
└── foreground_service.dart   # 前台服务保活封装（隧道连接期间后台保持进程/网络）
third_party/dartssh2/                 # 本地 fork 的 dartssh2（吞吐优化 + SFTP 会话释放 + 半开连接/通道泄漏等 5 处本地加固，同步上游时须保留）
plugin/                               # 自研 DSH 插件的唯一源码存放处（主机 node_modules 里只是部署副本）：dsh-device-manager（adb 设备管理，App 面板与 Web 顶栏共用）/ web-search-localxng / web-search-searxng；install/ 存 profile 注册块、tools/pack.mjs 打安装包到 dist/；维护与部署步骤见 plugin/README.md
tool/build_apk.sh                     # 打包机一键脚本（环境自检 / 补齐 aarch64 主机的官方 AOT 产物 / 构建）
tool/check_bridges_js.mjs             # 注入式 JS 桥校验（假 DOM 跑点击分发；桥脚本写在 Dart 字符串里，analyze/test 看不见其内部）
test/                                 # 单元测试 166 例（隧道失败分类与退避 / 热词校正 / 成果识别与渲染 / 设备面板扫描回归 / 查看器布局回归 / 本地端口绑定阶梯 / 日出日落 …）；CI 跑 analyze + test + JS 桥校验
```

## 版本记录

- **v0.2.9（build 25）**：**点击顶栏 logo 弹出资源监控仪表盘**——顶栏趋势曲线此前"只能看出大概"，现在点击 logo/标题区域弹出底部仪表盘：① **四张最新值详情卡**（CPU / 内存 / GPU 使用率 / GPU 温度），内存额外显示实际 GB（已用/总量物理内存口径，如 72.1/121.6 GB），与百分比曲线解耦——曲线仍按百分比绘制、数值显示实际 GB；② **带刻度曲线**：0–100% 纵轴网格 + -10min→现在横轴时间刻度，GPU 温度按 0–100℃ 与百分比**同刻度**呈现，缺数据断口不连线、窗口外点不画、最新有效点实心圆点强调；③ **采集链路扩展**：`HostSample` 新增 `memUsedGb/memTotalGb` 与采样时刻 `at`（Linux 走 /proc/meminfo 同一次 awk 顺带输出 GB，Windows 走 Win32_OperatingSystem 物理内存口径），横轴按真实时刻定位、采集断档如实呈现；`kHostMetrics` 提取为顶栏与仪表盘共用定义（颜色/序列一致）。新增仪表盘测试 6 例（断口/超温裁剪/窗口外/空态等），单元测试 191 → **197 例**，`flutter analyze` 干净；K90 真机验证通过（监控实例 DgxSpark，21 采样点四曲线落位正确）。
- **v0.2.8（build 24）**：**冷启动 401 补全——「杀进程才能恢复」退出历史舞台**。v0.2.7 只修了「运行中漂移」，冷启动这一路照样漏：新进程启动时配置端口还被**还没退干净的上一代自己**占着（真机 logcat 实测再等一秒就还回来），此前却提前放弃 → 借随机端口 → 那颗按端口签名的登录 cookie 作废；且新进程的「上次成功鉴权端口」是内存态、冷启动为 null，主文档 401 之后既不知道该搬回哪个端口、又只会劝用户重填一个填了也没用的 Token，而界面上连鉴权卡都没弹（主文档 401 未必回调 `onReceivedHttpError`，命中缓存/错误页复用/部分 ROM 实现都漏）。四层修复：① **LocalPortBinder 第 2.5 步「等正在死的自己」**——配置端口绑不上时先回收自家残骸 listener + holdoff 400ms×3 轮再下台阶，抢回来就一个随机端口都不烧，第三方永久占用只多花 ~1.2s；② **cookie 名反查该搬回哪个端口**——cookie 名 = `dsh-auth-<sha256(authority)>`，jar 里那颗 cookie 的**名字**就是「活会话签在哪个端口」这份跨进程、跨重启都不丢的证据，401 时拿它与候选端口比对 → `rebindLocalPort` 搬回去，不需要任何内存状态、不需要用户填 Token（`lib/dsh_cookie.dart` 纯计算 + 9 例单测，候选必须含配置端口）；③ **认正文兜底**——`onLoadStop` 后读 `document.body.innerText`，命中「dsh web authentication required」就按 401 处理并撤回被误记成「成功鉴权」的那个端口（`onReceivedHttpError` 不能单独信）；④ **搬失败不锁死这条路**——`_portRestoreTriedFor` 只在搬成功时留痕，用户关掉占用者再点重试即可，`rebindLocalPort` 目标端口同样加「回收 + 400ms×3 再试」。单元测试 166 → **177 例**（cookie 9 + holdoff 2），`flutter analyze` 干净。
- **v0.2.7（build 23）**：**「从后台返回前台必报鉴权未通过、只有杀进程才好」根因修复**——真凶是 **DSH 登录 cookie 按端口签发**：cookie 名 = `dsh-auth-<sha256("127.0.0.1:<本地端口>")>`，而浏览器发 cookie **不看端口**。隧道每重建一次就从保留池随机借一个本地端口，那颗 30 天 cookie 当场查不到，只能退回 URL 上的 `?token=` 重签；而 token 由 DSH **进程启动时**生成、不落盘（只在 `dsh web` 那一行打印），服务器重启过一次，App 里存的就永久对不上 → 主文档 401「dsh web authentication required」，拿同一个废 token 重试一万次也不会变好，只有杀掉进程把原端口腾回来（旧 cookie 名字重新对得上）才恢复。三层修复：① **黏性本地端口**——绑定阶梯由「配置端口 → 随机池」变成「配置端口 → **上次实际生效端口** → 随机池」，实际端口按实例落盘 `tunnel.stickyLocalPort.<index>`，端口不再每重建一次漂一次；② **401 自愈**——`TunnelService.rebindLocalPort()`：主文档 401 且端口确实漂了，就把本地入口原地搬回上次成功鉴权的端口（不动 SSH 会话、拆掉旧入口的 keep-alive），等于自动完成用户手动杀进程那一下；③ **鉴权账本与文案**——`_lastAuthorizedPort` 只在主文档干净落地时记录（401 的鉴权失败页**同样触发** `onLoadStop`，必须用主文档 HTTP 错误标志排除，否则自愈会搬错端口），并区分「端口漂移」与「Token 真失效」：前者把「重启应用（找回原端口）」摆成推荐动作，后者才要求重填 Token 并写明去哪拿（`dsh web` 输出的 `?token=`）。另补冷启动漏网：`initialUrlRequest` 此前**没带** `Cache-Control: no-cache`，主文档命中缓存会整段跳过 `token → 303 → Set-Cookie` 鉴权链。对照复现脚本 `tool/dsh_cookie_port_scoping.mjs`（一条命令复现截图那句 401），`test/local_port_binder_test.dart` 新增黏性端口 5 例（真 ServerSocket）。
- **v0.2.6（build 22）**：**设备面板可读性**——原生面板设备列表最多铺 3 行、其余滚动（面板高度按内容收缩，不再固定占掉大半屏；行高实测，首帧未量到时用估算值兜底）；DSH Web 顶栏面板由半透明菜单底色改为**实底 + 同色叠加**（此前对话正文透出，adb 列表读不清），底栏拆成「控件行 / 输入行 / 动作行」，长模板名不再把按钮挤到第三行；插件版本同步 `@local/dsh-device-manager` 0.1.5。
- **v0.2.5（build 21）**：原生设备面板底部「模板 / 调试目标」重叠修复——`DropdownButtonFormField` 未开 `isExpanded` 时按内容宽度绘制，长模板名溢出到输入框上；同时把用户自定义插件的**唯一源码**收进仓库 `plugin/`（设备管理 + 两个搜索），配 `plugin/tools/pack.mjs` 出包、`plugin/install/` 存注册块、`plugin/README.md` 记两台主机的部署与激活步骤。
- **v0.2.4（build 20）**：**设备管理扫描链路修复**——原生面板保留持续可用的扫描入口，正确消费主机返回的 `snapshot`，扫描完成后即时解除忙碌状态；启动只读刷新不再冒充全量扫描，客户端超时也与主机 60 秒看门狗对齐。
- **v0.2.3（build 19）**：**成果预览与下载重做 + 本地端口占用自愈 + CI 门禁复活 + 发版链路修复**——
  - **成果查看器重做**：HTML / Markdown / CSV / JSON 交给系统 WebView 主渲染（外链 CSS、字体、表格、报告里的相对路径截图、图表脚本全部可用），代码走原生语法高亮并带**行号 + 横向滚动 + 可选中复制**，CSV 渲染成真表格、JSON 自动美化，右上角一键切换「网页渲染 ⇄ 原生渲染」（超长文件用原生更稳）；**图片成果可直接预览**（双指缩放、SVG 按矢量渲染），此前只能下载。
  - **预览失败可自查**：失败卡片显示**试过的云端路径/链接**（可选中、一键复制），按失败分类给下一步建议（不存在 / 是目录 / 无权限 / 超时 / SSH 通道耗尽 / 隧道未连 / 文件超大），链接可达时再给「用网页方式打开」兜底；顶栏改为 3 个高频图标 + ⋯ 菜单，标题显示**文件名**（真机曾被 6 个图标挤成"文…"）并支持长按复制「文件名 + 路径 + 链接」。
  - **下载不再谎报成功**：完成时校验总字节数（截断明确提示「下载不完整 x/y 字节」）、0 字节单独提示、断点续传以**已接收字节**为准、并发上限 2（避免占满远端 sshd 通道）、已完成任务再次点击直接复用；根因级修复——**上传目录创建泄漏 SSH 通道**，累积到 `MaxSessions=10` 后所有预览与下载成片失败。
  - **本地端口占用自愈**：端口占用绝大多数是**自己没释放**（`_server` 置空但 `close()` 未完成，端口挂在无人认领的 `ServerSocket` 上），新增登记表并在绑定失败时先回收自家残骸；仍不通则在**保留段 3090–3099** 随机借一个端口把隧道跑起来（状态栏标注"临时借用保留段"，设置页禁止填该段），连保留段都用满才停下来让用户换端口——这类"重试一万次也不会变好"的故障不再空转退避。
  - **稳定性加固**：SFTP 只读会话全部加超时与主动 abort（半开链路不再让预览/下载永久转圈），隧道拆除时统一收尾在途会话；WebView 载荷超限自动降级原生渲染避免白屏；0 字节 / 加载失败 / loader 同步抛异常分别给正确状态。
  - **质量门禁复活**：CI 已连红两周无人察觉（匿名取日志是 403）——修掉 workflow 只在 branches 触发、`flutter analyze` **默认把 info 当致命**、vendored fork 的 deprecation 拖死主门禁三条故障；门禁逻辑收敛进 `tool/ci_gate.sh`（CI 与本地跑同一份），失败原因写成 `::error::` 注解；注入式 JS 桥纳入 CI 校验（17 项）；补 dartssh2 在新 SDK 下的编译修复。单元测试 102 → **117 例**。
  - **发版链路修复与交付规范**：Releases 里 v0.2.0 那个 173 MB 是缺证书时的 debug 签名产物（`on.push` 漏写 `tags` 导致 tag push 从不触发 workflow）——现在 `tags: ['v*']` 触发、缺 Secrets **直接失败而不发假 release**、上传前比对签名指纹、asset 改名 `app-release-v<版本>.apk`；README 增加最新正式版下载链接，`tool/build_apk.sh` 结尾自动打印交付信息（绝对地址 / 大小 / sha256 / 签名 / 对应提交）与发版两件待办。
- **v0.2.2（build 18）**：**GitHub 仓库快捷访问 + ASR 全离主线程 + APK 瘦身 76%**——
  - **GitHub 仓库快捷访问**：全局开关默认关闭（设置 → 外部访问），开启后顶栏设置旁出现 `</>` 图标，应用内 WebView 打开 github.com；本地缓存优先加载、Cookie/DOM Storage 登录持久化（网页登录一次长期有效）；**PAT 令牌免登录**——GitHub 页面顶栏钥匙图标直接填入 Fine-grained Personal Access Token（勾选 contents: read 只读即可），存 `flutter_secure_storage`，保存后自动以 `x-access-token:` 前缀重载认证进入登录态，清空令牌回落网页登录；访问地址可覆盖（兼容 GitHub Enterprise）。
  - **语音/识别全离主线程**：ASR 识别整体迁移 **worker isolate**（解码不再占用 UI 线程）+ 浮层加载态；**热词真正生效**（修复 modeling_unit 缺省导致编码失败），词表外生僻字走**同音后校正**；松手后保留 **1 秒收声缓冲**避免尾字截断；修复语音松手后未自动发送（发送按钮误匹配正文 todoBar——改 id/aria 优先、仅匹配真实按钮，页面 async send 自动重试一次）。
  - **回前台自愈**：后台断连后回到前台自动恢复——WebView 健康检查 + SSH 隧道探活 + 自动重连重载，无需手动刷新。
  - **APK 瘦身 92.8MB → 22.3MB（-76%）**：NDK 仅打包 arm64-v8a（弃 32 位兼容库 -37.9MB；老机型可 `--split-per-abi` 出双包）；原生库压缩存储（`.so` 解压态 47.4MB → 包内 18.8MB，安装时解包、运行性能不变）；剔除安卓永不加载的 Web 专用资产（-4.2MB）。
  - **交互细节**：相机按钮默认位置上移约 1cm，拖动**松手持久化**位置（纵向比例 + 吸附侧），下次进入沿用；实例切换器去掉序号前缀仅显示实例名，节省顶栏空间。
- **v0.2.1（build 17）**：**DSH ⇄ Zcode 双服务模式 + 语音/相机/天气体验与稳定性**——
  - **实例级服务模式（DSH/Zcode）**：每路实例可选服务模式，隧道转发目标随模式切换（DSH→远端 3080 / Zcode→远端 8080 用户级单端口 web 服务，鉴权链与 DSH 一致，token 必填提示）；Zcode 远端服务端口可按机器配置；顶栏图标**一键切换模式**，就地更新转发目标不断线；修复改端口/模式后配置对比漏比不重连、热切换后 token 无效（转发连接未销毁、主文档命中旧缓存跳过鉴权链）等系列问题。
  - **语音并入相机 + 识别增强**：设置可将语音输入并入相机按钮（隐藏麦克风，相机右下角叠加麦克风角标随月相底色自动反色，短按拍照/长按说话）；相机按钮支持左右边缘吸附；新增**识别增强**档位（beam search + 热词），内置 + 自定义中文热词**两档均生效**并对热词做归一化（忽略标点空白分隔）；按下录音有短促提示音；麦克风空闲缓慢呼吸。
  - **聆听体验**：语音浮层由"气泡+准备中"重构为**聆听声浪动效**（音量驱动声波扩散、底部聆听标识；引擎就绪前静默等待，不再闪现"准备中"）；键盘弹出顶起页面时相机/天气/缩放等悬浮控件**原位跟随**不脱节。
  - **启动与性能**：ASR 启动预热移到**首帧后 + 后台 isolate 预读模型到页缓存**（不占主线程、无启动黑屏）；天气动效重绘量化至约 20fps + `RepaintBoundary` 独立图层 + 云/闪电去 Path 直接绘制，开启特效不再拖慢界面；天气码映射以实测降水量校正（无降水不再误显雨/雪/雷）；动效正对相机按钮正上方。
  - **WebView 缓存策略**：`CACHE_ELSE_NETWORK` → `LOAD_DEFAULT`（尊重服务端 HTTP 缓存头，`no-store` 更新可靠到达手机，修复长期加载旧页面）；主文档加载带 `Cache-Control: no-cache` 保证鉴权链不被跳过；子资源（图片/字体）错误不再误判为整页加载失败。
- **v0.2.0（build 16）**：**语音输入重构为端侧流式 ASR（长按月相按钮按住说话）**——
  - **引擎换 sherpa-onnx 流式 Zipformer**（`streaming-zipformer-zh-int8-2025-06-30`，~160MB，真流式 chunk 解码，边说边出字）：纯端侧 CPU 推理、不依赖 ROM 识别服务、识别质量机型间一致；旧系统识别方案（`speech_to_text`）整链路移除（小米系 ROM 权限问题一用即崩，无法兜底）。
  - **模型不打包进 APK**：首次长按弹下载引导，`background_downloader` 按文件断点续传（hf-mirror 主源 + huggingface 兜底，杀 App/断网后重进续传不重来）；四个模型文件齐全且引擎试加载通过才启用入口，失败回落提示。
  - **交互**：长按相机月相按钮**按住说话**——浮层实时回显 partial 文本（endpoint 静音自动断句），上滑取消，松手终稿经 composer 桥注入消息输入框（不自动发送，可再编辑）。首次按下先出「准备中」，引擎加载（~4s，进程内缓存）后自动进入实时识别。
  - **工程**：新增 `lib/asr/`（引擎抽象 / sherpa 封装 / 模型管理 / 按住说话会话）；Kotlin 1.8.22→1.9.22（background_downloader 8.x 依赖 kotlinx-serialization）；release 仅 arm64（APK ~132MB）。已知短板：流式输出无标点、数字为汉字格式。
- **v0.1.9（build 15）**：**文件上传对话处理**——相机入口选择器新增「选择文件上传」：从手机本地选文件（浏览器/网盘等下载到手机的文件），经 SSH 隧道（SFTP）上传至服务器临时目录（自动探测 home 下 `dsh_phone_uploads/`，Linux/Windows 兼容），并把**服务器本地绝对路径**注入消息输入框；补充指令（如 `/home/u/dsh_phone_uploads/xxx.doc 请阅读后总结输出md`）发送后由云端模型处理，产物再经已有下载能力回传手机，形成"端侧上送 → 云端处理 → 结果下载"闭环；上传大小上限**默认 10M、可配置 1–30M**（设置 → 工具）；新增 `composerBridgeJs` 文本注入桥（textarea/contenteditable 多策略）。**版本号单一来源化**：`pubspec.yaml` 作为唯一版本来源（构建 versionName/versionCode），「关于」经 `package_info_plus` 运行时读取构建产物（`v0.1.9 (build 15)`），消除多处手工同步遗漏。
- **v0.1.8（build 14）**：**Unsloth Studio 远程加载**——顶栏设置旁新增 ⚗️ 图标，独立 WebView 页面加载远程 Unsloth Studio；缓存加载 + 缓存刷新（清缓存重载）；配置按实例独立：连接端口（默认 8888）、连接方式（HTTP 直连默认 / SSH 隧道）；登录页自动登录（配置登录密码后自动填写提交，用户名固定 `unsloth`，失败提示检查密码）；默认关闭、全局仅允许一个实例开启（同"默认主机资源监控"模式），顶栏图标始终打开启用实例的 Unsloth Studio；SSH 隧道模式使用独立会话，不依赖当前连接实例；修复自动登录后首页子资源错误误报"无法加载"（仅主框架错误视为致命）。**DSH Token 鉴权适配**——设置页新增「DSH 访问 Token」（可选，显隐切换、随实例切换回填，存 secure storage）；访问仅在有 token 时拼接 `?token=`（旧版服务保持裸地址），token 变化触发重载换取会话 cookie；401/403 显示专属提示引导填 Token（修复 onReceivedHttpError 回调参数类型错误）。
- **v0.1.7（build 13）**：**真实月相天文模型 + 锁屏任务通知**——相机入口按钮呈现真实观测月相（太阳/月球实际位置计算照明度与盘面朝向，含农历日）；观测位置设置（默认北京 / 手动经纬度 / GPS 定位，失败自动回退）；AI 智能体任务进行中/完成时发系统通知（锁屏可见）。
- **v0.1.6（build 12）**：**图片直传（视觉工具入口）**——对话区左侧淡蓝色圆形发光相机按钮（浅蓝圆底 + 蓝色描边 + 双层柔光，突出视觉模型能力）；拍照/相册选图后自动压缩直传 DSH 消息输入窗口附件槽（png/jpeg/webp/gif，非支持格式友好提示）；相机入口可在设置 → 界面设置中开关（默认开启）。
- **v0.1.5（build 11）**：**主机监控完善**——实例级"默认主机资源监控"（每路实例可单独开启、全局仅一个，独立采集隧道，切换实例曲线不断）；**GPU 温度**（中国红曲线）；采集命令健壮化（Linux 用 /proc/stat + /proc/meminfo，ARM/精简/容器兼容；修复 dartssh2 经 bash 执行时 `sh -c` 包装导致的引号嵌套 EOF；Windows PowerShell 变量 `$` 转义）；监控曲线步长修复（10 分钟固定步长、最新点右对齐）；**设置自动保存**（去掉右上角"保存"按钮，表单编辑停止即落盘，返回自动重连生效）。
- **v0.1.4（build 9/10）**：代码质量与隐患修复——设置保存后强制重连（配置立即生效）、下载取消"死任务"修复与断点续传并发守卫、下载任务内存释放、connect/disconnect 竞态守卫、secure storage 读取兜底与敏感项删除同步、重连 off-by-one、print→debugPrint、JS 桥 fetch 大小/超时限制与敏感数据清理、端口范围校验、资源下载链接型 APK 路径反查与失败自动重试、主机监控窗口 1 小时 → 10 分钟。
- **v0.1.3**：成果原生查看器（Markdown / HTML / 代码高亮 / 文本，编码自动检测，另存为）；资源下载（进度、暂停/断点续传、取消、失败重试、SAF 另存为）；对话区缩放控件开关（默认隐藏）；隐藏产物路径自动解析；SFTP 读取解决中文路径/内容乱码。后续补丁（build 6）：**前台服务后台保活**（隧道连接期间启动低优先级静默通知前台服务 + 唤醒锁，App 后台/关屏时 SSH 保活持续发送，恢复前台不再重连；滑动清除任务随任务停止）；**SFTP 会话释放**（每次文件操作关闭底层 SSH 通道，避免 OpenSSH 会话泄漏）；前后台生命周期诊断日志。
- **v0.1.2**：实例别名（最多 7 个中文 / 15 个英文字母，顶栏优先显示别名而非地址）；首次连接异常静默直接重连、连续异常才提示；修复 Windows 构建（AGP 8.2.1 / minSdk 23 / 禁用 jetifier）。
- **v0.1.1**：多连接实例（最多 3 路）与顶栏切换、可配置页面加载超时、本地 `dartssh2` fork 吞吐优化（zlib 压缩 + 批量解密）、去掉隧道节流、断线重连递增退避 + 上限、release 签名。
- **v0.1.0**：首个发布版。SSH 隧道访问 DSH Web UI，含缩放、全屏、主题自适应、关于页。

## License

[MIT](LICENSE)
