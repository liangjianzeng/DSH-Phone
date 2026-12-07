# 项目记忆 (Project Memory)

本文件供后续会话在开头快速读取，避免重复踩已知坑、重复排查。

---

## 🔴 红线禁令：禁止卸载 (2026-10-03 记录)

- **未经用户明确允许，禁止 `uninstall` / 卸载任何应用，禁止删除用户数据。**
- 推送一律使用**覆盖安装**：`adb install -r <apk>`。
- 若签名不一致导致覆盖失败：先排查并**统一签名**（如让 debug 也使用 release 证书），**而不是卸载重装**。
- 违反此规则后果极其严重，绝不可再犯。
- 相关背景：release 签名 `android/key.properties` → `../key.jks`（证书 CN=TongYiLite）；已改 `android/app/build.gradle` 让 debug 在有 key.properties 时也用 release 证书签名，保证可覆盖安装。

---

## Git 拉取代码 (pull) — 已知坑与最优流程

### 问题现象
在 DSH Harness 沙箱环境中执行 `git fetch` / `git pull` 时，Git Bash 的 `sh.exe` / `ssh.exe` 会崩溃：

```
sh.exe: *** fatal error - CreateFileMapping S-1-5-21-...-1001.1, Win32 error 5.  Terminating.
fatal: Could not read from remote repository.
```

关键点：`sh.exe -c 'echo hi'` 直接运行也会崩 —— **所有 MSYS2 二进制**（依赖 `msys-2.0.dll`）都在初始化阶段崩溃，但 `git.exe` 本体正常。所以这不是网络或权限问题，而是 MSYS2 跑不起来。

### 根因
DSH **文件沙箱**阻止了 MSYS2 创建**会话文件映射**（session file mapping，Win32 error 5 = access denied）。沙箱模式为 `workspace-write` 时会拦截该映射，导致 sh/ssh 必崩。

### 最优解（推荐，一次配置永久生效）
- 让 DSH 文件策略使用 **`danger-full-access`**（而非 `workspace-write`）。
- 在此策略下 `sh.exe` / `ssh.exe` 可正常创建会话映射，git 网络操作直接可用，**无需任何 hack**。
- 直接执行即可：
  ```
  git pull --ff-only origin main
  ```
- 验证：策略为 danger-full-access 时，`sh.exe -c 'echo ok'` 能正常输出。

### 降级方案（若只能在 `workspace-write` 下工作）
MSYS2 进程会崩，git 无法走 SSH。此时：
- 本仓库 origin 本是 HTTPS，但有全局 git 规则 `url.git@github.com:.insteadof=https://github.com/` 强制把 https 改写成 SSH，从而触发 sh 崩溃。
- HTTPS transport 在 git 进程**内**运行（`git-remote-https` 是 built-in，不经过 `sh.exe`），所以可绕过：
  ```
  git -c url.git@github.com:.insteadof= fetch \
      https://<user>:<token>@github.com/<owner>/<repo>.git
  ```
  需要有效的 GitHub **token**（SSH 密钥不能用于 HTTPS）；内嵌 token 可跳过 credential helper（后者也会走 sh）。

### 其他注意事项
- 远程：`git@github.com:liangjianzeng/DSH-Phone.git`（经 insteadof 实际走 SSH）。
- 本地有未提交 `pubspec.lock` 改动时，只要新提交不触碰该文件，`--ff-only` 可干净合并（快进）。
- 拉取前可先 `git log --stat <old>..<new>` 确认受影響文件，预判是否可能与未提交冲突。

## 天气能力（2026-10 新增）

- **数据源：Open-Meteo**（`https://api.open-meteo.com/v1/forecast`）：免费、免 API Key、HTTPS、国内可直连（2026-10 实测 2s 返回）。返回 WMO 标准天气码 + 温度 + 降水量。若日后失效/被墙，替代品评估过 ghproxy 类镜像不可用于 API、和风天气需注册 Key。
- 查询节奏：APP 启动一次 + 每小时定时（`WeatherService`）；观测位置变化去抖 3s 重查（坐标容差 0.01°）。HTTP 用 `dart:io` HttpClient（项目未引入 http/dio 依赖，保持零新增依赖）。
- 相关文件：`lib/weather_service.dart`（数据）、`lib/weather_effects.dart`（动效）、`lib/sun_times.dart`（日出日落，NOAA 公式，纯本地计算）。开关键：`weather_effects_enabled`（默认开）、`moon_sun_switch_enabled`（日出日落联动，默认开）。

---

## 代码约定 (Coding Conventions)

> 后续补充：语言（中/英）、命名规范、目录结构、提交信息规范（conventional commits）等。

---

## 开发环境 (Dev Environment)

- **Flutter 路径**：`C:/src/flutter/bin/flutter`（Git Bash）/ `C:\src\flutter\bin\flutter.bat`（PowerShell / CMD）。不在系统 PATH，未安装到常见位置。
- **静态分析**：`flutter analyze`（项目根目录）。分析单文件：`flutter analyze lib/webview_screen.dart`。
- **构建 APK**：`flutter build apk --release`，产物 `build/app/outputs/flutter-apk/app-release.apk`。
- **打包默认 release（用户要求，2026-10-02）**：给手机装包/上传 Releases 一律 release 构建；仅在明确的 bug 排查需要时才构建 debug 版。
- 改完代码后先 `flutter analyze` 确认无报错再提交。
- **沙箱限制（重要）**：DSH 文件策略为 `workspace-write` 时，**dart/flutter 工具启动即挂起**（连 `dart --version` 都无输出，与 git/MSYS2 同源）。必须 `danger-full-access` 策略下才能运行 `flutter analyze` / `flutter build` / `dart format` 等。

---

## APK 打包与完整性核验（2026-10-18）

- **构建命令**：`flutter build apk --release`，产物 `build/app/outputs/flutter-apk/app-release.apk`。APK 已入 `.gitignore`（不进 Git，历史版上 Releases）；本地构建产物同路径。
- **22MB 是正常的、包是完整的**，不要误以为截断或漏打。实测拆解：
  - 解压后 `lib/` = **47.4MB** → 压缩进 APK 约 20MB（`.so` 已编译，压缩率 ~2:1）；加 dex/资源/清单 ≈ **22.3MB** 成品。解压体积 ≈ 压缩后 2.4 倍，对得上即完整。
  - **arm64-v8a 单一架构**（现代手机几乎都是 arm64，无需四架构重复，否则体积翻倍）。
  - `lib/` 内含真货：`libonnxruntime.so`(21.7M) + `libapp.so`(11.4M, Dart+sherpa C++) + `libflutter.so`(10.6M) + sherpa 双 `so`(4.8M)。
  - **ASR 模型(~160MB)不打包**：运行时下载（代码设计"不新增下载、体积不变"）；**WebView 用系统 WebView**，不内置 Chromium（否则 +40~50M）。github.com / DSH / Unsloth 加载都依赖系统 WebView（安卓预装）。
- **沙箱内无 adb 时，如何核验一个 APK 是否完整**：
  - 列清单：`jar tf <apk>`（`jar` 在 JDK bin；`unzip`/`7z` 本机未必有）。
  - 看 `lib/<arch>/*.so` 是否齐全（flutter/app/onnxruntime/sherpa 等关键库），`assets/` 是否误打/漏打模型。
  - 拆包算大小：`Expand-Archive` 只认 `.zip` 后缀，需先 `Copy-Item .apk .zip` 再拆；`Get-ChildItem -Recurse` 算 `lib/` 总大小，与 APK 压缩后大小对得上即完整。
  - **受限语言模式挡 `[System.IO.Compression.ZipArchive]` 等 .NET 静态调用**，用 cmdlet/CLI（`Expand-Archive` / `jar`）而非 .NET 类型。
- 改完代码先 `flutter analyze` 确认无报错再构建（dart 分析器走 `C:\src\flutter\bin\cache\dart-sdk\bin\dart.exe`）。
- **APK 本体必须以"成果文件"输出（可点击的附件/成果卡片），不能只给代码块里的路径**——需求方就是在端侧点这个成果装机的，代码块点不了也下载不了（2026-10-20 用户第二次强调）。绝对地址等四项作为附属说明文字跟着给。
- **打完包，回复里必须交付这四项（2026-10-20 用户定的固定要求，默认执行、不再等提醒）**
  （正式规范见 [`BUILD.md`](BUILD.md) 的「打完包必须交付」；`tool/build_apk.sh` 结尾已自动打印这块，直接原样贴出，别手抄、别把路径缩写成相对路径）：
  1. **绝对路径**（不写 `build/...` 这种相对缩写）：`/home/jianzengliang/MyWork/DSH-Phone/build/app/outputs/flutter-apk/app-release.apk`
  2. **字节数**（`ls -l` 真实值，顺手换算 MiB）；
  3. **`sha256sum` 全量哈希**（装机方比对用，别只给前几位）；
  4. **签名主体 + 构建时间**（`tool/build_apk.sh` 末尾那行 `CN=TongYiLite` 验收）。
- 另附两条自证（避免"我以为编译进去了"）：构建前 `git status --porcelain lib tool pubspec.yaml .github test` 必须为空，即**包 = 已提交树**；构建后抽 `libapp.so` 抽查本轮新增的字符串/文案确在包内：
  `unzip -oq <apk> lib/arm64-v8a/libapp.so -d /tmp/x && python3 -c "d=open('/tmp/x/lib/arm64-v8a/libapp.so','rb').read(); print('某新文案' in d.decode('utf-16-le', 'ignore') or '某新文案' in d.decode('utf-8','ignore'))"`
  （Dart 快照里的中文串按 UTF-16 存，直接 `grep` UTF-8 会误报"缺失"。）

---

## 自动事件不许弹 SnackBar（2026-10-20 用户定的界面规矩）

- 自动重连成功原来弹白底「连接已恢复」，用户嫌显眼并要求屏蔽。理由要记牢：
  **顶栏连接状态本来就是实时的**，恢复瞬间页面还会自己补载，弹条只是抢焦点。
- 更隐蔽的一条：`_snack()` 里带 `clearSnackBars()`，所以**自动事件弹一条会把用户
  正在看的别的提示一起抹掉**（鉴权重试、语音就绪…）。自动事件不该有这个权力。
- 判据：**用户主动做的动作**才给即时 SnackBar（点顶栏探活 → 「链路正常，已刷新」、
  切模式 → 「已切换到 X 模式」）；**系统自己发生的事**只更新状态条/横幅，不弹条。


## GitHub 页「访问不通、怎么刷都不出新」的两条根因（2026-10-20）

- **缓存策略抄错了对象**：`github_screen.dart` 用的是 `CacheMode.LOAD_CACHE_ELSE_NETWORK`
  （从 Unsloth 页抄来的，那页是本地静态资源，缓存优先合理）。github.com 用这个的后果就是
  用户描述的"感觉有缓存，但缓存以外的一直没刷出过"：**命中就根本不上网**，一次失败的导航
  也被反复复用。改 `CacheMode.LOAD_DEFAULT`，让 GitHub 自己的 `Cache-Control` 说话
  （静态资源带内容哈希，HTML 会回源校验）。**别长期关缓存**（`LOAD_NO_CACHE`），那会把
  GitHub 的哈希资源全部重下。强制刷新 = 临时 `setSettings(cacheMode: LOAD_NO_CACHE)` →
  `reload()` → 恢复 `LOAD_DEFAULT`；`setSettings` 传只含 cacheMode 的 settings 是安全的
  （`toMap()` 带上 null，原生侧按 key 存在且非 null 才应用）。
- **错误态把 WebView 卸了**：`_buildBody` 里 `if (_pageError != null) return 卡片;`，
  `InAppWebView` 随之销毁、控制器失效，之后"重试"是对**已销毁的控制器** `loadUrl` ——
  页面永远出不来，症状和"缓存卡住"一模一样，极易误判成网络/缓存问题。改成
  `Stack`：WebView 常驻，错误卡片盖在上面（不透明 ColoredBox 遮住旧内容）。
  **教训：任何"出错就换成别的 widget"的 WebView 页面都要检查控制器还活着。**
- 强制刷新**不要**用 `InAppWebViewController.clearAllCache()`：那清的是整个 App 的
  WebView 缓存，会顺手把 DSH 隧道页的加速缓存清掉（那是特性）。
- 错误卡片要显示**真正去访问的地址**才能判断是不是代理/镜像问题，但令牌登录时
  `_target` 带着 `x-access-token:<PAT>@` —— 必须经 `githubDisplayTarget()` 剥掉 userinfo
  再显示/复制/进日志（有测试守着，见 `test/github_screen_test.dart`）。
- `unsloth_screen.dart:350` 同款 `LOAD_CACHE_ELSE_NETWORK` **未动**（本地资源页，语义成立），
  要不要一起改由用户定。

## CI 门禁红两周的三条根因（2026-10-20 修复）

- **现象**：CI 矩阵两条 leg 连续两周每次 push 全红，没人看得见原因（匿名取
  Actions 日志是 **403**，`gh` 也没装）。门禁形同虚设比没有门禁更坏。
- **根因 1｜setup 阶段就挂**：矩阵把通道名 `'stable'` 当版本号传进
  `subosito/flutter-action@v2` 的 `flutter-version`，上游元数据一变就取不到发布物。
  传空串 `flutter-version: ''` **也不行**（仍按版本号校验）。最终拆成两个 job：
  基线 job 传 `flutter-version: '3.27.0'`，预警 job 只给 `channel: stable`。
- **根因 2｜info 级也能致命**：`flutter analyze` 默认 `--fatal-infos`（实测一个
  info 就 exit 1）。Flutter 升级后 `Radio.groupValue/onChanged` 变 deprecation info，
  代码没动 CI 就红。门禁改为 `--no-fatal-infos` 只卡 error/warning，info 另起一步
  贴进 Job 摘要（不拦合并，也不静默丢弃）。
- **根因 3｜vendored fork 拖死主门禁**：根 `flutter analyze` 会分析 `third_party/**`，
  上游 deprecation 直接把仓库拖红。`analysis_options.yaml` 排除 `third_party/**`，
  但**必须在 test 之前**对两个 fork 各跑一道 `dart analyze`（只卡 error/warning）——
  否则 fork 的**编译错误**只表现为"某几个 test 文件 loading [E]"，根因看不见。
  现在失败仍是 error 级，只是不再被上游的 deprecation 噪声淹没。
- **稳定版 leg 目前仍红（未修完）**：`tunnel_policy_test` / `download_manager_test` /
  `artifact_viewer_screen_test` 三个文件加载失败——恰好是**仅有的三个**（传递）引入
  `tunnel_service.dart → dartssh2` 的测试，指向 fork 或其上游依赖（pointycastle /
  asn1lib / pinenacl）在新 SDK 下的编译问题。本仓库不提交 `pubspec.lock`，CI 每次
  重新解析，上游发新版就会编出本地从未见过的错误。已在门禁摘要里输出
  `flutter pub deps --style=compact`，取到原因后二选一：提交 `pubspec.lock`
  （应用项目本就该提交）或给肇事依赖加上界。**在此之前稳定版 leg 设为
  `continue-on-error: true`，只预警不拦合并。**
- **落地形式**：门禁逻辑收敛进 `tool/ci_gate.sh`（JS 桥 → fork → analyze → info 汇总
  → test → 依赖清单），CI 与本地提交前跑**同一份**；失败原因写成 `::error::` 注解，
  不登录也能用 `GET /repos/{o}/{r}/check-runs/{id}/annotations` 读到。
  本地自查：`bash tool/ci_gate.sh`（`--skip-test` 快速版）。
- **GitHub API 匿名配额只有 60/小时**：轮询 CI 每次至少 2 个请求，十几次就
  `403 rate limit exceeded`。轮询要稀疏（30s+ 且只查一次 check-runs），
  或先查 `/rate_limit` 再决定。

---

## 本地端口被占：从"死循环重试"改成"自己破局"（2026-10-20）

> ⚠️ **本节已被 2026-10-21 的复查修正，先看下一节**：① 那套"四步阶梯"在真机上
> **从来没跑起来过**——占用判定只认 `EADDRINUSE`，而"自家占用" Dart 报的是另一种
> 错误，于是第一次绑定就 rethrow，临时端口一个都没试；② "只在 3090-3099 里借"
> 太窄，已扩到 3090-3149。**"不许退回 `bind(0)`"这条仍然有效。**

- **真机现象**：状态页「本地端口被占用：请关闭其它占用该端口的程序，或改用
  其它端口」+「第 4 次尝试 · 约 5 秒后自动重试 · 127.0.0.1:3081」无限空转。
  两条都不成立：① 手机上查不到是谁占用（Android 无 root 拿不到进程表），
  用户照着提示什么也关不了；② `localPort` 虽被 `isConfigurationFailure` 判成
  配置类，但那条路仍排了个"兜底重试"定时器，于是永远在重试。
- **绝大多数是"自己人"占的**（用户判断，按此设计）：`_server` 被置空但
  `close()` 没 await 完 / 抛异常没管，端口挂在无人认领的 `ServerSocket` 上，
  此后每次重试都在跟自己的残骸抢端口——这时提示用户"关闭其它程序"是误导。
  于是加了 `_ownedListeners` 登记表 + `_closeListener()`（主隧道三个主动关闭点
  统一走它），绑定失败先 `_releaseOurStaleListenersOn(port)` 再重试一次。
  注意 `ServerSocket` **没有 `done` 也没有 `destroy()`**（那是 `Socket` 的）。
- **修法（`_bindLocalListener` 四步，顺序不能换）**：① 先怀疑自己人——上一轮
  teardown 没走完或并发 connect 时 `_server` 还占着同一个端口，先 close；
  ② 清完自己人的残骸再试一次；③ 仍不通就在**保留段 3090–3099** 里随机借一个
  （`tunnel_policy.dart` 的 `tunnelFallbackPortMin/Max` +
  `fallbackPortCandidates(random:)`）。**不要退回 `bind(0)`**（用户明确要求）：
  系统给的 4 万多端口在状态栏看不懂也没法比对，固定段一眼认得出是隧道借的；
  代价是这个段被征用，**设置页禁止填它**——`_validateLocalPort` 只做红字提示，
  **`_safeLocalPort()` 必须在保存路径上再挡一次**（本页是自动保存，没有
  "提交失败"这一步，只在 validator 里挡会把非法值原样写进配置再去绑）；
  记 `_localPortFallback`，界面显示「临时借用保留段」；④ 连保留段都用满才抛
  `TunnelLocalPortOccupiedException`（带占用探测结论），上层据此**停止自动重试**
  （`isFutileRetryFailure`），把「修改设置 / 立即重试」交给用户。
- **临时端口的硬前提**：一切访问 `127.0.0.1:<port>` 的地方必须取
  `TunnelService.activeLocalPort`（WebView 入口 URL、端到端探活都改了）。
  按配置端口发的话，请求会打到**占着那个端口的别人的程序**上——比连不上更难查。
- **占用探测只能做到"有没有人在听"**：`Socket.connect` 400ms 能连上 = 有程序在
  监听（残留隧道或第三方 App）；连不上 = 内核残留/半关。给不出进程名，但足够
  用户判断该去关 App 还是直接换端口。
- 网络类故障（DNS/不可达/超时/unknown）**必须**继续"永不放弃"退避，别把这条
  一起关掉——`test/tunnel_policy_test.dart` 里钉了这组断言。

---

## 端口自愈为什么整段失效：Dart 的 shared-flag 占用形态（2026-10-21，真机复盘）

用户报："退后台再拉起就报『本地端口被别的程序占住，临时端口段（3090-3099）也已
用满』，任何重试都没用，只能杀进程再拉起"，并怀疑**根本没做随机端口重试**。
**用户是对的**——上一版的阶梯一次都没走到临时端口那一步。

- **根因①（致命）：占用判定只认 `EADDRINUSE`。** dart:io 实测（dart 3.7，
  `ServerSocket.bind` 同一 (address, port) 撞车）分两种形态：

  | 占用者 | `osError.errorCode` | `osError.message` |
  |---|---|---|
  | 另一个**进程**（真第三方 App） | `98` EADDRINUSE（macOS 48） | `Address already in use` |
  | **本进程**：自家没 close 的残骸 / 别的 isolate / **已死 isolate 的僵尸 FD** | **`-1`** | `The shared flag to bind() needs to be `true` if binding multiple times on the same (address, port) combination.` |

  旧 `_isAddressInUse()` 只看 `code == 98 || 48` 且只翻 `e.message`（内容恒为
  `Failed to create server socket`，**不含** `already in use`）→ 自家占用被判成
  "不是端口占用" → `if (!_isAddressInUse(e)) rethrow;` **第一次绑定就整体抛出**。
  裸 SocketException 再被 `classifyTunnelFailure` 按 `'bind'` 关键词归成
  `localPort` → 界面套用同一句"临时端口段也已用满"——**那句是假的**。截图里的
  "第 1 次尝试、且没有『约 N 秒后自动重试』"就是铁证（旧 futile 分支置 null）。
  → 判定占用**必须同时认 shared-flag**：`LocalPortBinder.isPortUnavailableToUs()`；
  而且它还是比 pid 自比对更硬的**归属证据**（Dart 只在本进程已绑过该端口时才报这条）：
  shared-flag + 不在自家登记表 = 上一世代 isolate 的僵尸监听 → 界面给「重启应用」；
  EADDRINUSE = 别人家进程 → 让用户"改设置换端口"。
- **根因②：回收只按配置端口。** `_releaseOurStaleListenersOn(port)` 里
  `if (s.port != port) continue`，临时段里的孤儿**永远没人回收** → 每轮重建烧一个
  可借端口。→ 新增 `_sweepOrphanListeners()`：主隧道同一时刻只该有一个活监听，
  所以登记表里除 `_server` 外**每一条都是垃圾**，绑定前全量清扫；候选端口 bind 前
  也要先定向回收。`_closeListener()` 里 `close()` 抛异常时要把 socket **放回登记表**
  （否则端口对本 isolate 变成"以为关了其实没关"的永久占用）。
- **根因③：isolate 死了不会释放端口。** `ServerSocket` 不 `close()` 就丢引用，
  端口一直占到**整个进程退出**；连"绑了端口的 isolate 被 `Isolate.kill` 掉"也一样
  （实测：同进程 spawn 一个 isolate 绑 3099 后 kill，父 isolate 再绑仍失败）。
  Android 侧的放大器：MIUI/HyperOS 后台回收常常**只销毁 Activity**，进程被
  `flutter_foreground_task` 的 sticky 前台服务 + wakelock 拽着不死 → 回前台时
  Flutter 在**同进程里换新 isolate** → 老 isolate 的监听成为谁也关不掉的僵尸。
  对策：`AppLifecycleState.detached` 里调 `TunnelService.releaseLocalResources()`
  主动关监听（尽力而为，少产生僵尸）；产生了的唯一出路是进程重开 → 错误卡/横幅给
  **「重启应用」**（`restartProcessToReleasePorts()`：teardown + 清扫 + `exit(0)`），
  等价于把用户现在手动杀进程的动作一键化，**不自动重启**（用户定的）。
- **保留池 3090-3099 → 3090-3149**（`tunnelFallbackPoolMin/Max`；首选段仍是
  3090-3099 且整体排在候选最前，状态栏观感不变）。10 个不够的算术：每次同进程重
  拉起烧 1 个，十轮就永久死锁。**"不许 `bind(0)`"这条用户规矩保留**：固定段一眼
  认得出是隧道借的，4 万多的随机端口在状态栏没法看也没法比对。设置页
  `_validateLocalPort` + `_safeLocalPort()` 必须整池拒绝，否则用户填了隧道就没得借。
- **不再永久停止重试**：`localPort` 仍属 `isFutileRetryFailure`（**语义是"别快速
  空转"**），但改为按 `tunnelLocalPortSalvageInterval`（60s）兜底慢试，界面保持
  `hard` 级红色指引 + 「重启应用 / 改设置 / 立即重试」。以前直接 `return` 把端口
  占用钉成永久失败，用户只剩杀进程一条路。
- **决策已抽成可测单元 `lib/local_port_binder.dart`**（纯 dart:io + tunnel_policy）：
  阶梯的两次翻车都是"代码看着合理、纯策略测试全绿、只有真机炸"，现在
  `test/local_port_binder_test.dart` 用**真 ServerSocket** + **注入的两种错误形态**
  把每条分支钉住（含回归保护：关掉候选回收 → 必须报耗尽）。改这块**必须先过这个
  测试**；新增占用形态请同时改 `isPortUnavailableToUs` 与测试里的形态对照。
- 诊断可核对：`bind` 标签的日志会写"共试过 N 个（列表）；本进程内占用 …、外部进程
  占用 …；同进程重拉起=…"，下次再报端口问题，先看有没有 shared-flag 就能定性。

---

## 回前台必然「鉴权未通过，正在用已保存的 Token 重试…」、只能杀进程（2026-11-26）

**现象**：从后台返回前台经常整屏显示 `dsh web authentication required; reopen the URL
printed by dsh web.`（WebView 直接把 401 的纯文本正文当文档渲染）+ 顶部 SnackBar
「鉴权未通过，正在用已保存的 Token 重试…」，重试/刷新都救不回来，**只有杀掉进程重启才好**。

**根因（两条同时成立才炸，所以是"经常"而不是"每次"）**：
1. **DSH Web 的登录 cookie 是按端口签发的**：名字 = `dsh-auth-<sha256(Host 头)>`，
   Host 头带着端口 → 名字随端口变（`packages/host/authentication-token/src/browser-auth.ts`
   的 `cookieName(authority)`，`authority` 来自 `requestAudience()`）。而**浏览器发 cookie
   不看端口**（同主机所有端口共享 jar）：隧道借了新端口，请求照发旧 cookie，服务端按新端口
   算名字 → 查不到 → 只能退回 URL 上的 `?token=` 重签。
2. **App 里存的 Token 通常早就是废的**：token 由 DSH **进程启动时**随机生成
   （`PROCESS_LAUNCH_TOKENS` WeakMap，不落盘，只在 `dsh web` 启动那一行打印），服务器重启
   过一次，`SSHConfig.accessToken` 就永久对不上。平时靠那颗 30 天 cookie 兜着（同端口 +
   废 token = 303，照样打开 = "杀进程重启就好了"的真相）；cookie 一失效立刻无路可走。

于是链路：**回前台 → 探活失败 → `_forceRebuild` → 旧版每次都从随机保留池借端口 →
cookie 名字对不上 + token 已废 → 主文档 401 → 拿同一个废 token 重试一万次也不会变好 →
只有杀进程把配置端口腾回来（旧 cookie 重新对得上名字）才恢复。**
对照实验（一条命令复现出截图那句 401，五组对照坐实两条条件）：
`node tool/dsh_cookie_port_scoping.mjs`。

**修复（三层，都要保留）**：
- **黏性本地端口**（`LocalPortBinder.bindListener(configPort, {preferredPort})`）：阶梯由
  「配置端口 → 随机池」变成「配置端口 → **上次实际生效端口** → 随机池」，黏性值按实例存
  `SharedPreferences['tunnel.stickyLocalPort.<index>']`（`TunnelService._stickyPorts`，
  绑回配置端口即撤销）。**端口稳定不是洁癖，是鉴权正确性**：漂一次端口 = 把用户登出一次。
  黏性端口绑不上时必须**先回收自家残骸再重试一次**（与配置端口那一步同款），少了这一步
  它会被当成"端口没了"直接跳随机池 —— 新增的 5 条测试就是在这里把第一版实现抓出来的。
- **401 自愈**（`TunnelService.rebindLocalPort(port, reason:)`）：主文档 401 且
  `activeLocalPort != _lastAuthorizedPort` 时，先把本地入口**原地搬回**上次成功鉴权的端口
  （不动 SSH 会话；拆掉旧入口上的 keep-alive 连接，否则 WebView 复用旧端口的连接），
  搬回去就静默重载 —— 这正是用户手动杀进程在做的事。搬不动才给错误卡，且卡上把
  「重启应用（找回原端口）」摆成推荐动作，**不是**让用户去改一个改了也没用的 Token。
- **鉴权账本**（`webview_screen.dart`）：`_lastAuthorizedPort` 只在"主文档干净落地在
  loopback 上"时记录——**`onLoadStop` 对 401 的鉴权失败页同样会触发**（Chromium 把错误页
  当普通文档渲染），必须用 `_mainFrameHttpError`（由主文档的 `onReceivedHttpError` /
  `onReceivedError` 置位、`onLoadStart` 清零）排除，否则会把漂走的端口记成成功端口，
  下一次自愈搬错地方。`_portRestoreTriedFor` 防两个端口来回搬；换实例/换服务端/换 Token
  一律 `_resetAuthBookkeeping()`（换服务端就是换签名密钥，端口对上也没用）。

**顺带修掉的同类漏**：`initialUrlRequest` **没带** `Cache-Control: no-cache`（只有
`_loadTargetUrl` 带了）——主文档命中缓存会整段跳过「token → 303 → Set-Cookie」鉴权链。
冷启动走的正是这条漏的路，现已补齐。

**仍然存在的硬限制（别再当 bug 查）**：token 只在 DSH 进程内存里，**没有任何运行时接口能
从正在跑的实例把它取出来**（`webserver/entry-url` 只在启动时被 emit 一次去打印）。所以
服务端重启 + cookie 过期（30 天绝对过期，`authorizeIndex` 的"已鉴权"分支**不续期**）这两件事
凑齐时，只能让用户重新粘 Token —— 错误卡已写明去哪拿（服务器上跑 `dsh web`，取
`dsh web: http://…?token=XXXX` 里那段），并且鉴权卡的正文**不许再折叠成 3 行**（折叠等于
把解法藏起来）。

**回归**：`test/local_port_binder_test.dart` 的「黏性端口」组（真 ServerSocket 钉死：配置
端口被占必须沿用黏性端口且**随机池一个都不试**、黏性端口也占才进池、黏性端口上的自家残骸
必须回收后重试、配置端口空着时黏性一个都不试、非法/同值 preferredPort 完全等价于没有）。
改绑定阶梯必须先过这组。

### 二次复盘（2026-11-27 00:51，v0.2.7 装上的第二天又炸一次）

上面那版只修了"**运行中**漂移"。**冷启动**这一路照样漏：logcat 拍到
`00:51:09 新进程 :3081 被占 → 借随机端口 3094` 与 `00:51:19 上一个 isolate 才走到 detached
把监听关掉`——**占用者就是还没退干净的自己，再等一秒端口就还回来**。而且新进程的
`_lastAuthorizedPort` 是内存态、冷启动为 null，于是 401 之后 App 既不知道该搬回哪里、
又只会劝用户重填一个填了也没用的 Token；截图上连鉴权卡都没有，只剩一屏
`dsh web authentication required…` 生肉文本（主文档 401 **未必回调** `onReceivedHttpError`：
命中缓存、错误页复用、部分 ROM 实现都会漏）。三条补齐：

- **`LocalPortBinder` 第 2.5 步「等正在死的自己」**：配置端口绑不上时先
  `releaseOwnedOn` + holdoff 400ms × 3 轮再下台阶（抢回来就一个随机端口都不烧）。
  第三方永久占用只多花 ~1.2s。测试：`configPortHoldoffRounds` 注入，现有用例默认 0
  （否则 bindLog 断言全被 holdoff 的额外尝试污染）。
- **cookie 名反查端口**（`lib/dsh_cookie.dart`，纯计算 + 单测）：`dsh-auth-` +
  **unpadded base64url(sha256(authority))**，`authority` = Host 头 = `127.0.0.1:<端口>`
  （DSH 侧 `cookieName()`，`node_modules/@deepseek-ai/dsh-host-authentication-token/src/browser-auth.ts`）。
  浏览器发 cookie 不看端口 ⇒ jar 里那颗 cookie 的**名字**就是"活会话在哪个端口签的"这份
  **跨进程、跨重启都不丢**的证据。`CookieManager.getCookies()` 取名字 → 与候选端口逐个比
  → `rebindLocalPort(它)`。**候选必须含配置端口**（cookie 最常签在那儿），只喂"当前端口 +
  保留池"永远认不出来——这条在测试里写死了。DSH 改了 cookie 算法，`test/dsh_cookie_test.dart`
  的期望值（node 实算）必须同步改，否则反查静默失效。
- **认正文兜底**：`onLoadStop` 后读 `document.body.innerText` 前 160 字，命中
  `dshAuthRequiredText` 就按 401 处理（并撤回被误记的 `_lastAuthorizedPort`）。
  **`onReceivedHttpError` 不能单独信**。
- 顺带：搬端口失败**不许**把这条路锁死（`_portRestoreTriedFor` 只在搬成功时才该留痕，
  失败要清掉——用户就是那个会去关掉占用者再点「重试」的人）；`rebindLocalPort` 也加了
  "回收 + 400ms×3 再试"，目标端口同样常被上一世代的自己占着。

---

## Linux(aarch64) 打包机：本机编 APK（2026-10-19）

> 本机的 Linux 侧构建记录（Ubuntu 24.04 / aarch64，`Linux 7.0.0-1019-nvidia`）。结论：**能本机出 release APK**，
> 但要过四道与项目代码无关的坑；全部固化在 `tool/build_apk.sh`（自检 + 修产物 + 构建）。

- **一次性环境准备**（root，本机已装好）：
  - `sudo dpkg --add-architecture amd64`；另建 `/etc/apt/sources.list.d/amd64-foreign.sources`，`URIs` 必须指 `http://archive.ubuntu.com/ubuntu/`（ports 源没有 amd64），`Architectures: amd64`，再 `sudo apt-get update`。
  - `sudo apt-get install -y libc6:amd64 libstdc++6:amd64 zlib1g:amd64`。**zlib1g 漏装极难查**：NDK clang 起不来，CMake 只留一句 `The C compiler identification is unknown`。
  - `sudo add-apt-repository -y ppa:fex-emu/fex && sudo apt-get install -y fex-emu-armv8.2`（原因见第 4 条）。
- **`android/local.properties` 必须是 `sdk.dir=/home/jianzengliang/android-sdk`**。写成发行版自带的 `/usr/lib/android-sdk`（只有 platform-tools，没有 platforms/build-tools/ndk）会让 Gradle 找不到 compileSdk，`flutter doctor` 也跟着报 "cmdline-tools component is missing"。
- **Google 不发 linux_arm64 的 Android 原生工具**：`repository2-3.xml` 里 `linux_arm64` 出现 **0 次**——aapt2、build-tools、NDK clang 全是 x86-64，只能靠 qemu-user binfmt 透明执行。缺 amd64 运行库时报 `x86_64-binfmt-P: Could not open '/lib64/ld-linux-x86-64.so.2'`（debug 构建表现为 `AAPT2 ... Daemon startup failed`）。
- **Flutter 官方不发 arm64 Linux 主机的 Android AOT 快照生成器**：`flutter_tools` 的 `_linuxBinaryDirs` 只列 `android-<abi>-<mode>/linux-x64.zip`（**master 分支至今如此，升级 Flutter 也没用**），运行时却按 hostArch 去 `android-<abi>-<mode>/linux-arm64/gen_snapshot` 找。`tool/build_apk.sh --fix-artifacts` 下载官方 linux-x64 里的 `gen_snapshot` 放进 `linux-arm64/`（md5 必须与官方一致；**别拿别处的二进制顶替**——桌面版 `linux-arm64/gen_snapshot` 不认 `--target-os`，编不出安卓快照）。
- **qemu-user 跑 gen_snapshot 必崩——别再在 qemu 上耗时间**：表现 `Dart snapshot generator failed with exit code -11`、`qemu-x86_64: QEMU internal SIGSEGV {code=MAPERR, addr=0x20}`（是 **qemu 自己**段错误，不是 guest 崩）。已实测 **qemu 8.2.2（Ubuntu）与 10.0.0（Alpine/musl）表现完全一致**；`-cpu max`、`-cpu qemu64,+avx`、`-singlestep`、`-R <reserved_va>`、屏蔽 `/proc/self/maps`、去掉 `--strip/--deterministic` 全部无效。根因：guest 里 Dart 发出尺寸下溢的 `mmap(NULL, -4096, …)`，真内核返回 ENOMEM 而 qemu 误报成功，VM 随后进入坏状态。**出路是换模拟器**：FEX（FEXCore，x86-64 on AArch64）跑同一个官方 x64 `gen_snapshot`，21s 正常产出 `app.so`。
  - 落地：`gen_snapshot` 位置换成薄包装（真身改名 `gen_snapshot.bin`），有 FEX 走 FEX、没有则退回 binfmt。只动这一个文件，**不改系统 binfmt**（amd64 容器仍依赖 qemu）。
  - aapt2 / NDK clang 用 qemu 就够，不需要 FEX。
- **验证过的成功路径**：`git worktree` 干净检出 HEAD 后 `tool/build_apk.sh --fix-artifacts` → `✓ Built build/app/outputs/flutter-apk/app-release.apk (23.4MB)`，约 6 分钟；抽出的 `libapp.so` 是真 arm64 AOT（`file` 报 ARM aarch64，`_kDartIsolateSnapshotInstructions` 在位）。
- **GitHub Releases 现状（2026-10-20 实测，别再用体积推断签名）**：仓库只有 **v0.2.0**
  一个 release，`apksigner` 实测 **签名正确**：`CN=TongYiLite, OU=Dev, O=DGXSpark…`、
  SHA-256 指纹 `fbbe1b6c…` 与本机一致；**173 MB（181,786,477 bytes）的原因是瘦身前打满
  四架构**（`aapt2` 报 native-code 含 armeabi-v7a/x86/x86_64），v0.2.2 起只打 arm64-v8a
  才降到 23 MB。我曾把体积当成"debug 签名产物"写进 README，**是错的，已纠正**——
  判签名只要 10 秒：`apksigner verify --print-certs <apk>`。
- **正式包历史上是手工上传的**：证书**从未入库**（`android/key.jks`、`key.properties`
  自 v0.1.5 即被 .gitignore 排除，`git log --` 查不到任何提交记录）。真正的三个缺口：
  ① `on: push` 只写了 `branches: [main]`，**tag push 根本不触发 workflow**，"有 tag 才跑"
  的 build-apk 因此从未执行；② CI 里本来就没有证书，若真去构建会**静默回退 debug 签名**
  （这个风险是 Gradle 行为，历史上没发生只因为没人用 CI 发版）；③ asset 名固定
  `app-release.apk` 不带版本号。
  现在：workflow 加 `tags: ['v*']`；缺 Secrets 时 job **直接失败**并在摘要里写出该配哪两个
  secret（`ANDROID_KEYSTORE_BASE64`、`ANDROID_KEY_PROPERTIES_BASE64`）；上传前用 apksigner
  比对指纹（与 `tool/build_apk.sh` 的 `EXPECTED_FP` 同源，换证书两处一起改），不符禁止上传；
  asset 改名 `app-release-v<tag>.apk`，摘要里给大小与 sha256。
- **v0.2.3 已正式发布（2026-10-20 19:5x）**：Release v0.2.3 = latest，asset
  `app-release-v0.2.3.apk`（23,631,615 bytes，sha256 `5132995ce5bf69f275d38ae76aed009f76bce7bf3912e78bef9e9c9cc99a0cde`，直链回读 HTTP 200 且字节数一致；同版本重传过一次：首版 23,631,486 / `f624e227…` 少了「去掉连接已恢复 SnackBar」那条改动），
  **v0.2.0 那个 173 MB 的 release 已删除**（git tag 保留）。仓库内 `apk/` 副本保留作
  **备用直链**（`/raw/v<版本>/apk/...`，国内拉 Release asset 偶尔不稳）。
  上传 asset 的两个坑（`tool/publish_release.sh` 已修，别再踩）：
  ① **必须 `--http1.1`** —— HTTP/2 传 23 MB 会被 GitHub 边缘节点以
  `PROTOCOL_ERROR (curl 92)` 掐断；② 上传端点是
  `https://uploads.github.com/repos/<repo>/releases/<id>/assets?name=…`，
  拼成 `api.github.com/repos/<repo>/uploads/…` 会 404。
  令牌放在 `~/.config/dsh-gh/pat`（0600，fine-grained Contents:write），**不要**贴进仓库或日志。
- **正式包分发现在走仓库 raw（2026-10-20 用户拍板）**：APK 提交进 `apk/app-release-v<版本>.apk`
  （`.gitignore` 用 `apk/*` + `!apk/app-release-v*.apk`，只放行这个命名），下载直链绑 tag：
  `https://github.com/liangjianzeng/DSH-Phone/raw/v<版本>/apk/app-release-v<版本>.apk`。
  为什么不走 GitHub Release：① 本机到 **github.com（网页主机）不通**（curl 超时），只有
  api.github.com / uploads.github.com 通，设备码授权因此很脆；② 设备码拿到的是 **GitHub App
  令牌**，建 release 直接 `Resource not accessible by integration`（没有 `Contents:write`），
  要它就得用户手发 fine-grained PAT；③ SSH 私钥只能 git push，**Releases 是纯 API 功能，
  SSH 里没有这个动作**，别指望"有仓库密钥就能发 release"。CI 那条路（证书 Secrets +
  `GITHUB_TOKEN`）仍在，配好后可用 `tool/publish_release.sh` 手动补 Release。
- **v0.2.7 发版实况与两条补票路（2026-11-27）**：Releases 里 **v0.2.7 至今没有 asset**，
  两条路都断在凭据上，**都不是代码问题，别再当回归查**：
  ① CI 发版 job 两次触发都红在「还原 release 签名证书」= 仓库 Secrets 未配置（设计行为：
  宁可失败也不发静默 debug 签名的包）。修法：Settings → Secrets 配
  `ANDROID_KEYSTORE_BASE64`=`base64 -w0 android/key.jks`、
  `ANDROID_KEY_PROPERTIES_BASE64`=`base64 -w0 android/key.properties`，然后
  `git push -f origin v<tag>` 重跑（force-push tag 会重新触发 workflow）。
  ② `tool/publish_release.sh` 手动补：`~/.config/dsh-gh/pat` 那把 fine-grained 令牌
  **已过期**（2026-11-27 建 release 直接 `HTTP 401 Bad credentials`），要用户换一把
  Contents: Read and write、只授权 DSH-Phone 的新令牌再跑。
  实际分发以 raw tag 直链为准（已核 HTTP 200、23,686,104 bytes 与本地一致）。
- **main 有两台机器在推**（这台 aarch64 Linux + 一台 Windows）：2026-11-27 push 被拒才
  发现本地落后 6 个提交——**v0.2.4 / v0.2.5 / v0.2.6 与整套设备面板都在对面**。
  **push 前一律先 `git fetch` + `git rebase origin/main`**，别把对面的提交当成杂七杂八的
  远端改动；对面也会改 pubspec 版本号，本地 `pubspec.yaml` 落后时先看清再动。
- **本机到 github.com 的大流量只有 ~60 KiB/s**：`git ls-remote` / api.github.com 都正常，
  而 `git fetch` 传包会"看起来挂死、毫无输出"——**是慢不是卡**（`GIT_TRACE_PACKET` 能看到
  已收到 ACK 与 PACK）。补拉那 6 个提交（含 `apk/*.apk` 三个 23MB + `plugin/dist/*.tar.gz`）
  实际 14 分钟。**大 fetch 必须丢后台任务再轮询**，前台 `timeout` 掐掉等于白拉。
- **发版闭环（写进 BUILD.md 交付规范，`tool/build_apk.sh` 会主动提醒）**：打完 release 包
  必须 ① 推 tag 让 CI 上传 Releases，② 回 README.md/README.html 同步「安装包」的最新
  正式版说明（版本号、大小、sha256、asset 名）。只发本地 APK 不改 README 视为发版未完成。
- **本机已有证书**：`android/key.jks` 与 `android/key.properties` 在本机（未入库，
  `tool/build_apk.sh` 的签名验收据此通过），下面这条已过时，保留仅作历史参照：

- **本机仍不等于能发正式包**：`android/key.properties` 与 `key.jks` 不在这台机器上，release 会**静默回退 debug 签名**（能装能跑，但不能覆盖安装已装正式版、不能上 Releases）。正式包继续走 CI（打 tag → GitHub Actions x86-64 runner）或 Windows 打包机，直到证书拷来。
- **DSH 沙箱注意**：策略 `workspace-write` 时 flutter 启动即挂在 `bin/internal/update_engine_version.sh: .../engine.version: 权限不够`（它要写 `~/flutter/bin/cache`），跑 flutter/dart 需 `danger-full-access`。

---

## zcode-phone-server 位置（2026-10-04 迁移）

- **桥接服务已迁入本项目**：`E:\DTXY\DSH-Phone\zcode-phone-server\`（原来是 `E:\DTXY\zcode-phone-server`，旧路径已不存在）。
- 它是**独立 git 仓库**（嵌套在 DSH-Phone 下），已加入 DSH-Phone `.gitignore`（`/zcode-phone-server/`），不要在 DSH-Phone 仓库里提交它。
- 启动：`cd E:\DTXY\DSH-Phone\zcode-phone-server && node server.mjs`（监听 `127.0.0.1:8787`，token 见启动日志/配置）。也可用 `start.bat`。
- 其提交记录在 zcode-phone-server 自己的仓库里（如 PAGE_BUILD '2026-10-04.10' 等前端改动），不要去 DSH-Phone 仓库找。
- 手机的 WebView 页面缓存是**刻意保留的**（用户明确要求），主文档带 `Cache-Control: no-cache` 请求头保证鉴权链路不缓存。

---

## 语音自动发送踩坑：发送按钮匹配纪律（2026-10-04，commit 13b65a0）

- **现象**：语音松手后消息留在 ZCode 输入框不发送，App 却提示「已发送」。
- **根因**：`webview_bridges.dart` composerBridgeJs 的 `send()` 曾对页面**所有** button/[role=button] 按 `textContent` 子串匹配「发送/send」并点击第一个命中。zcode 页面 `#todoBar`（role=button 任务计划条，DOM 顺序先于 `#btnSend`）正文是动态 todo 文本——todo 出现 "send-now 端点" 即被误点（展开/收起 todos），且桥返回 `{ok:true, via:'button'}`。
- **修复纪律**：匹配只认 `id`/`aria-label`（btnSend/aria=发送）；短文本(≤16字)命中仅限真实 `<button>` 标签，role=button 容器绝不按正文匹配；排除「停止/打断/取消发送」；隐藏元素（offsetWidth/Height/ClientRects 全 0）跳过。
- **验证手段**：puppeteer-core + 本机 zcode-phone-server(8787) 加载真实页面，注入 Dart 源里提取的桥 JS，监听 capture 阶段 click 落点 + 拦截 /api 请求——比静态读代码可靠，前端桥逻辑改动建议沿用此法（测试脚本在 /tmp/bridgetest）。

---

## zcode 页面相机/上传注入失效：原生桥必须钉死防覆盖（2026-10-06）

- **现象**：zcode 模式下相机控件拍照/传图毫无反应（App 侧桥还返回 `{ok:true}` 不报错），上传路径注入同受影响。
- **根因**：zcode 页面（`zcode-phone-server/public/index.html`）本来就内置 `__dshComposerBridge`/`__dshPhotoBridge` 原生实现（拍照直进待发附件槽 `pendingImage`）；但 App 在每次 onLoadStop 无条件注入 DSH 通用版同名桥（photoBridgeJs 裸赋值覆盖），通用版拍照走「document 合成 drop」——DSH 页面有 drop 监听而 zcode 页面没有，事件落空且静默成功。
- **修复（后台统一适配安卓前端，App 零改动）**：① 页面用 `Object.defineProperty(writable:false, configurable:false)` 把两个 DSH 命名桥钉死在 window，App 注入的裸赋值静默失败，原生实现恒胜出；② 页面补 document 级 `dragover`/`drop` 监听（含 Files 才 preventDefault，纯文本拖拽保留 textarea 原生行为），路由到 `handleFilePicked`——桌面拖文件与旧版 App 合成 drop 统一入口；③ `insertText` 语义对齐 DSH 版：光标处插入保留草稿（原实现整体替换会清掉用户已输入内容）。
- **纪律**：zcode 页面今后新增 App 桥一律走 defineProperty 钉死，不能裸赋值 `window.__dshXxxBridge`。
- **验证**：/tmp/bridgetest/test8.js（puppeteer-core 复刻 App 时序：页面加载→注入 Dart 源提取的通用桥→验证钉死未覆盖→pickImage/insertText/合成 drop/send 桩全链路 6 项 PASS）。注意 async 断言要在事件后 sleep 一拍再读 DOM（handleFilePicked 内有 await arrayBuffer）。
- **🔴 重启红线**：**桌面端当前会话可能就跑在 zcode-phone-server 上**（`/api/sessions` 里 BUSY 的标题即当前对话）——会话进行中绝不能重启服务（restart_server.sh 只 watch 两个旧会话 id，不含当前会话，会把自己杀掉）。页面改动部署到手机**无需重启**：服务端每请求都从磁盘读 index.html 且主文档 no-cache，手机端重进页面即得新 JS；PAGE_BUILD 指纹仅影响自动 reload 提示，下次自然重启后自会更新。

---

## 隧道监督器与自愈不变量（2026-10-06 建立，2026-11 全量重构为 TunnelService 监督器）

**演进**：原来"重连几次、什么时候报错、要不要重建"散落在 `webview_screen.dart`
（`_scheduleReconnect` 5 次上限 / `_handleConnectFailure` 首次静默 / `_recoverAfterResume`
自己 HTTP 探测后 disconnect+connect）。三套逻辑并发打架：UI 侧计数被并发 `connect()`
清零、5 次烧完后**再没有任何定时器**（表现为"一直提示连接不上，重试也不成功"）、
回前台的探测走带 token 的完整地址（每次回前台重跑鉴权链）。现在**唯一事实来源**是
`TunnelService` 的 `TunnelState` 快照 + `stateStream`，UI 只渲染不决策。

- **决策层（纯 Dart，零依赖，可单测）**：`lib/tunnel_policy.dart`
  - `classifyTunnelFailure()`：DNS / 不可达 / 被拒 / 超时 / 认证 / 主机密钥 / 私钥 / 远端无应答 / 本地端口 → 决定"该重试"还是"该提示改设置"；
  - `TunnelBackoff`：0.8s 起、×2、封顶 60s、±25% 抖动、**永不放弃**（老实现的头号杀手是"放弃"）；
  - `TunnelAlertPolicy`：`silent/busy/attention/hard` 四级。链路抖动最多 `busy`（非阻塞横幅），配置类错误（认证/主机密钥/私钥/本地端口）直接 `hard`。
- **观测层**：`lib/tunnel_diagnostics.dart` 环形缓冲（400 条）+ `lib/tunnel_diagnostics_screen.dart` 事件流页。真机 + VPN 没有 adb，这是唯一能事后定位"到底哪儿断"的入口 —— **不要再把它从设置页摘掉**（入口：设置→主机→连接诊断；主界面横幅「详情」也进这里）。
- **监督器不变量（改 `tunnel_service.dart` 前先读懂）**：
  1. `connect()` **幂等且不抛异常**：并发调用共享 `_inflight`，永不 reject。UI 侧任何"await connect 成功就当已连接"的写法都是错的，结论只能来自 `stateStream`。
  2. 假死必须能被发现：`SSHClient.ping()`（`keepalive@openssh.com`）**无超时**、`forwardLocal()` 的 `_waitChannelOpenReply` **无超时**，半开连接上二者**永久挂起**。所以：转发建链 `.timeout(8s)`、`ping` 包 `.timeout(4s)`、看门狗每 15s 对 `http://127.0.0.1:localPort/` 做**端到端**探活（不带 token、`followRedirects=false`；只做 TCP connect 没用，我们的 `ServerSocket` 在传输层已死时照样 accept）。
  3. 区分「SSH 死了」和「云端服务没起」：探活失败先 `ping` 传输层，活着 → `kind=remoteDown`（**不重建**，重建也白建），死了 → 连续 3 次 `_forceRebuild`。
  4. `_wantConnected` 是唯一的"用户意图"开关：只有 `connect()` 置真、`disconnect()/dispose()` 置假。探活、转发回调、网络变化监听**都不许**绕过它自行建链。
  5. 网络变化不用 `connectivity_plus`（未引入，别加）：`NetworkInterface.list()` 签名轮询（15s）变化即立刻重试。
  6. 前台服务：`_wantConnected && status != idle` 期间保持（旧实现只在 `connected` 保活 → 后台重连过程中 wakelock 被摘掉，越断越连不上）。
  7. `_hostTypes` 以 `host:port:username` 为 key（曾是 `Map<SSHClient,HostType>`：每次重连都泄漏一条 + 重新探测）。
  8. **绝不开启 dartssh2 的 zlib 压缩**：fork 的 `_compressData` 会吐出 0 字节，开了就等于亲手造一个假死。
  9. **世代号 `_generation` 是"作废在途尝试"的唯一手段**：`disconnect()` / 目标切换 / `dispose()` 都 `_bumpGeneration()`。`_attemptOnce` 在建链前后各复查一次 `aborted()`，`_openTunnel` 在登记 `_client` 前、`authenticated` 后、绑定端口后各复查一次；被取消的尝试抛 `TunnelAbortedException`，**不落失败状态、不排退避**。只靠 `_wantConnected` 挡不住——`await SSHSocket.connect` 回来时没人复查，会把已断开的隧道连回来并起看门狗。
  10. `_teardown()` 必须在**任何 await 之前**同步摘走 `_client`/`_server`：否则 `await server.close()` 让出的那一拍里，旧 client 的 `_onTransportClosed` 守卫（`_client != client`）仍然通过，会给一条即将成功的新隧道排个退避定时器 → 十几秒后新隧道被自己拆掉。同理：建链成功分支必须 `_retryTimer?.cancel()`（`clearNextRetry` 只清界面字段），`_scheduleRetry` 的回调要校验世代。
  11. **"端到端存活"只认下行数据**：`_pipe` 只在 `forward.stream` 侧调 `_noteForwardActivity()`。上行 `forward.sink.add` 只是入队，半开链路上本地能"一直在发"，用它当证据 = 假死永不可发现（而且 `probeOk` 被写真后连横幅都藏了）。新鲜窗捷径只允许**维持**既有健康，不能把 `probeOk` 从 false 翻成 true；`_teardown` 必须清 `_lastForwardActivity`。
  12. `forwardLocal()` 超时后**必须自己收尾迟到的 channel**：`Future.timeout` 不取消源 future，服务端晚一拍回 OPEN_CONFIRM 时 dartssh2 仍会把 channel 登记进 `_channels` 并在远端建一条 TCP；超时/失败分支要 `openFuture.then((c) => c.destroy())`，否则每次超时永久泄漏一条 channel + 一条远端连接。
  13. `_inflight` 去重要连**目标 key** 一起比（`_targetKey`）：否则 A 实例的在建尝试会被 `connect(B)` 当成 B 的成功返回 → B 的页面跑在 A 的隧道上。
  14. 网络接口变化**不许清零退避**：tun0/WiFi 交接会让签名每 15s 变一次，`_resetAttempt()` 等于每 15s 一轮全量握手（认证风暴）。用 `networkRetryCooldown`(12s) + `_attempt` 降级不归零。
  15. 主机类型缓存（`_hostTypes`，key=`host:port:username`）**只在拿到非空输出时写**：`_execOn` 超时返回 null 曾被当成"这是 Windows"永久缓存，Linux 主机从此走 PowerShell 采集、`ensureUploadDir` 探测 `C:/Users/...`。
  16. 主机密钥 TOFU 不匹配**不许用服务级 bool 传递**（`testConnection`/监控/Unsloth 并发共用会串档，把主隧道的 DNS 失败误判成 hostKey 弹红）：走 `_verifyHostKey(onMismatch:)` 局部标志 → 抛 `TunnelHostKeyMismatchException`。
  17. `ForegroundTunnelService` 的**期望态与实态分开**（`_want` / `_started`）并用 `_chain` 串行下发。旧实现 `_started` 在 await 之后才置位 + `stop()` 用 `if (!_started) return`：`disconnect()`→`connect()` 紧邻时会留下永久 wakelock，或者整个会话没有前台服务（后台重连最怕 Doze）。
- **dartssh2 fork 的本地加固**（`third_party/dartssh2`，同步上游时务必保留，共 5 处）：
  `ssh_socket_io.dart` 加 `TCP_NODELAY`；`ssh_transport.dart` `_onSocketData` 的非 `SSHError` 改为 `closeWithError(SSHInternalError)`（原来 `rethrow` 变成 uncaught zone error → 接收循环卡死而 `isClosed` 仍为 false，就是"显示已连接但已经死了"的成因）；`ssh_client.dart` `_handleTransportClosed` 用 `Channel_Open_Failure` 收尾 `_channelOpenReplyWaiters`（并 `_channelIdAllocator.release` 归还 id）；`_closeChannels()` 与 `close()` 各自包 try/finally——`channel.destroy()` 在传输已死时同步抛 `SSHStateError`，不防护的话 `_channels.clear()` 被跳过、**`_transport.close()` 永不执行**（fd 与远端 sshd 连接槽泄漏，还被调用方静默吞掉）。
- **UI 侧不变量（`webview_screen.dart`）**：
  - `_webViewAlive`：连上过就**常驻** WebView。旧结构按状态切分支、WebView 只活在 connected 分支，每次闪断都 dispose 整棵 WebView（SPA 状态全丢 + 整站重载），把网络抖动放大成"老是重新加载"。换实例时显式置假强制重建。
  - 链路不健康时：不弹红色全屏、不显示加载遮罩、**不烧** `_pageRetryCount`，只挂非阻塞横幅（`_buildTunnelBanner`）+ 置 `_pageNeedsReload`；`_onTunnelState` 在恢复健康时自动补载。
  - `_onAuthError` 先看**本地端口是不是漂了**（对比 `_lastAuthorizedPort`，漂了就
    `TunnelService.rebindLocalPort()` 搬回去 —— DSH 的登录 cookie 按端口签发，见"回前台必然
    鉴权未通过"一节）；端口没问题才带已保存 token 自动重试一次（`_authRetryCount`），
    再失败才要用户填 Token。
  - 顶栏必须有主动刷新入口：`_buildConnectionButton` → `forceRefresh()`（旧版顶栏没有任何重连入口，假死时用户只能杀 App）。
- **回归**：`test/tunnel_policy_test.dart`（分类 / 退避单调+封顶+抖动 / 分级 / 状态文案 / 环形缓冲）。改策略层必须让这些断言继续成立。

---

## Tailscale 场景断连排查清单（2026-11 专项）

用户报"VPN 的 SSH 很容易断、一直提示连不上"时，**先看 App 内「连接诊断」的事件流**，
按类别分流，别再让用户盲猜：

| 事件流特征 | 判定 | 处置 |
| --- | --- | --- |
| `dns` / `Failed host lookup: *.ts.net` | Tailscale 未就绪或 MagicDNS 没生效 | 确认 App 有本地网络/VPN 权限；改用 IP 直连（设置里填 IP，不走 MagicDNS） |
| `unreachable` / `Network is unreachable` | 节点没在线、key 过期、或不在同一 tailnet | `tailscale status` 看对端是否 `offline`；重登 |
| `refused` | 服务端 sshd 没起 / 端口不对 | 属配置类 → App 直接提示"改设置"，不无限重试 |
| `timeout` + 反复 `probe` 失败但 `ping` 传输层活着 | **云端服务没起**（DSH 3080 / Zcode 8787 / WorkBuddy 8790） | 提示"云端服务没有应答"，不重建 SSH；让用户起服务，别甩锅网络 |
| 建链后突然 `transport closed`、`forward open timeout` | 中间设备/NAT 掐空闲连接 | 见下方服务端配置 |
| 回前台必断 | 系统冻结进程 + Doze 掐网 | App 已用前台服务 + 回前台 `notifyShouldReconnectNow`；仍断则查电池优化白名单 |

**服务端 `/etc/ssh/sshd_config` 建议**（空闲被 NAT/运营商掐断的最常见解药）：
`ClientAliveInterval 20`、`ClientAliveCountMax 6`、`TCPKeepAlive yes`；
改完 `sshd -t` 校验再 `systemctl reload sshd`。

**客户端环境建议**：手机与服务端尽量**同一运营商/同一 NAT 出口**（跨运营商对端直连
最容易被打孔超时）；把 App 加入电池优化白名单；Tailscale 侧开启 `Keepalive`
（`tailscale set --... ` 或管理面板的 persistent keepalive）避免 DERP 空闲掉线。

**验证方式**：设置→主机→「测试连接」确认 SSH 可通；主界面顶栏云图标点一下 =
`forceRefresh()` 端到端探活；然后开「连接诊断」挂机 10 分钟，看 `probe`/`transport`
事件密度，比让用户复现"有时候会断"有用得多。

---

## 质量整改记录（2026-09 体检整改，commit 2360f85）

- **主机密钥 TOFU**：`tunnel_service.dart` 不再无条件信任主机密钥。指纹按 `host:port+算法` 存 SharedPreferences（键 `ssh_hostkey_*`）；首次记录、后续比对、不匹配拒绝并提示。服务器重装/换密钥后：设置页「清除指纹」按钮（`TunnelService.clearHostKeyFingerprints()`）清除后重新记录。
- **明文流量**：`AndroidManifest.xml` 移除全局 `usesCleartextTraffic="true"`，改用 `res/xml/network_security_config.xml` 仅对 `127.0.0.1`/`localhost` 放行明文（SSH 隧道 WebView 访问）。
- **APK 不再提交 Git**：`apk/` 已入 `.gitignore`，历史版本上传 GitHub Releases；本地构建产物仍为 `build/app/outputs/flutter-apk/app-release.apk`。
- **测试与 CI**：`test/` 有 4 个单元测试（artifact_recognizer / moon_astronomy / config / download）；`.github/workflows/ci.yml` 跑 analyze+test（Flutter 3.27.0/stable 矩阵），打 tag 自动构建 APK 并上传 Releases。
- **版本号（单一来源）**：`pubspec.yaml` 的 `version` 是唯一版本来源（构建 versionName/versionCode）。「关于」对话框经 `package_info_plus` 运行时读取构建产物显示（如 `v0.1.9 (build 15)`），不再手工维护常量；`lib/config.dart` 的 `fallbackAppVersion` 仅在读取失败时兜底。发版时同步：pubspec `version` + README 顶部「当前版本」+ config `fallbackAppVersion`（兜底，正常 release 可不动）。

---

## 手机端"看不见智能体在做什么"：完成态工具行摘要被 CSS 藏掉（2026-10-04）

- **现象**：手机会话页一回合只剩「终端✓ / 思考」占位行，用户完全看不出执行了什么；提问行只剩红色「AskUserQuestion」连问题文本都没有。
- **根因**：`zcode-phone-server/public/index.html` 此前为避免"命令行夹杂"观感，用 `.tool.completed .tdesc { display:none }` 有意隐藏了完成态摘要（inputSummary 数据一直在，只是被藏）；且 `inputSummary` 不认识 AskUserQuestion 的 `questions[].question`，提问行 desc 为空。
- **修复**：完成态恢复摘要（压暗 var(--faint) + 省略号截断，完整输入仍在展开卡片）；删除 setToolStatus 里配套的"摘要补进详情体首行"补偿逻辑；`inputSummary` 增加 `questions[0].question` 兜底。
- **验证/部署注意**：server.mjs 对 `/` 每次请求都 `fs.readFileSync` index.html（约 :1700），改页面**无需重启**；页面经 /api/state 的构建指纹（md5 前 8 位）比对自动 reload，手机端下一次轮询即生效。

---

## 对话过程大量重复输出：正文"直播块 vs 落库副本"双路渲染无去重（2026-10-04）

- **现象**：回合进行中同一段回复正文出现两块、同步增长，直到回合结束才合并——用户看到"很多重复的输出"。
- **根因**：引擎（zcode.cjs）对同一回合**同时**发 `model.streaming`（token 直播）与 `part.upserted/part.delta`（部件落库）两类事件（引擎源码 grep 坐实）。页面把直播 token 画进 `__live-text` 累积块、把落库部件画成真实 partId 元素，两路都渲染。思考行早有"落库追平直播才交接"的去重（upserted 分支 + renderTail 长度比较），**正文 text 漏了同款处理**。
- **修复**：新增 `settleLiveText(m)`（落库文本总长追平直播块前只记数据不渲染副本，追平即移除直播块）；挂在 part.upserted/part.delta/renderTail 三个正文入口；`model.streaming` 增加 hasReal 守卫（真实部件已接管就不再重建直播块，思考/正文同款）；part.delta 的 reasoning `!pe` 分支补上与 upserted 同款的直播去重。
- **教训**：给"直播+落库"双通道页面加渲染路径时，两条通道必须同一时刻只渲染一份——新增部件类型（text/reasoning/tool）都要过一遍 settle 去重，漏一个就是"重复输出"类用户报告。

---

## 成果预览/下载"成片失败"根因与渲染层重做（2026-11，P0 commit 8ce86d4）

- **一次泄漏拖垮全部预览与下载**：`TunnelService.ensureUploadDir` 成功路径 `return dir`
  从不 `sftp.close()`。每上传一次泄漏一条 SSH 通道，远端 sshd `MaxSessions=10` 打满后
  **所有** SFTP 操作一起失败——预览报"路径不存在或无权限"、下载报"隧道可能未连接"。
  教训：任何 `await client.sftp()` 都必须有 `finally` 收尾，成功分支尤其容易漏。
- **`SftpFile.close()` 会抛，不能裸放 `finally`**：dartssh2 的 `close()` 是
  `await _close()`，通道已死时抛错**顶掉已成功的返回值**（表现为"点开偶尔失败、再点就好"），
  并跳过同块后续的 `sftp.close()` → 会话泄漏。统一走 `TunnelService.closeRemoteFile()`
  （best-effort，内部吞异常）。
- **唤醒卡死的 await 只有一个办法**：`SftpClient` 构造时**不注册** onDone/onError，
  `_waitReply` 无超时 → 链路半开时 await 永久悬挂，监督器重建隧道也救不回旧 await。
  唯一解法是 `SftpClient.close()`（`void`，会把 `_replyWaiters` 全部以
  `SftpAbortError` 完成）。因此所有活跃会话登记进 `_liveSftpClients`，`_teardown()`
  调 `abortLiveSftpSessions()`；其余路径一律用 `TimeoutException` 显式限时。
- **短读会留下"看起来成功"的洞**：fork 里 `onProgress` 累加的是**请求**长度
  （`bytessRecieved += chunkLength`）而非实收，服务端短读即进度虚高。续传偏移一律以
  `_chunks` 缓冲区实际字节数为准，完成时再校验 `downloadedBytes == totalBytes`，
  否则判"下载不完整（x/y 字节）"——**绝不相信库的进度计数**。
- **在途流必须用世代号作废**：`_generation` 递增 + 取消订阅 + `closeRemoteFile`，
  否则"暂停后继续"两条流写同一缓冲区、"取消后迟到的 completed"会存出只有尾包的坏文件。
- **0 字节与失败是两件事**：`readRemoteFileBytes` 原来失败返回 `null`，上层拿空内容
  继续 `saveFile` → 存出 0 字节文件还 toast"保存成功"。现在失败一律抛
  `RemoteReadException(kind: …)`，UI 按 `RemoteFailureKind` 给分类建议。
- **`?token=` 让后缀判定全线失效**：判定必须先过 `ArtifactRules.normalizeForSuffix`
  （剥 `?`/`#` 与结尾分隔符）。同一份后缀表在桥脚本里写了 4 遍且各自漂移，
  现在收敛为 `RESOURCE_EXT`/`TEXT_EXT` 两个 JS 常量（新增后缀两处同步：JS + Dart）。
- **渲染主路径改系统 WebView**（`lib/artifact_render_html.dart`）：
  `flutter_widget_from_html_core` 不执行脚本、外链 CSS/flex 无效，`flutter_markdown`
  无 `imageBuilder`/`onTapLink` 且不传 `baseUrl` → 报告里的截图全 404。`InAppWebView`
  `initialData` + `baseUrl` 指向隧道 origin 一次解决。原生渲染保留为"快速模式"
  （AppBar 的 html/手机图标可切）；代码类默认仍走原生（超长文件更稳）。
  原生侧补齐：横向滚动（此前长行被折行毁掉缩进）+ 行号 + `SelectionArea`
  （`flutter_highlight` 0.7.0 **没有** `selectable` 参数）。
- **CSV/JSON 必须单独分发**：`.csv` 走 MarkdownBody 会被挤成一段（Markdown 表格要 `|`），
  `.json` 缩进被吃掉。`ArtifactWebDocument.parseDelimited` 是手写解析器（引号内
  分隔符/换行、`""` 转义、CRLF、`,;\t|` 自动识别），有独立测试。
- **SVG 不能进"图片"分支**：`Image.memory` 不认 SVG，只会得到"图片解码失败"；
  `.svg` 走文本读取 + HTML 渲染。`isImageSuffix` 因此刻意不含 `.svg`。
- **PDF 保持下载**：Android WebView 不内嵌渲染 PDF，硬塞只得到空白页。
- **测试基线**：`flutter test` 现为 **112 例**（本轮新增 artifact_render_html 13 例、
  查看器布局回归 9 例、识别/下载 11 例）；`flutter analyze` 允许且仅有 third_party 的 10 条 info。
- **JS 桥是 analyze/test 的盲区**：注入脚本写在 Dart 字符串里，少个括号、分支不 `send`
  只在真机点击时暴露成"点了没反应"。`tool/check_bridges_js.mjs`（已入 CI）用假 DOM 跑
  点击分发，断言 `?token=` 后缀、file 分支带 dirs、fetch 失败带原因、含空格路径、
  `.so.N` 归资源、composer 区放行。**改桥脚本必须先过它**。
- **顶栏宽度是分配问题不是字号问题**：leading + 6 个图标把 360dp 吃光，标题只剩几像素
  （真机截图就是"文…"）。栏上只留 3 个高频动作 + ⋯ 菜单，标题显示文件名并支持
  长按复制「文件名 + 路径 + 链接」。查看器要报错就得知道自己在读哪条路——
  `ArtifactViewerScreen.path` 就是为此而加（此前它根本不知道自己读的是哪条路径）。

## 设备管理插件"模型搞不清设备"：提示词段要慢变 + 可执行 + 认人话（2026-11-27）

用户报"模型经常搞不清楚设备"。注入链路本来是通的（`systemPrompt.section()`），坏在**内容**上。四条根因，
都是机制层面的，不是模型能力问题：

- **易变字段写进了系统提示词**。旧版把电量/屏幕/锁屏/前台应用印进 section，后台 30 秒刷一次 facts，
  而 DSH 的规则是 *section 文本一变就 append 一条 `system/message`*（`dsh-system-prompt` 的
  `systemUpdates()` / `assembleSystemAdmission()`）。于是会话里同时躺着十几版互相矛盾的设备表，
  模型回看历史就引用过期那版。**现在 section 只放慢变事实**（身份/别名/通道/可用性/`adb -s` 目标），
  电量屏幕交给 `adb_devices{action:"status"|"inspect"}` 现取；采集时间用粗粒度分桶
  （30 秒内／2 分钟内／10 分钟内／已过期），否则"上次更新时间"自己就是抖动源。
  回归断言在 selftest：facts 变了 → 渲染文本必须逐字节相同。
- **给了 ID 却没说怎么用**。只印 endpoint 和序列号，模型拿型号名当 `adb -s` 参数（`adb -s 2211133C`），
  连不上就误判"设备掉线"。现在清单里每台直接给可照抄的 `-s` 目标（网络＝`IP:端口`，USB＝序列号）＋备用通道，
  并写明"型号名不能当 `-s` 参数"；`device not found` 的第一排查项就是抄错了参数。
- **人话对不上代号**。用户说"小米13"，注册表里是 `2211133C`/`M2012K11AC`。新增 `device.aliases`
  （`action:"name"` 或面板命名），进提示词「名字」列；所有入口的 `serials` 都接受
  序列号／型号／`IP:5555`／别名（`normalizeRef` 吃全角、空格、连字符），解析失败**必须回候选设备**
  （含别名与 adb 目标）——只回"没有这台设备"模型就放弃了。别名跨设备查重是硬约束：
  两个设备共用一个称呼比没别名更糟，会解析到错的机器。
- **面板 3 秒一闪**。`call2()` 每次轮询都 `setBusy` → 整排按钮反复 disabled；`PANEL_MS` 还硬编码在
  Client 里。现在节奏由 Host 下发（`list` 返回 `data.poll`，默认 `panelMs:60000`/`badgeMs:30000`，
  注意**用户 patch 层会覆盖包内默认**，`~/.dsh/profiles/web/cordis.patch.yml` 已同步改），
  后台刷新走 silent（不碰 busy），页面不可见不轮询，快照内容不变就复用旧引用不重排。

另外两个坑，改这块必须知道：

- section 必须 `interpolate: false`。设备 `notes`/型号是外部可控文本，里面出现 `{{x}}` 会让 DSH 插值
  **抛错**（`unknown prompt variable`），而这段拼进**每个会话**的系统提示词——等于全站提示词挂掉。
- `package.json` 的 `files` 少列一个 `lib/*.js`，打包安装就 `ERR_MODULE_NOT_FOUND`（历史上 `lib/args.js`
  踩过一次，这次新增 `lib/prompt.js` 同步补上；`tools/pack.mjs` 按 `files` 打包，不报错只是少文件）。
- 提示词段可自证：`adb_devices{action:"prompt"}` 回读当前注入原文（匿名可读，`curl` 也行），
  排查"模型到底看到了什么"不必再靠猜。

## 接手收尾：注入已上线 + 验证期又挖出两个硬 bug（2026-11-28 凌晨）

改动全部部署 node_modules 并重启生效，doctor 全绿，`prompt`/别名解析实测通过。两条部署纪律：

- **部署核对必须逐文件 `cmp`**：`diff -rq 源 已装 | grep -v node_modules` 会把差异行也滤掉
  （差异行文本里含 node_modules 路径），client.js 就这么漏部署了一次（00:26 的解包修正没同步）。
- `dsh web` 的启动 token 每次重启重新生成（只打在 journalctl 那一行）；写操作（name/inspect）
  认证要取**当次** token，旧 token 一律 401。

验证期挖出的两个机制 bug，都已修：

- **冷启动竞态：工具没挂上模型照旧说话**。`apply()` 同步跑时 tools 服务常未就绪；旧代码等服务
  到了也只记账不补注册（"激活窗口已过"）——重启后 `adb_devices` 整个缺席，而 doctor 判定
  `registration.tool !== 'failed'` 拿带后缀长串（'failed（…）'）做精确比较永远不成立，
  **真失败也画绿勾**。现在与路由/提示词段同款三段式（立即 → `ctx.inject` → `waitForService`），
  服务一到**真正补注册**；`registration.tool` 收敛成 'ok'/'pending'/'failed'，doctor 判 `=== 'ok'`；
  RPC 块里把 tool 记账抢改成 'ok' 的污染一并拔掉（那是面板通道，不是工具）。
- **JSON 字符串当 `names` 传 → 注册表躺脏别名**。模型把数组整成 `'["自检机","测试机A"]'`
  字符串传回，`setAliases` 按分隔符硬拆，方括号引号成了名字，注入表里躺着
  `["自检机"、"测试机A"]`。现在先试 `JSON.parse` 再走分隔符拆分；非 JSON 的
  「自检机、测试机A」照旧拆（selftest 200 项含两条例子）。

端到端证据：`/adb-devices/prompt` 匿名回读=注入原文；`测试机A` → `43328e37` → adb 目标
`100.75.247.55:5555`，称呼/目标选择全对（那台 Tailscale 当时确不在线，表里如实标"不可用"）。

## geekpro（Windows）部署事实与远控手法（2026-11-28）

给 geekpro 同步 0.1.6 插件时摸清的机器事实：

- **SSH 免密直达**：`ssh jianz@100.100.140.75`（Tailscale `liang-geekpro`，密钥已配，口令用不上）。
  默认 shell 是 cmd。
- **dsh web 不自启**：geekpro 上没有常驻 dsh web（3080 无监听），插件更新**无需重启**，下次启动自然生效。
  常驻的 node 只有 zcode-phone-server（`E:\DTXY\DSH-Phone\zcode-phone-server\server.mjs`）、ZCode、WorkBuddy。
- **插件落点**：`C:\Users\jianz\.dsh\profiles\web\node_modules\@local\dsh-device-manager`（真目录非链接）；
  用户层 patch 同目录 `cordis.patch.yml`。node 用 `C:\Program Files\nodejs\node.exe`（v20.19.5；
  `C:\nvm4w\nodejs` 这个 nvm4w 链接在 ssh 会话里 Test-Path 为 False，别信进程 Path 字段）。
- **E:\DTXY\DSH-Phone 检出勿动**：那是 Flutter 开发线，`main` 上挂着大量未提交改动（lib/*.dart 等），
  不要 pull/checkout/同步；geekpro 的插件更新只动 profile 下的已装副本。
- **远控 Windows 的坑**（都踩过一遍）：
  1. ps1 脚本必须**纯 ASCII**——PowerShell 5.1 按 GBK 读 UTF-8 文件，中文注释直接解析报错；
  2. `wmic` 已移除，进程命令行用 `Get-CimInstance Win32_Process`；
  3. ssh→cmd→PowerShell 的内联引号必碎（`& node -e "…"` 的双引号会被吞），
     一律"本地写脚本 → scp → `powershell -File` 执行"，node 侧用落盘 .mjs 而非 `-e`；
  4. 哈希对拍注意 CRLF：PowerShell 输出经 ssh 回来带 `\r`，比对前 `tr -d '\r'`。

## 装机设备事实与格式化红线（2026-12-05，仪表盘验证时摸清）

- **DSH-Phone 的 applicationId 是 `com.dshphone.dsh_phone`**（不是 `com.dgxspark.tongyilite`）。
  当前装在 **K90**（`100.75.247.55:5555`，Android 17）上，监控实例别名 DgxSpark、顶栏曲线与
  仪表盘都在 K90 验证通过。K40 上**没有** DSH-Phone。
- **K40 前台的 `com.dgxspark.tongyilite` 是另一个 app**（TongYi-Lite MiniCPM 聊天客户端），
  别把它当 DSH-Phone；`pm list packages | grep dshphone` 才是认机器的正确姿势。
- **K40 的 MIUI 拒绝 adb 安装**：`adb install -r` 报 `INSTALL_FAILED_USER_RESTRICTED`
  （"USB 安装"受限，开发者选项里那个开关）；用 VIEW intent 拉系统安装器也不弹（file:// 被静默拦）。
  K90 的 `adb install -r` 正常。给 K40 装包要么先开那个开关，要么人工在文件管理器里点装。
- **仓库 lib/*.dart 没跑过 dart format**：对它们执行 `dart format` 会产生上千行与需求无关的
  重排 diff（webview_screen/tunnel_service/host_monitor 在 HEAD 均不合规）。改代码只动逻辑、
  不顺手格式化整文件；新文件随意。验证以 `flutter analyze` + `flutter test` 为准。

## dsh-web 与插件访问规则（纪律 · 2026-12-07 用户强调 · 勿再回退）

> 这一节是**红线纪律**。我多次在 token 上"回老路"（写死 token、把 token 过期当 bug、让用户
> 手动贴 token），用户已明确纠正。以下事实与规则**永久有效**，后续任何会话都先读这里。

### 访问架构（事实，非猜测）
- 用户从 **Windows 机器经 SSH 隧道**访问 DGX 上的 dsh-web，**不是**直连。
- 用户本机隧道脚本（.bat）：`localhost:3090 → DGX 127.0.0.1:3080`（`ssh -N -L`，断线 5s 自动重连）。
- dsh-web 监听 `127.0.0.1:3080`，systemd `dsh-web.service`，启动带 `--trusted-host 100.81.83.59:3080`。
- 用户最终打开 `http://127.0.0.1:3090/?token=<TOKEN>`（3090 是本地隧道口，不是 3080）。

### token 是临时的——这是设计，不是 bug（核心）
- dsh-web **每次重启都生成新 token**，旧的立即失效。
- **用户的隧道脚本每次运行会自动**从 `journalctl -u dsh-web` 抓最新 token（脚本里那行
  `grep -o 'token=...' | tail -1` 就是干这个的）。**用户侧已闭环，token 变化不需要我处理。**

### 我绝不能做的（红线，逐条）
1. **绝不写死 token**：token 每次重启都变，写死即失效，等于没给。
2. **绝不把"token 过期/变化"当成要我修的功能 bug**：那是 dsh-web 的正常行为，用户脚本已自动处理。
3. **绝不要求用户手动复制/粘贴 token**：会打断用户已闭环的隧道流程，是倒退。
4. **绝不因 token 问题阻塞功能验证**：验证走下面的自测通道，与用户访问解耦。

### 我自测的正确通道（与 3080 解耦，勿碰任务实例）
- **3080 = 任务实例**：用户在用，**绝不随便重启**（重启要用户点头）。
- **3083 = 我的自测实例**：独立端口，随便折腾，坏了不影响用户。
- 起 3083（**必须用 tmux**，bash 工具退出会杀整个进程组，`nohup`/`setsid` 都挡不住）：
  `tmux new-session -d -s dsh3083 "cd ~ && ~/.npm-global/bin/dsh web --port 3083 --host 127.0.0.1 --no-open 2>&1 | tee /tmp/dsh-3083.log"`
- 取 token（**动态抓，永不写死**）：`grep -o "token=[A-Za-z0-9_-]*" /tmp/dsh-3083.log | tail -1 | cut -d= -f2`
- 端到端验证：无头 Chrome（`--remote-debugging-port=9445`）+ CDP，导航到 `http://127.0.0.1:3083/?token=<动态token>`，
  点侧栏"媒体"，用 `Runtime.evaluate` 查 `[data-media-page]`/`[data-media-create-kind]` 是否出现、
  `document.body.innerText` 是否含「Remote marker has no prototype method」/「数据获取失败」。

### Host 侧 .mjs 改动必须重启对应实例才生效（时间线教训）
- 插件 Host 代码（`src/*.mjs`）在 dsh-web **启动时**加载，**无热重载**；改了必须重启。
- **2026-12-07 复盘**：3080 最后一次重启在 **01:11**，而真正修复 `ed8ac0b` 是 **07:39** 才提交——
  用户之前那几十次重启**全都发生在修复存在之前**，所以不可能有任何一次生效。这不是用户操作问题，
  是时间线。**结论：修完 Host 代码，先在我自己的 3083 上重启+验证通过，再请用户重启 3080。**
- 客户端 `client.js` 走 bundle rev（文件 mtime），浏览器刷新即可，无需重启服务。
