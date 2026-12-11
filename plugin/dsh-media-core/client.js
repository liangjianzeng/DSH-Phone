// dsh-media-core · Client UI 半（M0-19 行内联/评审卡 + M1-11 右栏页签/Settings/dock）
// ────────────────────────────────────────────────────────────────────────────
// 浏览器 artifact：`window.__ModuleLoader__.load({ id, factory(require){…} })`
// （templates/decoration/client.js 范式）。factory 只从浏览器模块表取 `react`，
// **不 require 任何宿主 Client 包**（判据：零 require('@deepseek-ai/\u002a')）。
//
// 占用面（槽位实名 2026-12-05 经 cordis_inspect client/Slots/listSubTree 现取现核，
// docs/archive/build-plan-m0.md Day 25 要求；与实时不符即停等，不照抄文档）：
//   ① `tool.call.toolview`（keyed by wire name，scope session）：五个 media_* 工具（2026-12-09 W4 media_scene 入对称面）
//      的行内联渲染 —— 图像缩略 / 音频条 / 视频首帧 + 进度。key 集合与
//      src/client/ui-manifest.mjs 的 MEDIA_TOOL_NAMES 逐字一致（判据机检对账）。
//   ② `media.review` 评审卡：本插件经 `ctx.actionCards.register({ action, locale, Body })`
//      把评审卡 Body 挂进 actionCards 共享卡片框架；框架本体注册在
//      `conversation.chat.turnTail`（@deepseek-ai/dsh-client-ui-action-cards 的
//      src/client/mount.ts 实证），所以本插件在评审卡槽位上的占用形态就是这条
//      actionCards 注册（verbs：accept / reroll / variation / publish / retry-with-model）。
//   ③ M1-11 新增（2026-12-05 再次 cordis_inspect 现取核实，判据子智能体 m11-criteria
//      同日交叉核对）：
//      · 右栏四页签：tab type 定义经 `ctx.sidebarRightTabs.register({id, kind, title})`
//        （docs/subsystems/sidebar-right.md "Tab-type registration"），body 注册在
//        `sidebar.right.pane.tab`（keyed，scope session，key＝定义 id），title 注册在
//        `sidebar.right.pane.tab.title`（同 key）。页签 key：assets/queue/services/models。
//      · Settings 页：`settings.section`（list，scope root，经 settings.section.view
//        factory 渲染），页 id：provider / fleet / quota；provider 凭据卡进
//        `settings.models.provider-card`（keyed，scope root，key＝settings 命名空间）。
//      · composer dock 轻控件：`conversation.composer.dock`（list，scope session）。
//   ④ 全部注册挂在插件自身 ctx 上（slots.inject / register / actionCards.register /
//      sidebarRightTabs.register 的注册随插件卸载移除，判据：卸载后槽位无占用）；
//      actionCards 缺席时本插件整体不激活（cordis inject 语义），不会半激活。
//
// 数据面（M1-11 判据"面板与 media_service{action:"list"} 返回逐字段一致"的取数通道）：
//   判据侧（m11-criteria 2026-12-05 情报）把"projection wire.view"等价落地为
//   "数据源走四工具同一批 Host 方法（callHost），不直连 storageDomain/ctx.jobs"。
//   本半只经一条路取数：`ctx.remote` 的 `media` 命名空间（Remote 命名空间由 Host 侧
//   dsh-media-core 暴露，与 kernel.callHost 同名同批）。Host 侧未落地/未下发/调用失败
//   时，面板把缺失字段渲染成"未知"而非 0（未知≠0 纪律），不编数、不直连任何存储。
//
// 纪律（practices.md §UI）：样式只用 `--dsw-alias-*` 宿主主题 token（真实 token 名
// 2026-12-05 从已发布 client-ui-* 源码取：label-primary/secondary、border-l1/l2、
// bg-layer-1/2、bg-base、state-success/warn/error-primary）；不 iframe、不碰
// document.body、不读 storageDomain（Host 侧概念）、不 append 第二应用。
// 文案走 Client locale 服务（ctx.locale.register，命名空间 mediaReview，zh/en 两组；
// 与 creation-recommendations 的 mount.ts 同范式）。
window.__ModuleLoader__.load({
  id: '@local/dsh-media-core',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    // hooks（2026-12-06 面板数据缝修复）：MediaTabBody 有状态外壳需要这四个。
    // 生产走真 react（浏览器模块表）；验收 fakeReact 无 hooks ⇒ 回退保证组件
    // 直调不炸（降级语义：初值＝props.data、effect 不跑、ref/callback 透传）。
    const useState = React.useState || ((init) => [typeof init === 'function' ? init() : init, () => {}]);
    const useEffect = React.useEffect || (() => {});
    const useRef = React.useRef || ((init) => ({ current: init }));
    const useCallback = React.useCallback || ((fn) => fn);

    // ── 常量（与 src/client/ui-manifest.mjs 同源；判据逐字对账）─────────────
    const PLUGIN_ID = '@local/dsh-media-core';
    const LOCALE_NS = 'mediaReview';
    const TOOL_NAMES = ['media_generate', 'media_job', 'media_asset', 'media_service', 'media_scene'];
    // 2026-12-09 W4：media_scene 入客户端占用对称面（M0-19）。其 toolview 走通用 block 推导
    // 内联视图（mediaInlineModel：无 kind ⇒ 诚实 pending 态，不猜内容）；场景创作主面在
    // 创作页签子页签＋资产页签模式芯片，本占用只保证「工具定义↔客户端占用键」双射在册。
    // 评审卡 verb——既有族（评审 v1.0 钉死，**逐字保留**；ReviewCardBody 按钮行消费，
    // data-verb 锚点；m0_core 判据：五 verb 按钮集合逐字一致）。
    const REVIEW_VERBS_BASE = ['accept', 'reroll', 'variation', 'publish', 'retry-with-model'];
    // W4③（2026-12-09）场景拍板卡 verb 扩展清单（**additive 尾插**，既有五 verb 不动）：
    // confirm-cast＝定妆候选拍板 / fix-anchor＝首帧锚点固化拍板 / confirm-film＝收片拍板。
    const SCENE_GATE_VERBS = ['confirm-cast', 'fix-anchor', 'confirm-film'];
    // verb 总表（消费点：SceneGateCardBody 动词标签分流＋注册区逐 verb 注册卡体）。
    const REVIEW_VERBS = REVIEW_VERBS_BASE.concat(SCENE_GATE_VERBS);

    // M1-11：右栏页签（key＝tab type 定义 id＝kind；与 m11-criteria 钉死的字面量一致）
    const TAB_ASSETS = 'assets';
    const TAB_QUEUE = 'queue';
    const TAB_SERVICES = 'services';
    const TAB_MODELS = 'models';
    // P0（2026-12-06）：创作页签——面板内一键生成，喂指令给当前会话 agent
    const TAB_CREATE = 'create';
    const TAB_DEFS = [
      { id: TAB_CREATE, kind: TAB_CREATE, title: 'Create' },
      { id: TAB_ASSETS, kind: TAB_ASSETS, title: 'Assets' },
      { id: TAB_QUEUE, kind: TAB_QUEUE, title: 'Queue' },
      { id: TAB_SERVICES, kind: TAB_SERVICES, title: 'Services' },
      { id: TAB_MODELS, kind: TAB_MODELS, title: 'Models' },
    ];
    // M1-11：Settings 三页（provider 凭据 / fleet / 配额）
    const SETTINGS_IDS = ['provider', 'fleet', 'quota'];
    // M1-11：provider 凭据卡（settings.models.provider-card 的 key＝settings 命名空间；
    // Host 侧凭据域按 LLM provider 命名空间发卡，本插件以 media 命名空间挂一张卡）
    const CREDENTIAL_CARD_KEY = 'media';
    // M1-11：composer dock 轻控件
    const DOCK_ID = 'media-queue';
    // 2026-12-06：左侧栏入口 + 主区域媒体页（与 src/client/ui-manifest.mjs 同源；
    // LEFT_PANEL_ID 必须与 main 面板 key 逐字相等 —— 宿主 sidebar 按 id 调
    // layout.selectPanel(id)，MainPanel 按 entryKey 派发，不等即 "not registered"）
    const LEFT_PANEL_SLOT = 'sidebar.panellist';
    const MAIN_SLOT = 'main';
    const LEFT_PANEL_ID = '@local/dsh-media-core:media';
    // M1-11：数据面 Remote 命名空间与 Host 方法（与 src/tools/index.mjs callHost 同批）
    const REMOTE_NS = 'media';
    // 功能 B（2026-12-07）：+config（图形化配置 CRUD 数据缝，Host 侧 kernel.configApi）。
    // 2026-12-09 W4：+scene（场景状态机数据缝，Host 侧 kernel.callHost('scene') 拦截）。
    const REMOTE_METHODS = ['job', 'asset', 'service', 'config', 'scene'];

    // ── P1-3（2026-12-08）：fetch 后备通道 ─────────────────────────────────
    // remote.media 主路缺席/抛错时退回 Host 的 /media/panel HTTP 路由
    // （src/core/panel-route.mjs）。只读闭集与 Host 侧 PANEL_READ_ONLY 逐字同源
    // （判据对账两边集合）：GET 走 query，其余一律 POST JSON 体。
    const PANEL_BASE_DEFAULT = '/media/panel';
    const PANEL_BASE_STORAGE_KEY = 'mediaPanel.baseUrl';   // localStorage 覆盖（端口转发/代理场景）
    const FETCH_READ_ONLY = new Set([
      'job.list',
      'asset.list',
      'service.list', 'service.models', 'service.status',
      'config.list', 'config.capabilities', 'config.fleet', 'config.quota',
    ]);

    // ── P1-4（2026-12-08）：近实时更新的节奏常量（device-manager 同款）──────
    // 间隔优先取服务端下发的 data.poll.panelMs / badgeMs（Host tools/index.mjs
    // job list 随附），这两个常量只是读不到时的兜底；MIN_* 是夹取下限——服务端
    // 下发畸形值（字符串/0/负数/过小）时不许把面板打成每秒刷新。
    const PANEL_MS = 60_000;
    const BADGE_MS = 30_000;
    const MIN_PANEL_MS = 5_000;
    const MIN_BADGE_MS = 10_000;

    /** 服务端下发的间隔可能是 undefined/字符串/0/负数 ⇒ 一律夹到合法区间（纯函数，判据直测）。 */
    function clampMs(value, fallback, min) {
      const num = Number(value);
      if (!Number.isFinite(num) || num <= 0) return fallback;
      return Math.max(min, Math.round(num));
    }

    /** document 可能不存在（SSR/Node 判据环境），取不到就当作可见，别抛异常。 */
    function isPageHidden() {
      try {
        return typeof document !== 'undefined' && document.hidden === true;
      } catch {
        return false;
      }
    }

    // ── 2026-12-09 W10：Provider/模型**显示**标签本地化（用户点名"界面这里显示是英文一会改好"）──
    // 登记名仍是身份（sha 对表/配方查找用原值，value 不变）；本表只改 option 显示文本。
    // 未在册 ⇒ 回落原名＋挂 data-media-label-miss 锚点（漂移可见，不造词、不吞）。
    const PROVIDER_LABEL = {
      'video-gen': '视频生成', 'music': '音乐生成', 'comfyui-image': '图像生成',
      'voice-kokoro': '配音克隆', 'supertest': '配音测试',
    };
    const MODEL_LABEL = {
      'minimax-h3-fl2va-int8': 'MiniMax H3 视频（int8 量化）',
      'ltx-2.5-22b-distilled-nvfp4': 'LTX 2.5 视频（NVFP4 蒸馏）',
      'acestep-v15-turbo': 'ACE-Step 1.5 Turbo（音乐）',
      'qwen-image-2.1-turbo-gguf-q5km': 'Qwen-Image 2.1 Turbo（图像）',
      'kokoro-82m': 'Kokoro 82M（配音）',
    };
    const labelAttrs = (map, key) => (map[key] ? {} : { 'data-media-label-miss': key });

    const DICT = {
      en: {
        thumbnail: 'image asset', audio: 'audio asset', video: 'video first frame', svg: 'vector asset',
        pending: 'awaiting artifact…', progress: 'progress',
        // M1 升级（2026-12-09）：行内联形态按真实数据定形后新增的通用形态与状态词
        asset: 'media asset', job: 'job',
        stateRunning: 'running', stateError: 'failed', stateStopped: 'stopped',
        accept: 'Accept', reroll: 'Reroll', variation: 'Variation', publish: 'Publish',
        retryWithModel: 'Retry with model', reviewTitle: 'Review this generation',
        // P1-9（2026-12-08）：retry-with-model 选择面（provider/model payload）
        retryKeepProvider: 'Same as original run', retryConfirm: 'Retry', retryCancel: 'Cancel',
        // M1-11 页签/面板
        assetsTitle: 'Assets', queueTitle: 'Queue', servicesTitle: 'Services', modelsTitle: 'Models',
        svcProbe: 'Probe', svcProbing: '…', svcProbed: 'Probe ok', svcProbeFailed: 'Probe failed',
        // P1-4（2026-12-08）：队列取消按钮（非终态行才渲染；job{cancel} 幂等）
        cancelJob: 'Cancel', cancelBusy: '…', cancelFailed: 'Cancel failed', cancelDone: 'Cancel sent',
        // P0（2026-12-06）：创作页签
        createTitle: 'Create', createKind: 'Kind', createPrompt: 'Prompt', createNegative: 'Negative',
        createVariants: 'Variants', createSubmit: 'Generate',
        createSubmitting: 'Sending to session…', createSent: 'Request sent to this conversation — confirm the approval card to run, then track progress in the Queue tab.',
        createSentCreated: 'Recent conversations are busy — request sent to a new media session. Confirm the approval card there to run, then track progress in its Queue tab.',
        createSendFailed: 'Send failed', createNoSession: 'No active session — open a conversation first.',
        // 2026-12-07：注册表驱动的类型/后端选择
        createProvider: 'Provider', createAuto: 'Auto (pick by kind)',
        createModel: 'Model', createModelAuto: 'Default (provider registered)',
        // P1-1（2026-12-08）：扩字段——providerParams 动态参数 / 构图 / seed
        // UX 打磨（2026-12-09 lead 差距清单 G-2）：标题加"很少动"人话注记。
        createParamsTitle: 'Provider parameters (rarely touched)', createCompositionTitle: 'Composition (video)',
        createDuration: 'Duration (s)', createSeed: 'Seed',
        createModeTitle: 'Mode & recipe', createModeHint: 'Available modes: {modes} — mode derives from kind + ref image + recipe, not hand-picked',
        // 2026-12-09 fusion control: mode segment labels + t-mode ref hint.
        mode_t2v: 'Text→video', mode_i2v: 'Image→video', mode_t2i: 'Text→image', mode_i2i: 'Image→image', mode_r2v: 'Ref→video',
        createRefModeHint: 'Current mode needs no ref image — switch to an image-ref mode to pick one',
        createRefLabel: 'Ref image (mode source)', createRefHint: 'Pick/upload an image ⇒ switches to a ref recipe; omitted W×H ⇒ derived from source aspect',
        createRefNone: 'No ref', createRefEmpty: 'Repo has no image assets — upload or capture one',
        createRefUnsupported: 'This backend declares no ref recipe (i2v/i2i not landed)', createR2vUnsupported: 'r2v: no engine declares it (maxRefs=1) — not opened',
        // 2026-12-11 SVG（Unlimited-SVG 图片重绘）：源图＝重绘对象；prompt 可选（触发词 SVG:）；温度分档 guidance（插画 temp 0 循环）。
        createSvgPromptHint: 'Optional — leave empty for pure vectorization (model trigger "SVG:"); or give a short instruction',
        createSvgNeedSource: 'SVG redraw needs a source image — pick or upload one below',
        createSvgRefHint: 'Pick/upload the image to redraw into an editable layered SVG',
        createSvgTempHint: 'Temperature: CAD/charts 0–0.3; photos/illustrations 0.5–0.8 (temp 0 loops 10k+ tokens on illustrations)',
        // 2026-12-09 r2v：多选提示＋计数＋<Picture i> 约定（节点 description：prompt 用 <Picture i> 按序指名参考图，1-based）。
        createRefR2vHint: 'r2v: pick reference images (subject refs, not first frames) — refer to each in the prompt as <Picture 1>, <Picture 2>… in order',
        createRefMultiSelected: 'Selected {n}/{max} reference images',
        createRefMaxHit: 'Up to {max} reference images — deselect one first',
        createRefUpload: 'Upload', createRefCamera: 'Camera', createRefReset: 'Reset', createRefRefresh: 'Refresh',
        createRefImageOnly: 'Image only (got {got})', createRefNoSeam: 'Ingest seam absent — remote media unavailable',
        // 2026-12-09 user request: APK photo-bridge ingest arming hint (tap App camera/gallery; image goes to asset library, not composer).
        createRefAppArmed: 'Ready: tap the App camera/gallery button — the image goes straight into the asset library and gets selected (not the composer)', createRefAppCancel: 'Cancel wait',
        // 2026-12-09 user request: explicit ingest-success feedback (dims + source).
        createRefIngested: '✓ Ingested & selected: {w}×{h} (source: {src})',
        // 2026-12-09 delete-failed root cause: surface per-asset gc results honestly.
        deleteInUse: 'Referenced by, delete denied — referrers: ', deleteForce: 'Force delete',
        deleteSkipped_NOT_FOUND: 'Asset no longer in index (already deleted?)',
        deleteSkipped_ALREADY_TOMBSTONED: 'In trash (physical purge after TTL)',
        createRefIngesting: 'Ingesting…', createRefDerived: 'Selected {w}×{h} ⇒ derived from source aspect on submit (long edge ≤1152, 32-grid)',
        resDerivedFollow: 'Follows reference image ratio {w}×{h} (long edge capped 1152, 32-grid)',
        resDerivedExplicit: 'Your resolution {w}×{h} wins — overrides reference ratio',
        resConflictWarn: 'Different ratio than the reference image: it will be cropped/stretched to fit',
        resFollowRef: 'Follow reference ratio',
        createNoCaps: 'No provider registered yet — open the media panel (left sidebar) → Services tab → "+ Add service" (built-in type catalog: pick a type, fill the service address — effective immediately, no restart). Kinds shown are fallback candidates only.',
        createCapsFailed: 'Capability lookup failed — kind list may be stale', createCapsOffline: 'Capability feed not connected — kind list is a fallback candidate set.',
        createHint: 'Fills this conversation as a media_generate request; the approval card (egress/cost) still requires your confirmation. Track progress in the Queue tab.',
        providersSection: 'Providers', fleetSection: 'Fleet', quotaSection: 'Quota',
        fleetSource: 'data source: {s}',
        refresh: 'Refresh', noData: 'No data yet (data source not connected)', emptyList: 'Empty list',
        summaryPending: 'summary not fetched', truncated: 'list truncated',
        totalLabel: 'total: {n}', cachedLabel: 'cached: {v}',
        downloadLabel: 'Download', previewLabel: 'Preview', playbackNote: 'Online playback', noPreview: 'No preview',
        // 2026-12-09 user request: asset deletion (two-step confirmation — first click shows confirm question, second click actually deletes).
        deleteLabel: 'Delete', deleteConfirmQ: 'Delete?', deleteConfirmBtn: 'Confirm delete', deleteCancel: 'Cancel', deleteBusy: 'Deleting…',
        credentialSet: 'configured (value not shown)', credentialUnset: 'not configured',
        // 功能 B（2026-12-07）：图形化配置（provider/模型/凭据 CRUD）
        cfgProviders: 'Providers', cfgModels: 'Models', cfgCredentials: 'Credentials',
        cfgAddProvider: '+ Add provider', cfgAddModel: '+ Register model', cfgAddCredential: '+ Add credential', cfgRef: 'Key name', cfgName: 'Name',
        cfgSpec: 'Module path', cfgBaseUrl: 'Base URL', cfgModel: 'Model', cfgSha256: 'sha256',
        cfgLaunchCmd: 'Launch command (managed)', cfgProbePath: 'Ready probe path', cfgProbeExpect: 'Ready probe expect',
        svcStart: 'Start', svcStop: 'Stop', svcStarting: '…', svcStopped: 'stopped', svcStarted: 'started', svcActionFailed: 'Action failed',
        cfgLicense: 'License', cfgSave: 'Save', cfgCancel: 'Cancel', cfgRemove: 'Remove',
        cfgRegistered: 'registered', cfgNotRegistered: 'not registered',
        cfgSaveFailed: 'Save failed', cfgSecretNote: 'Secrets go to the credential store; only the key name is kept here.',
        // 2026-12-11「开箱可配置」：内置类型目录 + 已知权重目录 + 空态引导
        //（目录数据经 config.list 的 providerTypes/knownModels 下发；标签按 id 对表）。
        cfgType: 'Type', cfgTypeCustom: 'Custom (advanced)',
        cfgTypeHint: 'Built-in types auto-fill the module path & defaults; pick Custom to hand-write spec for other backends',
        'cfgTypeId_comfyui-image': 'ComfyUI image (t2i/i2i)',
        'cfgTypeId_video-gen': 'Video gen (ComfyUI h3/ltx)',
        cfgTypeId_music: 'Music (ACE-Step)',
        cfgTypeId_voice: 'Voice (Kokoro TTS)',
        cfgModelKnown: 'Known weights (click to fill):',
        cfgAutoModelNote: 'On save, this model\'s sha256/license will be auto-registered from the known-weights catalog (provenance in the catalog note)',
        cfgAutoModelDone: 'Model "{m}" auto-registered from the known-weights catalog (sha256/license facts from the catalog note)',
        cfgSetupHint: 'No backend service configured yet. Click "+ Add provider" above: pick a built-in type, fill the service address (a local or remote existing service — e.g. http://127.0.0.1:8188 or a Tailscale address). Saving takes effect immediately, no restart. Known weights: sha256/license fillable from the catalog in one click.',
        cfgNoSvcHint: 'No service configured yet — click "+ Add service" above: pick a built-in type, fill the address to connect a local/remote existing service (effective on save, no restart).',
        cfgNoModelHint: 'No model registered yet — click "+ Register model" above: known weights fill sha256/bytes/license from the catalog in one click.',
        // 2026-12-11 面板内配置（用户裁决：查询列表与设置不割裂）：服务/模型页签就地增删改。
        cfgAddService: '+ Add service', cfgEdit: 'Edit',
        cfgRegisteredSection: 'Registered models (deployment-side)',
        cfgRegisteredNote: 'Registrations are the deployment-side truth for the persist gate (media_models); the list above is service-side observation (present/last seen) — two sources, neither impersonates the other.',
        cfgNoObservedHint: 'No service-side models reported yet — deployment-side registrations are below under "Registered models".',
        // dock 紧凑化（2026-12-06 用户裁决：手机端挤压，只留图标+计数）：
        // dockQueue 不再作可见文本，改作无障碍标签（aria-label）；可见文案＝图标+数字
        dockQueue: 'media queue',
        panelTitle: 'Media', backToChat: 'Back to chat',
        // 批次 A（2026-12-08 UX 全面优化）：列表人性化——字段标签/友好标题/列表工具
        fieldMissing: 'unknown',
        fldRunId: 'Run', fldState: 'State', fldKind: 'Kind', fldProvider: 'Provider',
        fldExternalId: 'External ID', fldUpdatedAt: 'Updated', fldId: 'ID',
        fldRunning: 'Running', fldEndpoint: 'Endpoint', fldLanes: 'Lanes',
        fldObservationOnly: 'Obs. only', fldContainment: 'Containment', fldMode: 'Mode',
        fldModel: 'Model', fldSha256: 'Fingerprint', fldPresent: 'Present',
        fldBytes: 'Size', fldLastSeenAt: 'Last seen', fldMime: 'Format',
        fldWidth: 'Width', fldHeight: 'Height', fldDurationMs: 'Duration',
        fldTruth: 'Truth', fldCompliance: 'Compliance', fldAiLabel: 'AI label',
        fldWatermark: 'Watermark', fldVisibility: 'Visibility', fldRef: 'Key name',
        fldFailure: 'Failure', fldStub: 'Stub', fldPlaceholder: 'Placeholder',
        fldKindStub: 'Kind stub', fldDegradation: 'Degradation',
        yesLabel: 'yes', noLabel: 'no',
        copyLabel: 'copy', copiedLabel: 'copied',
        sortLabel: 'Sort', sortTimeDesc: 'Newest first', sortTimeAsc: 'Oldest first', sortName: 'By name',
        filterLabel: 'Filter', filterAll: 'All',
        searchPlaceholder: 'search…',
        pageLabel: 'page {a}/{b}', prevPage: '‹ prev', nextPage: 'next ›',
        noSearchHit: 'no matches',
        loadFailedLabel: 'Load failed', loadingLabel: 'loading…',
        titleImage: 'image', titleVideo: 'video', titleMusic: 'music', titleVoice: 'voice', titleTrain: 'training', titleAsset: 'asset',
        // 批次 B/D（2026-12-08）：分辨率档位 + 提交前预估
        createResTitle: 'Resolution', createResPreset: 'Preset', createResCustom: 'Custom (W×H)',
        createResUnsupported: 'This provider does not expose resolution controls',
        createWidth: 'Width', createHeight: 'Height',
        estLabel: 'Estimate', estWall: 'time ~{v}', estVram: 'VRAM ~{v}', estUnobserved: 'unobserved',
        seedHint: 'empty = provider default (ComfyUI derives from idempotency key; cloud-direct ignores it)',
        promptCount: '{n} chars',
        removeConfirm: 'Remove this item?',
        openMediaLabel: 'open media panel',
        createPromptEmpty: 'prompt is required',
        createNegativeHint: 'excludes unwanted elements from the image',
        createPathHint: 'path required',
        createResPresetHint: 'preset tiers of the registered recipe; explicit W×H overrides the preset',
        // 批次 F（2026-12-08）：创作页默认值/快捷档位/参数标签人性化（"裸奔"根治）
        ppSteps: 'Steps', ppCfg: 'CFG', ppSampler: 'Sampler', ppScheduler: 'Scheduler', ppTemperature: 'Temperature', ppMaxTokens: 'Max tokens',
        ppDenoise: 'Denoise', ppSeed: 'Seed', ppBatch: 'Batch', ppFilenamePrefix: 'Filename prefix',
        ppRecipeId: 'Recipe ID', ppPreset: 'Preset', ppEngine: 'Engine',
        ppLength: 'Frames', ppFps: 'FPS (frames/s)',
        ppFrameRate: 'Frame rate', ppNegative: 'Negative', ppAudioFrames: 'Audio frames',
        ppAudioFrameRate: 'Audio frame rate', ppLoraStrength: 'LoRA strength', ppVaeVideo: 'Video VAE',
        ppVideoCfg: 'Video CFG', ppAudioCfg: 'Audio CFG', ppSigmas: 'Sigmas',
        ppRefImageSize: 'Ref image size (match|max)',
        ppLyrics: 'Lyrics', ppDurationS: 'Duration (s)', ppBpm: 'BPM',
        ppInferenceSteps: 'Inference steps', ppThinking: 'Thinking', ppGuidanceScale: 'Guidance scale',
        ppKeyScale: 'Key scale', ppTimeSignature: 'Time signature', ppVocalLanguage: 'Vocal language',
        ppBatchSize: 'Batch size', ppAudioFormat: 'Audio format',
        ppReferenceAudioPath: 'Reference audio path', ppSrcAudioPath: 'Source audio path',
        ppQuality: 'Quality', ppSize: 'Size', ppStyle: 'Style',
        ppVoice: 'Voice', ppSpeed: 'Speed', ppRawPrompt: 'Raw prompt', ppPrompt: 'Prompt',
        resChipsLabel: 'Common sizes', durChipsLabel: 'Quick duration',
        resFollowChip: 'Follow reference image {w}×{h}',
        resRatioLabel: 'Screen ratio',
        resCustomChip: 'Custom',
        resRecipeLine: 'Current recipe: {e} · {m}',
        resRecipeAuto: 'Engine not selected ⇒ h3/ltx auto-picked on submit by reference; ratio follows reference by default',
        resI2vFollow: 'Generated video matches reference image ratio (reference = first frame)',
        resR2vMatch: 'Keep ratio (match, default)',
        resR2vMax: 'Hi-res tier (max · short edge 2048 · slower)',
        resT2vDefault: 'Engine default {w}×{h}; ratio chip or custom overrides',
        chip1to1: 'square 1:1', chip4to3: 'landscape 4:3', chip3to4: 'portrait 3:4', chip16to9: 'wide 16:9', chip9to16: 'tall 9:16',
        resFollowPreset: 'follows the preset tier', timeUnobserved: 'no time record',
        fpsChipsLabel: 'Frame rate', vocalChipsLabel: 'Vocal language',
        musicChipsTitle: 'Music settings',
        seedRandom: 'Random', defaultPlaceholder: 'default {v}',
        // UX 打磨（2026-12-09 G-2）：计数并入按钮文案（{n} 占位），收起态独立词。
        ppMoreToggle: 'more params ({n})', ppLessToggle: 'less',
        resQualityLabel: 'quality', resQualitySd: 'SD', resQualityHd: 'HD',
        framesNote: '~{n} frames @ {fps}fps — server snaps to its frame grid',
        resStep32Hint: 'width/height should be multiples of 32 (server frame-grid snapping)',
        videoResAutoHint: 'h3 default 832×480 · ltx default 512×512',
        // W5-W8（2026-12-09）：场景创作（SceneStudio）词表——en/zh 对称，不许硬编码绕过 i18n。
        createModeStd: 'Standard', createModeScene: 'Scenes',
        sceneStudioTitle: 'Scene Studio',
        sceneSeamAbsent: 'Scene data seam not connected — remote media scene unavailable',
        sceneMyScenes: 'My scenes ({n})',
        sceneContinue: 'Continue', sceneView: 'View', sceneStalled: 'stalled',
        sceneGateApprove: 'Approve', sceneP2Planned: 'P2 planned',
        sceneCreate: 'Create', sceneStepsUnit: 'steps',
        // UX 打磨（2026-12-09 G-2/G-6）：内部纪律话改用户话——P2 说明讲"先做什么"，
        // 不再暴露"注册表 steps 为空/不假实现"内部口径。
        scenePlannedNote: 'P2 planned: single-episode quality chain comes first; multi-episode format is for later discussion.',
        sceneBoardSave: 'Save storyboard', sceneBoardSubmit: 'Submit storyboard',
        sceneBoardAddRow: '+ Add shot', sceneBoardRemove: 'Remove', sceneAnchorAdd: 'Add anchor',
        sceneShotPlaceholder: 'one-line shot description',
        sceneShotGenerate: 'Generate', sceneShotAttach: 'Attach take', sceneShotReview: 'Review pass',
        sceneNoRows: 'Storyboard empty — go back to the board step and fill it first.',
        sceneBack: 'Back', sceneAdvance: 'Advance', sceneChargeBtn: 'Charge',
        sceneActionFailed: 'Action failed', sceneFormSave: 'Save',
        sceneCostLabel: 'cost (gpuMs)',
        sceneSongEmpty: 'No audio assets in library — generate music first (music scene or Standard tab).',
        sceneCastLabel: 'Character source image',
        sceneConsentNote: 'Live-action consent: used only for this role generation, not for training (72h TTL, re-collect after expiry).',
        scenePortraitGenerate: 'Generate portrait clip', scenePortraitAnchor: 'Solidify as anchor',
        scenePortraitNoCast: 'Pick a character image in the cast step first (i2v first frame).',
        sceneFramesEmpty: 'No role=frame assets yet — generate a portrait clip first.',
        sceneCriteriaTitle: 'Film criteria',
        sceneCriterionLength: 'Length: |film − Σ shot durations| ≤ 0.5s (ffprobe measured)',
        sceneCriterionFace: 'Identity: per-shot frames pass the gate, mean ≥ threshold (real distribution)',
        sceneCriterionCompliance: 'Compliance: ai_label, subtitle lexicon, no engine names user-facing',
        sceneCriterionLedger: 'Ledger: Σdelta == balance, quote snapshot hash matches actual charge',
        sceneScriptLabel: 'Script',
        sceneMusicIntent: 'Intent', sceneMusicStyle: 'Style / voice', sceneMusicLyrics: 'Lyrics / structure',
        sceneEmptyList: 'No scenes yet — pick a type card to create, or switch back to Standard.',
        sceneLoading: 'Loading scene data…',
        sceneNoImages: 'No image assets — anchor/frame pickers are empty',
        sceneAssetsEmpty: 'Asset library empty',
        sceneGateUserHint: 'This step needs your approval — the decision stays with the human (the agent may fill or suggest, never approve for you).',
        sceneGateShotHint: 'Shot gate: per-shot review; advancing records the decision.',
        sceneCompletedNote: 'Scene completed — artifacts live in the Assets tab.',
        sceneSaveOk: 'Saved', sceneAdvanced: 'Advanced', sceneCreated: 'Scene created',
        // W4③（2026-12-09）：场景拍板卡 verb 标签＋卡体词（en/zh 对称，不许硬编码绕过 i18n）。
        verbConfirmCast: 'Confirm cast', verbFixAnchor: 'Fix anchor', verbConfirmFilm: 'Confirm film',
        sceneGateNoScene: 'Scene context missing (no sceneId provided) — cannot approve from here; open the approval card from within the scene.',
        fldScene: 'Scene', fldStepId: 'Step', fldSceneType: 'Type',
        // W1⑦（2026-12-09）：资产 TAB 模式/role 过滤词表（role 词表与 src/core/asset-index.mjs ROLE_VALUES 同源）。
        assetModeStandard: 'Standard grid', assetModeScene: 'Scene groups',
        assetRoleEmpty: 'No assets with this role',
        assetSceneUnbound: 'Not bound to a scene',
        assetSceneTypeMissing: 'Type badge unavailable (scene data seam not connected)',
        assetRoleNoField: 'List carries no role field — role filter unavailable here',
        // UX 打磨（2026-12-09 G-2）：role 芯片显示文本改人话（data 值＝词表原值不动，机检锚点保留）。
        roleSource: 'source', roleAnchor: 'anchor', roleKeyframe: 'keyframe', roleTake: 'take',
        roleFilm: 'film', roleStandard: 'standard', roleFrame: 'frame',
        // ── UX 打磨（2026-12-09 lead 差距清单 G-1/G-2/G-3/G-5）：新词 en 侧（与 zh 逐键对称）──
        // G-1 分镜步空态指向动作（加镜引导）；shoot 步仍用 sceneNoRows（先回分镜步）。
        sceneNoRowsBoard: 'Storyboard is empty — tap "+ Add shot" to start filling in; save, then submit.',
        // G-2 步骤条 gate 说明人话化（user/shot/auto 三态；词表外回落原值）。
        sceneGateNeedYou: 'your approval needed', sceneGateShotShort: 'per-shot review', sceneGateAutoShort: 'automatic',
        // G-2 状态徽章：live ⇒ 可用（枚举其余原值呈现，UI 不造词）。
        sceneStatusLive: 'ready',
        // G-3 场景 home 四卡一句话适用说明。
        sceneCardDescVideoFree: 'Single-shot free creation, optional first-frame lock',
        sceneCardDescMv: 'Lyrics + storyboard + film chain',
        sceneCardDescMusic: 'Instrumental music generation',
        // w17-theater（2026-12-09 Q7 拍板 ⇒ live）：卡描述从 P2 占位口径改五步链口径。
        sceneCardDescTheater: 'Multi-episode drama chain: outline → boards → shoot → review → film',
        // G-3 标准创作表单顶部示例提示（提交语义已有 createHint 说明行，不重复）。
        createExampleHint: 'Try: "a shiba inu wearing glasses, sunlight by the window" / negative: blurry, extra fingers',
        // G-2 扣账旁 gpu 口径人话化（占位＋非法输入提示）。
        sceneCostPlaceholder: 'generation GPU cost (ms)', sceneCostInvalid: 'charge needs a GPU cost (ms) greater than 0',
        // G-5 phone 形态资产面板折叠条（{n}＝资产数）。
        // 2026-12-09 UX 施工（用户「过滤筛选项怎么搞到一块」）：资产筛选工具条分组小标签
        // （视图/角色/类型/排序/搜索）——en/zh 逐键对称。
        filterViewLabel: 'View', filterRoleLabel: 'Role', filterTypeLabel: 'Type',
        filterSortLabel: 'Sort', filterSearchLabel: 'Search',
        // ── w17-theater（2026-12-09）：剧场 · 短剧多集链词表（Q7 拍板 ⇒ P2 占位推翻，live）——与 zh 侧逐键对称。
        sceneTheaterEpAdd: '+ Add episode',
        sceneTheaterLoglinePlaceholder: 'one-line logline for this episode',
        sceneTheaterOutlineSave: 'Save outline',
        sceneTheaterOutlineApprove: 'Approve outline',
        sceneTheaterOutlineEmpty: 'No episodes yet — add at least one episode and write its logline.',
        sceneTheaterEpisode: 'Episode {n}',
        sceneTheaterBoardSave: 'Save episode board',
        sceneTheaterBoardSubmit: 'Submit chain boards',
        sceneTheaterBoardEpEmpty: 'This episode has no board rows yet — tap "+ Add shot".',
        sceneTheaterAnchorInheritHint: 'The anchor picker also lists anchors adopted in earlier episodes (cross-episode face lock).',
        sceneTheaterAdoptAnchor: 'Adopt as anchor (later episodes may reference)',
        sceneTheaterInheritedAnchors: 'Cross-episode anchors (viewRefs baseline)',
        sceneTheaterL2Hint: 'L2 face-lock scoring is a VLM call — it consumes session quota, not free.',
        sceneTheaterFilmAttach: 'Attach episode film',
        sceneTheaterChainOverview: 'Episode chain overview',
        sceneTheaterChainNoFilm: 'no film yet',
        sceneTheaterChainStats: 'boards {b} · takes {t} · anchors {a} · films {f}',
        sceneTheaterFilmApprove: 'Approve chain film',
      },
      zh: {
        thumbnail: '图像产物', audio: '音频产物', video: '视频产物', svg: '矢量产物',
        pending: '等待产物…', progress: '进度',
        // M1 升级（2026-12-09）：行内联形态按真实数据定形后新增的通用形态与状态词
        asset: '媒体产物', job: '作业',
        stateRunning: '进行中', stateError: '失败', stateStopped: '已停止',
        accept: '采纳', reroll: '重抽', variation: '变体', publish: '发布',
        retryWithModel: '换模型重试', reviewTitle: '评审本次生成',
        // P1-9（2026-12-08）：retry-with-model 选择面（provider/model payload）
        retryKeepProvider: '与原 run 相同', retryConfirm: '重跑', retryCancel: '取消',
        // M1-11 页签/面板
        assetsTitle: '资产', queueTitle: '队列', servicesTitle: '服务', modelsTitle: '模型',
        svcProbe: '探活', svcProbing: '…', svcProbed: '探活通过', svcProbeFailed: '探活失败',
        // P1-4（2026-12-08）：队列取消按钮（非终态行才渲染；job{cancel} 幂等）
        cancelJob: '取消', cancelBusy: '…', cancelFailed: '取消失败', cancelDone: '取消已发出',
        // P0（2026-12-06）：创作页签
        createTitle: '创作', createKind: '类型', createPrompt: '提示词', createNegative: '负面提示',
        createVariants: '变体数', createSubmit: '生成',
        createSubmitting: '正在发送到会话…', createSent: '请求已送入本会话——在确认卡上点确认即开始生成；进度可到队列页签跟踪。',
        createSentCreated: '近期会话都被占用——请求已送入新建的创作会话，去该会话点确认卡即开始生成；进度可到该会话的队列页签跟踪。',
        createSendFailed: '发送失败', createNoSession: '没有活跃会话——请先打开一个对话。',
        // 2026-12-07：注册表驱动的类型/后端选择
        createProvider: 'Provider', createAuto: '自动（按类型选）',
        createModel: '模型', createModelAuto: '默认（provider 登记值）',
        // P1-1（2026-12-08）：扩字段——providerParams 动态参数 / 构图 / seed
        // UX 打磨（2026-12-09 lead 差距清单 G-2）：标题加"很少动"人话注记。
        createParamsTitle: 'Provider 参数（很少动）', createCompositionTitle: '构图（视频）',
        createDuration: '时长（秒）', createSeed: '种子',
        createModeTitle: '模式与配方', createModeHint: '可用模式：{modes}——模式由 类型+参考图+配方 派生，非手选',
        // 2026-12-09 融合控件：模式段标签＋t 模式参考图提示。
        mode_t2v: '文生视频', mode_i2v: '图生视频', mode_t2i: '文生图', mode_i2i: '图生图', mode_r2v: '参考生视频',
        createRefModeHint: '当前模式不需要参考图——切到图参考模式再选参考',
        createRefLabel: '参考图（模式来源）', createRefHint: '选图/上传 ⇒ 切参考图配方；不给分辨率 ⇒ 按原图比例派生',
        createRefNone: '无参考图', createRefEmpty: '仓库无图像资产——可上传或拍照',
        createRefUnsupported: '当前后端无参考图配方（i2v/i2i 未落地）', createR2vUnsupported: 'r2v：无引擎声明（maxRefs=1），未开放',
        // 2026-12-11 SVG（Unlimited-SVG 图片重绘）：源图＝重绘对象；prompt 可选（触发词 SVG:）；温度分档 guidance（插画 temp 0 循环）。
        createSvgPromptHint: '可留空——留空＝纯矢量化（模型触发词 "SVG:"）；也可给短指令',
        createSvgNeedSource: 'SVG 重绘需要源图——请在下方选图或上传',
        createSvgRefHint: '选图/上传要重绘成可编辑分层 SVG 的源图',
        createSvgTempHint: '温度：CAD/图表 0–0.3，照片/插画 0.5–0.8（插画温度 0 会 1 万+ token 循环不收敛）',
        // 2026-12-09 r2v：多选提示＋计数＋<Picture i> 约定（节点 description：prompt 用 <Picture i> 按序指名参考图，1-based）。
        createRefR2vHint: 'r2v：选参考图（主体参考，非首帧）——提示词里用 <Picture 1>、<Picture 2>… 按序指名每张图片',
        createRefMultiSelected: '已选 {n}/{max} 张参考图',
        createRefMaxHit: '最多 {max} 张参考图——先取消一张再选',
        createRefUpload: '上传', createRefCamera: '拍照', createRefReset: '重置', createRefRefresh: '重载',
        createRefImageOnly: '只收图像（实得 {got}）', createRefNoSeam: '入库缝缺席——remote media 不可用',
        // 2026-12-09 用户要求：APK 照片桥接入库的等待提示（点 App 拍照/相册；图直接进资产库不进输入框）。
        createRefAppArmed: '已就绪：点 App 的拍照/相册按钮选图——图片直接入资产库并选中（不进输入框）', createRefAppCancel: '取消等待',
        // 2026-12-09 用户要求"上传后是否成功不知道"：入库成功态显式上屏（尺寸＋来源）。
        createRefIngested: '✓ 已入库并选中：{w}×{h}（来源：{src}）',
        // 2026-12-09 删除失败真根因：逐资产 gc 结果如实上屏（成功刷新/引用方/跳过原因）。
        deleteInUse: '被以下资产引用，拒删——引用方：', deleteForce: '强制删除',
        deleteSkipped_NOT_FOUND: '资产已不在索引（可能已被删除）',
        deleteSkipped_ALREADY_TOMBSTONED: '已在回收站（TTL 后物理清除）',
        createRefIngesting: '入库中…', createRefDerived: '已选 {w}×{h} ⇒ 提交时按原图比例派生（长边≤1152、32 网格）',
        resDerivedFollow: '跟随参考图比例 {w}×{h}（长边封顶 1152、落 32 网格）',
        resDerivedExplicit: '当前用你的分辨率 {w}×{h}（覆盖参考图比例）',
        resConflictWarn: '与参考图比例不同——参考图将被裁切/拉伸适配你的分辨率',
        resFollowRef: '跟随参考图比例',
        createNoCaps: '尚无已注册 provider——请打开左侧栏「媒体」→ 服务页签「+ 添加服务」（内置类型目录：选类型填服务地址即连本机/远程服务，免重启）；当前类型仅为兜底候选。',
        createCapsFailed: '能力清单获取失败——类型列表可能过期', createCapsOffline: '能力数据缝未接通——类型列表为兜底候选集。',
        createHint: '将向本会话填入一条 media_generate 请求；出网/费用确认卡仍需你手动确认。生成进度可到队列页签跟踪。',
        providersSection: 'Provider 凭据', fleetSection: 'Fleet', quotaSection: '配额',
        fleetSource: '数据源：{s}',
        refresh: '刷新', noData: '暂无数据（数据源未接入）', emptyList: '空列表',
        summaryPending: '摘要未取回', truncated: '列表已截断',
        totalLabel: '总数：{n}', cachedLabel: '缓存：{v}',
        downloadLabel: '下载', previewLabel: '预览', playbackNote: '在线播放', noPreview: '无预览',
        // 2026-12-09 用户要求：资产删除（两步确认——首点出确认问，再点才真删）。
        deleteLabel: '删除', deleteConfirmQ: '确认删除？', deleteConfirmBtn: '确认删除', deleteCancel: '取消', deleteBusy: '删除中…',
        credentialSet: '已配置（不回显内容）', credentialUnset: '未配置',
        // 功能 B（2026-12-07）：图形化配置（provider/模型/凭据 CRUD）
        cfgProviders: 'Provider', cfgModels: '模型', cfgCredentials: '凭据',
        cfgAddProvider: '+ 添加 Provider', cfgAddModel: '+ 登记模型', cfgAddCredential: '+ 添加凭据', cfgRef: '键名', cfgName: '名称',
        cfgSpec: '模块路径', cfgBaseUrl: 'Base URL', cfgModel: '模型名', cfgSha256: 'sha256',
        cfgLaunchCmd: '启动命令（托管）', cfgProbePath: '就绪探针路径', cfgProbeExpect: '就绪探针期望',
        svcStart: '启动', svcStop: '停止', svcStarting: '…', svcStopped: '已停止', svcStarted: '已启动', svcActionFailed: '操作失败',
        cfgLicense: '许可', cfgSave: '保存', cfgCancel: '取消', cfgRemove: '删除',
        cfgRegistered: '已注册', cfgNotRegistered: '未注册',
        cfgSaveFailed: '保存失败', cfgSecretNote: '密钥只进凭据库，这里只存键名（永不回显）。',
        // 2026-12-11「开箱可配置」：内置类型目录 + 已知权重目录 + 空态引导
        //（目录数据经 config.list 的 providerTypes/knownModels 下发；标签按 id 对表）。
        cfgType: '类型', cfgTypeCustom: '自定义（高级）',
        cfgTypeHint: '内置类型自动填模块路径与默认值；选「自定义」手填 spec 接其它后端',
        'cfgTypeId_comfyui-image': 'ComfyUI 图像（文生图/图生图）',
        'cfgTypeId_video-gen': '视频生成（ComfyUI h3/ltx）',
        cfgTypeId_music: '音乐（ACE-Step）',
        cfgTypeId_voice: '语音（Kokoro TTS）',
        cfgModelKnown: '已知权重（点击填入）：',
        cfgAutoModelNote: '保存时将按已知权重目录自动登记该模型的 sha256/许可事实（出处见目录注记）',
        cfgAutoModelDone: '模型「{m}」已按已知权重目录自动登记（sha256/许可事实取自目录注记）',
        cfgSetupHint: '还没有配置任何后端服务。点上方「+ 添加 Provider」：选内置类型，填服务地址（本机或远程已有服务都行，如 http://127.0.0.1:8188 或 Tailscale 地址）——保存即生效、免重启。已知权重的 sha256/许可可在目录一键填入。',
        cfgNoSvcHint: '还没有配置服务——点上方「+ 添加服务」：选内置类型、填服务地址即连本机/远程已有服务（保存即生效、免重启）。',
        cfgNoModelHint: '还没有登记模型——点上方「+ 登记模型」：已知权重可从目录一键填入 sha256/bytes/许可。',
        // 2026-12-11 面板内配置（用户裁决：查询列表与设置不割裂）：服务/模型页签就地增删改。
        cfgAddService: '+ 添加服务', cfgEdit: '编辑',
        cfgRegisteredSection: '已登记模型（部署侧）',
        cfgRegisteredNote: '登记模型是 persist 闸门（media_models 对账）的部署侧真值；上方清单是服务侧观测（在库/最近可见）——两源各表各的，不互相冒充。',
        cfgNoObservedHint: '服务侧还没上报模型——部署侧登记见下方「已登记模型」。',
        dockQueue: '媒体队列',
        panelTitle: '媒体', backToChat: '返回会话',
        // 批次 A（2026-12-08 UX 全面优化）：列表人性化——字段标签/友好标题/列表工具
        fieldMissing: '未知',
        fldRunId: '作业', fldState: '状态', fldKind: '类型', fldProvider: '后端',
        fldExternalId: '外部 ID', fldUpdatedAt: '更新于', fldId: '标识',
        fldRunning: '运行中', fldEndpoint: '端点', fldLanes: '并发道',
        fldObservationOnly: '仅观测', fldContainment: '收容', fldMode: '模式',
        fldModel: '模型', fldSha256: '指纹', fldPresent: '在库',
        fldBytes: '大小', fldLastSeenAt: '最近可见', fldMime: '格式',
        fldWidth: '宽', fldHeight: '高', fldDurationMs: '时长',
        fldTruth: '真实性', fldCompliance: '合规', fldAiLabel: 'AI 标识',
        fldWatermark: '水印', fldVisibility: '可见性', fldRef: '键名',
        fldFailure: '失败原因', fldStub: '桩', fldPlaceholder: '占位',
        fldKindStub: '类型桩', fldDegradation: '降级',
        yesLabel: '是', noLabel: '否',
        copyLabel: '复制', copiedLabel: '已复制',
        sortLabel: '排序', sortTimeDesc: '最新优先', sortTimeAsc: '最旧优先', sortName: '按名称',
        filterLabel: '筛选', filterAll: '全部',
        searchPlaceholder: '搜索…',
        pageLabel: '第 {a}/{b} 页', prevPage: '‹ 上一页', nextPage: '下一页 ›',
        noSearchHit: '无匹配项',
        loadFailedLabel: '数据获取失败', loadingLabel: '加载中…',
        titleImage: '图像', titleVideo: '视频', titleMusic: '音乐', titleVoice: '语音', titleTrain: '训练', titleAsset: '产物',
        // 批次 B/D（2026-12-08）：分辨率档位 + 提交前预估
        createResTitle: '分辨率', createResPreset: '预设档位', createResCustom: '自定义（宽×高）',
        createResUnsupported: '该后端未开放分辨率控件',
        createWidth: '宽', createHeight: '高',
        estLabel: '预估', estWall: '耗时约 {v}', estVram: '显存约 {v}', estUnobserved: '未观测',
        seedHint: '留空＝后端默认（ComfyUI 由幂等键派生；cloud-direct 忽略）',
        promptCount: '{n} 字',
        removeConfirm: '确认删除这一项？',
        openMediaLabel: '打开媒体面板',
        createPromptEmpty: '提示词不能为空',
        createNegativeHint: '用于排除不想要的画面元素',
        createPathHint: '需填路径',
        createResPresetHint: '预设档位来自已注册配方；显式宽×高优先于档位',
        // 批次 F（2026-12-08）：创作页默认值/快捷档位/参数标签人性化（"裸奔"根治）
        ppSteps: '步数', ppCfg: 'CFG', ppSampler: '采样器', ppScheduler: '调度器', ppTemperature: '温度', ppMaxTokens: '最大 token',
        ppDenoise: '去噪强度', ppSeed: '种子', ppBatch: '批次', ppFilenamePrefix: '文件名前缀',
        ppRecipeId: '配方 ID', ppPreset: '预设档位', ppEngine: '引擎',
        ppLength: '帧数', ppFps: '帧率（帧/秒）',
        ppFrameRate: '帧率', ppNegative: '负面提示', ppAudioFrames: '音频帧数',
        ppAudioFrameRate: '音频帧率', ppLoraStrength: 'LoRA 强度', ppVaeVideo: '视频 VAE',
        ppVideoCfg: '视频 CFG', ppAudioCfg: '音频 CFG', ppSigmas: 'Sigmas',
        ppRefImageSize: '参考图尺寸档（match|max）',
        ppLyrics: '歌词', ppDurationS: '时长（秒）', ppBpm: 'BPM',
        ppInferenceSteps: '推理步数', ppThinking: '思考模式', ppGuidanceScale: '引导强度',
        ppKeyScale: 'Key scale', ppTimeSignature: '拍号', ppVocalLanguage: '人声语言',
        ppBatchSize: '批大小', ppAudioFormat: '音频格式',
        ppReferenceAudioPath: '参考音频路径', ppSrcAudioPath: '源音频路径',
        ppQuality: '质量', ppSize: '尺寸', ppStyle: '风格',
        ppVoice: '音色', ppSpeed: '语速', ppRawPrompt: '原始提示词', ppPrompt: '提示词',
        resChipsLabel: '常用尺寸', durChipsLabel: '时长快捷',
        resFollowChip: '跟随参考图 {w}×{h}',
        resRatioLabel: '画面比例',
        resCustomChip: '自定义',
        resRecipeLine: '当前配方：{e} · {m}',
        resRecipeAuto: '引擎未选 ⇒ 提交时按参考图自动选 h3/ltx；比例默认跟随参考图',
        resI2vFollow: '生成视频与参考图同比例（参考图即首帧）',
        resR2vMatch: '保比例（match，默认）',
        resR2vMax: '高清档（max · 短边 2048 · 更慢）',
        resT2vDefault: '引擎默认 {w}×{h}；比例芯片或自定义可覆盖',
        chip1to1: '方图 1:1', chip4to3: '横图 4:3', chip3to4: '竖图 3:4', chip16to9: '宽幅 16:9', chip9to16: '竖屏 9:16',
        resFollowPreset: '跟随预设档位', timeUnobserved: '无时间记录',
        fpsChipsLabel: '帧率', vocalChipsLabel: '人声语言',
        musicChipsTitle: '音乐设置',
        seedRandom: '随机', defaultPlaceholder: '默认 {v}',
        // UX 打磨（2026-12-09 G-2）：计数并入按钮文案（{n} 占位），收起态独立词。
        ppMoreToggle: '更多参数（{n} 项）', ppLessToggle: '收起',
        resQualityLabel: '清晰度', resQualitySd: '标清', resQualityHd: '高清',
        framesNote: '约 {n} 帧 @ {fps}fps——服务端按帧数网格吸附',
        resStep32Hint: '宽高建议为 32 的倍数（服务端帧数网格吸附）',
        videoResAutoHint: 'h3 默认 832×480 · ltx 默认 512×512',
        // W5-W8（2026-12-09）：场景创作（SceneStudio）词表——与 en 侧逐键对称。
        createModeStd: '标准创作', createModeScene: '场景创作',
        sceneStudioTitle: '场景创作',
        sceneSeamAbsent: '场景数据缝未接通——remote media 的 scene 方法不可用',
        sceneMyScenes: '我的场景（{n}）',
        sceneContinue: '续做', sceneView: '查看', sceneStalled: '停摆',
        sceneGateApprove: '拍板通过', sceneP2Planned: 'P2 规划中',
        sceneCreate: '创建', sceneStepsUnit: '步',
        // UX 打磨（2026-12-09 G-2/G-6）：内部纪律话改用户话——P2 说明讲"先做什么"，
        // 不再暴露"注册表 steps 为空/不假实现"内部口径。
        scenePlannedNote: 'P2 规划中：先保证单集质量链，多集形态后议。',
        sceneBoardSave: '保存分镜', sceneBoardSubmit: '提交分镜',
        sceneBoardAddRow: '+ 加镜', sceneBoardRemove: '删', sceneAnchorAdd: '加锚点',
        sceneShotPlaceholder: '一句话画面',
        sceneShotGenerate: '生成', sceneShotAttach: '挂账 take', sceneShotReview: '评审通过',
        sceneNoRows: '分镜表为空——先回分镜步填写。',
        sceneBack: '返回', sceneAdvance: '推进', sceneChargeBtn: '扣账',
        sceneActionFailed: '操作失败', sceneFormSave: '保存',
        sceneCostLabel: '开销（gpuMs）',
        sceneSongEmpty: '曲库无音频产物——可先走音乐场景（或标准创作）生成。',
        sceneCastLabel: '角色原图',
        sceneConsentNote: '真人授权：仅本次角色生成，不用于训练（72h TTL，过期重新采集）。',
        scenePortraitGenerate: '生成定妆', scenePortraitAnchor: '固化为锚点',
        scenePortraitNoCast: '先在选角步选定角色原图（i2v 首帧）。',
        sceneFramesEmpty: '尚无 role=frame 抽帧资产——先生成定妆视频。',
        sceneCriteriaTitle: '成片判据',
        sceneCriterionLength: '片长：|成片 − Σ镜头时长| ≤ 0.5s（ffprobe 实测）',
        sceneCriterionFace: '保脸：每镜抽帧过门禁、均值 ≥ 阈值（真实分布定）',
        sceneCriterionCompliance: '合规：ai_label 标识、字幕禁词、用户面无引擎型号名',
        sceneCriterionLedger: '账本：Σdelta == balance、报价快照 hash 与实扣一致',
        sceneScriptLabel: '剧本',
        sceneMusicIntent: '意图', sceneMusicStyle: '风格/声音', sceneMusicLyrics: '歌词/结构',
        sceneEmptyList: '还没有场景——点类型卡创建，或切回标准创作。',
        sceneLoading: '场景数据加载中…',
        sceneNoImages: '无图像资产——锚点/帧选择为空',
        sceneAssetsEmpty: '资产库为空',
        sceneGateUserHint: '此步需用户拍板——拍板权在人（agent 可代填、可建议，不可代拍）。',
        sceneGateShotHint: '镜头门禁：逐镜评审；推进记录拍板痕迹。',
        sceneCompletedNote: '场景已完成——产物到资产页签查看。',
        sceneSaveOk: '已保存', sceneAdvanced: '已推进', sceneCreated: '场景已创建',
        // W4③（2026-12-09）：场景拍板卡 verb 标签＋卡体词——与 en 侧逐键对称。
        verbConfirmCast: '定妆拍板', verbFixAnchor: '锚点固化拍板', verbConfirmFilm: '收片拍板',
        sceneGateNoScene: '缺少场景上下文（未提供 sceneId）——无法在这里拍板，请从场景内打开拍板卡。',
        fldScene: '场景', fldStepId: '步骤', fldSceneType: '类型',
        // W1⑦（2026-12-09）：资产 TAB 模式/role 过滤词表——与 en 侧逐键对称。
        assetModeStandard: '标准平铺', assetModeScene: '场景分组',
        assetRoleEmpty: '该角色下无资产',
        assetSceneUnbound: '未挂场景',
        assetSceneTypeMissing: '类型徽章不可用（场景数据缝未接通）',
        assetRoleNoField: '列表未带 role 字段——此处 role 过滤不可用',
        // UX 打磨（2026-12-09 G-2）：role 芯片显示文本改人话（data 值＝词表原值不动，机检锚点保留）。
        roleSource: '源图', roleAnchor: '锚点帧', roleKeyframe: '关键帧', roleTake: 'take',
        roleFilm: '成片', roleStandard: '标准', roleFrame: '帧',
        // ── UX 打磨（2026-12-09 lead 差距清单 G-1/G-2/G-3/G-5）：新词 zh 侧（与 en 逐键对称）──
        // G-1 分镜步空态指向动作（加镜引导）；shoot 步仍用 sceneNoRows（先回分镜步）。
        sceneNoRowsBoard: '分镜表为空——点「＋加镜」开始填写；保存后可提交。',
        // G-2 步骤条 gate 说明人话化（user/shot/auto 三态；词表外回落原值）。
        sceneGateNeedYou: '需你拍板', sceneGateShotShort: '逐镜评审', sceneGateAutoShort: '自动推进',
        // G-2 状态徽章：live ⇒ 可用（枚举其余原值呈现，UI 不造词）。
        sceneStatusLive: '可用',
        // G-3 场景 home 四卡一句话适用说明。
        sceneCardDescVideoFree: '单镜头自由创作，首帧锁可选',
        sceneCardDescMv: '歌词＋分镜＋成片链',
        sceneCardDescMusic: '纯音乐生成',
        // w17-theater（2026-12-09 Q7 拍板 ⇒ live）：卡描述从 P2 占位口径改五步链口径。
        sceneCardDescTheater: '多集短剧链：分集大纲→分镜→拍摄→评审→收片',
        // G-3 标准创作表单顶部示例提示（提交语义已有 createHint 说明行，不重复）。
        createExampleHint: '试输入：一只戴眼镜的柴犬，窗边阳光／负面：模糊、多余手指',
        // G-2 扣账旁 gpu 口径人话化（占位＋非法输入提示）。
        sceneCostPlaceholder: '生成耗 GPU（ms）', sceneCostInvalid: '扣账需填大于 0 的 GPU 耗时（ms）',
        // G-5 phone 形态资产面板折叠条（{n}＝资产数）。
        // 2026-12-09 UX 施工（用户「过滤筛选项怎么搞到一块」）：资产筛选工具条分组小标签
        // （视图/角色/类型/排序/搜索）——与 en 侧逐键对称。
        filterViewLabel: '视图', filterRoleLabel: '角色', filterTypeLabel: '类型',
        filterSortLabel: '排序', filterSearchLabel: '搜索',
        // ── w17-theater（2026-12-09）：剧场 · 短剧多集链词表——与 en 侧逐键对称。
        sceneTheaterEpAdd: '＋加集',
        sceneTheaterLoglinePlaceholder: '本集一句话剧情（logline）',
        sceneTheaterOutlineSave: '保存大纲',
        sceneTheaterOutlineApprove: '拍板大纲',
        sceneTheaterOutlineEmpty: '还没有分集——先加集并写一句话剧情。',
        sceneTheaterEpisode: '第 {n} 集',
        sceneTheaterBoardSave: '保存本集分镜',
        sceneTheaterBoardSubmit: '提交集链分镜',
        sceneTheaterBoardEpEmpty: '本集还没有分镜行——点「＋加镜」。',
        sceneTheaterAnchorInheritHint: '锚点选择器同时列出前集已固化锚点（跨集保脸）。',
        sceneTheaterAdoptAnchor: '固化为锚点（后续集可引用）',
        sceneTheaterInheritedAnchors: '跨集锚点（viewRefs 基线）',
        sceneTheaterL2Hint: 'L2 保脸评分是 VLM 调用：消耗会话配额、不免费。',
        sceneTheaterFilmAttach: '挂账本集成片',
        sceneTheaterChainOverview: '集链总览',
        sceneTheaterChainNoFilm: '尚无成片',
        sceneTheaterChainStats: '分镜 {b} 行 · take {t} · 锚点 {a} · 成片 {f}',
        sceneTheaterFilmApprove: '拍板集链收片',
      },
    };

    // ── 行内联媒体形态（M1 升级，2026-12-09；取代 M0-19 的"按工具面定形"）────────
    // M0-19 占位面：generate＝图像、asset＝音频条、job＝视频——三个都是**猜**的：
    // 图像资产经 media_asset 列出时满屏"音频产物"（用户实证），图标是空灰盒。
    // M1 口径（与"不猜内容"纪律同源）：
    //   ① 形态由**真实数据**定：result.summary.kind ＞ args.spec.kind/args.kind ＞ 工具兜底；
    //   ② 兜底不猜内容：generate/service 无 args ⇒ pending；asset ⇒ 通用媒体形态；job ⇒ 作业形态；
    //   ③ 状态取自 block（running/ok/error/stopped，落 data-media-state），不再只有形态没有状态；
    //   ④ 图标为真实 SVG 形（不再空灰盒）；图像产物带 assetId 时经 /media/objects/<id>
    //      取真缩略（与 Host asset list 的 objectUrl 同口径；加载失败 onError 露出底形）。
    const OBJECTS_ROUTE = '/media/objects';

    function kindToShape(kind) {
      if (kind === 'image') return 'image';
      if (kind === 'svg') return 'svg';
      if (kind === 'video') return 'video';
      if (kind === 'music' || kind === 'voice') return 'audio';
      return 'pending'; // train/未识别 ⇒ 不猜形态
    }

    function parseJsonSafe(text) {
      if (typeof text !== 'string' || !text) return null;
      try { const v = JSON.parse(text); return v && typeof v === 'object' ? v : null; } catch { return null; }
    }

    /**
     * 行内联媒体模型：形态/状态/缩略全部从真实 block 推导，猜不出来就明说 pending。
     * @param {string} name wire name（media_generate|media_job|media_asset|media_service）
     * @param {object} [props] 宿主 toolview props（block 可缺席——判据以空 props 直调）
     */
    function mediaInlineModel(name, props) {
      const block = props && props.block;
      const settled = !!(block && 'kind' in block);
      // args：settled ⇒ call.args（已解析对象优先，argsRaw 兜底）；在途 ⇒ argsRaw 可能不完整（解析失败＝无 args）
      let args = null;
      if (block) {
        if (settled) {
          const call = block.call;
          args = (call && typeof call.args === 'object' && call.args !== null) ? call.args : parseJsonSafe(call && call.argsRaw);
        } else {
          args = parseJsonSafe(block.argsRaw);
        }
      }
      // result：settled 且非错误 ⇒ 工具返回文本块（工具面返回是 JSON 摘要 {tool,ok,summary,assetIds,…}）
      let result = null;
      if (settled && block && !block.isError && Array.isArray(block.content)) {
        for (const part of block.content) {
          if (part && part.type === 'text') { result = parseJsonSafe(part.text); if (result) break; }
        }
      }
      // 状态：error ＞ stopped ＞ ok ＞ running ＞ unknown（data-media-state 的口径）
      let state = 'unknown';
      if (block) {
        if (!settled) state = 'running';
        else if (block.isError) state = 'error';
        else if (block.meta && block.meta.stopped === true) state = 'stopped';
        else state = 'ok';
      }
      // 形态：result.kind ＞ args.kind ＞ 工具兜底（兜底不猜内容）
      let shape = 'pending';
      const resultKind = result && result.summary && result.summary.kind;
      const argsKind = (args && args.spec && args.spec.kind) || (args && args.kind) || null;
      if (resultKind) shape = kindToShape(resultKind);
      else if (argsKind) shape = kindToShape(argsKind);
      else if (name === 'media_asset') shape = 'asset';
      else if (name === 'media_job') shape = 'job';
      // media_generate / media_service 无 args ⇒ 保持 pending（不猜内容）
      // 缩略：图像形态 + 真 assetId ⇒ 内容寻址字节面（与 Host tools list 的 objectUrl 同口径）
      let thumbUrl = null;
      if ((shape === 'image' || shape === 'svg') && result && Array.isArray(result.assetIds) && typeof result.assetIds[0] === 'string') {
        thumbUrl = `${OBJECTS_ROUTE}/${encodeURIComponent(result.assetIds[0])}`;
      }
      return { shape, state, thumbUrl };
    }

    /** 各形态的 14px SVG 图标（纯元素、零依赖；颜色走 currentColor 由外层 style 定）。 */
    function mediaGlyph(kind) {
      const svgProps = { width: 14, height: 14, viewBox: '0 0 16 16', 'aria-hidden': true, fill: 'none', stroke: 'currentColor', strokeWidth: 1.2 };
      if (kind === 'image') {
        return h('svg', svgProps,
          h('rect', { x: 1.5, y: 2.5, width: 13, height: 11, rx: 2 }),
          h('circle', { cx: 5.5, cy: 6.5, r: 1.4 }),
          h('path', { d: 'M2.5 12.5 L6 9 L8.5 11.5 L11 8.5 L13.5 12.5' }));
      }
      if (kind === 'svg') {
        // 矢量形：贝塞尔曲线＋两端锚点（区别于 image 相框 / audio 波形 / video 播放键）
        return h('svg', svgProps,
          h('path', { d: 'M3 12.5 C3 6.5, 13 9.5, 13 3.5' }),
          h('circle', { cx: 3, cy: 12.5, r: 1.3, fill: 'currentColor', stroke: 'none' }),
          h('circle', { cx: 13, cy: 3.5, r: 1.3, fill: 'currentColor', stroke: 'none' }));
      }
      if (kind === 'audio') {
        // 波形：五根高低错落的竖线（比旧三条更明确是"声音"）
        return h('svg', svgProps,
          h('path', { d: 'M2 6.5 v3 M4.5 4.5 v7 M7 3 v10 M9.5 5 v6 M12 6.5 v3', strokeLinecap: 'round' }));
      }
      if (kind === 'video') {
        return h('svg', svgProps,
          h('rect', { x: 1.5, y: 3, width: 13, height: 10, rx: 2 }),
          h('path', { d: 'M6.5 6 L10 8 L6.5 10 Z', fill: 'currentColor', stroke: 'none' }));
      }
      if (kind === 'job') {
        return h('svg', svgProps,
          h('circle', { cx: 8, cy: 8, r: 6 }),
          h('path', { d: 'M8 4.5 V8 L10.5 9.5', strokeLinecap: 'round' }));
      }
      if (kind === 'asset') {
        return h('svg', svgProps,
          h('path', { d: 'M2.5 5.5 L8 2.5 L13.5 5.5 L13.5 10.5 L8 13.5 L2.5 10.5 Z' }),
          h('path', { d: 'M2.5 5.5 L8 8.5 L13.5 5.5 M8 8.5 V13.5' }));
      }
      // pending：虚线圆（"等待产物"的通用形）
      return h('svg', svgProps, h('circle', { cx: 8, cy: 8, r: 6, strokeDasharray: '2.5 2.5' }));
    }

    // ── 组件 ──────────────────────────────────────────────────────────────
    // 行内联：形态/状态/缩略全由 mediaInlineModel 从真实 block 推导（见上）。
    // 状态视觉：error 红、stopped 黄、其余中性（宿主主题 token，不留字面 hex）。
    // 图像缩略：thumbUrl 在场时 <img> 覆在图标形上（加载失败 onError 露出底形，
    // 不拿裂图冒充产物）；缩略 URL 与 Host asset list 的 objectUrl 同口径
    // （/media/objects/<assetId>，鉴权由路由层 token/cookie 自校验）。
    function MediaInline(props) {
      const label = DICT[(props && props.lang) || 'zh'];
      const name = (props && (props.toolName || props.name)) || '';
      const model = mediaInlineModel(name, props);
      const kind = model.shape;
      const LABELS = {
        image: label.thumbnail, audio: label.audio, video: label.video, svg: label.svg,
        asset: label.asset, job: label.job, pending: label.pending,
      };
      const box = {
        display: 'inline-flex', alignItems: 'center', gap: 6,
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: 6, padding: '2px 8px',
        background: 'var(--dsw-alias-bg-layer-1)',
        color: 'var(--dsw-alias-label-secondary)',
        fontSize: 12, lineHeight: '20px',
      };
      // 状态视觉（只动颜色 token，不动布局）
      if (model.state === 'error') {
        box.color = 'var(--dsw-alias-state-error-primary)';
        box.borderColor = 'var(--dsw-alias-state-error-primary)';
      } else if (model.state === 'stopped') {
        box.color = 'var(--dsw-alias-state-warn-primary)';
      }
      const title = model.state === 'error' ? `${LABELS[kind]} · ${label.stateError}`
        : model.state === 'stopped' ? `${LABELS[kind]} · ${label.stateStopped}`
        : LABELS[kind];
      // 图标位：14px SVG 形；图像形态且有真缩略时 <img> 覆盖其上
      const iconBox = { position: 'relative', display: 'inline-flex', width: 16, height: 16, alignItems: 'center', justifyContent: 'center', flexShrink: 0 };
      const children = [h('span', { key: 'glyph', 'aria-hidden': true, style: iconBox }, mediaGlyph(kind))];
      if (model.thumbUrl) {
        children.push(h('img', {
          key: 'thumb', src: model.thumbUrl, alt: '', loading: 'lazy',
          onError: (e) => { if (e && e.target) e.target.style.display = 'none'; },
          style: { position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', objectFit: 'cover', borderRadius: 3 },
          'data-media-thumb': model.thumbUrl,
        }));
      }
      // 视频形态在途时附进度条（progress 由 wire.view 下发时才有；缺省不显示假进度）
      if (kind === 'video' && props && props.progress != null) {
        const pct = Math.max(0, Math.min(1, Number(props.progress) || 0));
        children.push(h('span', {
          key: 'prog', 'aria-hidden': true,
          role: 'progressbar', 'aria-valuenow': Math.round(pct * 100), 'aria-valuemin': 0, 'aria-valuemax': 100,
          style: { width: 48, height: 4, borderRadius: 2, background: 'var(--dsw-alias-border-l2)', overflow: 'hidden', display: 'inline-block' },
        }, h('i', { style: { display: 'block', width: `${pct * 100}%`, height: '100%', background: 'var(--dsw-alias-state-warn-primary)' } })));
      }
      children.push(h('span', { key: 'text' }, LABELS[kind]));
      return h('span', {
        style: box, title,
        'data-media-inline': kind,
        'data-media-state': model.state,
        'data-thumb': model.thumbUrl || undefined,
      }, children);
    }

    // 评审卡 Body：verbs 按钮行。act(verb, payload?) 由 actionCards 框架下发
    // （registry.ts 的 ActionCardBodyProps）；按钮只经 act 发 verb，不自拼 RPC、
    // 不读宿主 DOM。t 是框架绑定的本命名空间翻译器（locale: mediaReview）。
    // P1-9（2026-12-08）：retry-with-model 不再裸发 verb——点开选择面（provider
    // 下拉 + 模型可选），确认后 act('retry-with-model', {provider, model}) 带
    // payload；Host 半（cards.mjs:97）要 payload.provider||payload.model 才路由，
    // 无选择不发（两个都空 ⇒ 按钮禁用，不寄空 payload 让 Host 白写一条拒绝）。
    // 选项来源：loadCaps（Body 包装注入，走 remote.media config.capabilities，
    // 与创作页签同一数据缝）；details.provider/model（agent 发卡时若带了则预选）。
    // 能力缝未接通 ⇒ 明说 + 退自由输入（provider 名用户自己敲，不猜不编）。
    // W4③（2026-12-09）：场景三 verb（confirm-cast/fix-anchor/confirm-film）**不走本卡体**
    // ——各自注册卡体（见 SceneGateCardBody 与注册区）；本卡体只渲染既有五 verb
    // （REVIEW_VERBS_BASE；m0_core 锚点：五 verb 按钮集合＋data-verb 逐字不动）。
    function ReviewCardBody(props) {
      const act = props && props.act;
      const t = props && props.t;
      const loadCaps = props && typeof props.loadCaps === 'function' ? props.loadCaps : null;
      const details = (props && props.proposal && typeof props.proposal.details === 'object' && props.proposal.details) || null;
      const label = (key) => (typeof t === 'function' ? t(key) : (DICT.zh[key] || key));
      const [retryOpen, setRetryOpen] = useState(false);
      const [caps, setCaps] = useState(null);            // null=未取/未接通（不装已有清单）
      const [capsError, setCapsError] = useState(null);  // 取失败的原因（如实上屏）
      const [retryProvider, setRetryProvider] = useState(details && typeof details.provider === 'string' ? details.provider : '');
      const [retryModel, setRetryModel] = useState(details && typeof details.model === 'string' ? details.model : '');
      useEffect(() => {
        if (!retryOpen || !loadCaps || caps || capsError) return;
        Promise.resolve(loadCaps())
          .then((out) => { setCaps(out && typeof out === 'object' ? out : null); setCapsError(null); })
          .catch((e) => { setCapsError(e && e.message ? String(e.message) : String(e)); });
      }, [retryOpen, loadCaps]);
      const row = { display: 'flex', flexWrap: 'wrap', gap: 8, padding: '4px 0' };
      const btnStyle = (primary) => ({
        border: `1px solid var(--dsw-alias-border-l2)`, borderRadius: 6,
        background: primary ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-bg-layer-1)',
        color: primary ? 'var(--dsw-alias-bg-base)' : 'var(--dsw-alias-label-primary)',
        padding: '4px 12px', fontSize: 12, cursor: 'pointer',
      });
      const verbLabel = (verb) => (verb === 'retry-with-model' ? label('retryWithModel') : label(verb));
      // 选择面选项：provider 清单来自能力缝实况（与创作页签同源）；details 预选值
      // 不在清单里也如实列出（agent 带回来的原 run provider，不丢用户上下文）。
      const capList = caps && Array.isArray(caps.capabilities) ? caps.capabilities : [];
      const providerOptions = [...new Set(capList.map((c) => c && c.provider).filter(Boolean)
        .concat(details && typeof details.provider === 'string' && details.provider ? [details.provider] : []))];
      const modelFeed = caps && Array.isArray(caps.models) ? caps.models : [];
      const modelOptions = [...new Set(modelFeed.map((m) => m && m.model).filter(Boolean))];
      const canConfirm = !!(retryProvider.trim() || retryModel.trim());
      const confirmRetry = () => {
        if (!canConfirm || typeof act !== 'function') return;
        const payload = {};
        if (retryProvider.trim()) payload.provider = retryProvider.trim();
        if (retryModel.trim()) payload.model = retryModel.trim();
        act('retry-with-model', payload);
        setRetryOpen(false);
      };
      const pickStyle = { border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 6, background: 'var(--dsw-alias-bg-layer-1)', color: 'var(--dsw-alias-label-primary)', padding: '4px 8px', fontSize: 12, boxSizing: 'border-box' };
      const picker = retryOpen ? h('div', { 'data-media-retry-picker': true, style: { display: 'flex', flexDirection: 'column', gap: 6, padding: '6px 0', width: '100%' } },
        !caps && !capsError && loadCaps ? h('span', { style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)' } }, label('createCapsOffline')) : null,
        capsError ? h('span', { style: { fontSize: 11, color: 'var(--dsw-alias-state-error-primary)' } }, `${label('createCapsFailed')}：${capsError}`) : null,
        h('div', { style: row },
          providerOptions.length
            ? h('select', { style: pickStyle, value: retryProvider, onChange: (e) => setRetryProvider(e.target.value), 'data-media-retry-provider': true },
              h('option', { value: '' }, label('retryKeepProvider')),
              providerOptions.map((p) => h('option', { key: p, value: p, ...labelAttrs(PROVIDER_LABEL, p) }, PROVIDER_LABEL[p] || p)))
            : h('input', { type: 'text', style: pickStyle, value: retryProvider, placeholder: label('createProvider'), onChange: (e) => setRetryProvider(e.target.value), 'data-media-retry-provider': true }),
          modelOptions.length
            ? h('select', { style: pickStyle, value: retryModel, onChange: (e) => setRetryModel(e.target.value), 'data-media-retry-model': true },
              h('option', { value: '' }, label('createModelAuto')),
              modelOptions.map((m) => h('option', { key: m, value: m, ...labelAttrs(MODEL_LABEL, m) }, MODEL_LABEL[m] || m)))
            : h('input', { type: 'text', style: pickStyle, value: retryModel, placeholder: label('createModel'), onChange: (e) => setRetryModel(e.target.value), 'data-media-retry-model': true })),
        h('div', { style: row },
          h('button', { type: 'button', style: btnStyle(true), disabled: !canConfirm, onClick: confirmRetry, 'data-media-retry-confirm': true }, label('retryConfirm')),
          h('button', { type: 'button', style: btnStyle(false), onClick: () => setRetryOpen(false), 'data-media-retry-cancel': true }, label('retryCancel')))) : null;
      return h('div', { 'data-media-review': 'media.review', style: row },
        REVIEW_VERBS_BASE.map((verb) => h('button', {
          key: verb, type: 'button', 'data-verb': verb,
          style: btnStyle(verb === 'accept'),
          onClick: () => {
            if (typeof act !== 'function') return;
            if (verb === 'retry-with-model') { setRetryOpen((v) => !v); return; } // 选择面开着时再点＝收起；不发裸 verb
            act(verb);
          },
        }, verbLabel(verb))),
        picker);
    }

    // ── W4③（2026-12-09）：场景拍板卡 Body（confirm-cast/fix-anchor/confirm-film）──────
    // 与 ReviewCardBody 同构、轻复用其纪律（act/t 由 actionCards 框架下发；按钮只经
    // 注入句柄发调用，不自拼 RPC、不读宿主 DOM）。场景上下文：
    //   confirm-cast＝定妆候选拍板 / fix-anchor＝首帧锚点固化拍板 / confirm-film＝收片拍板。
    // 卡体只展示场景/资产摘要＋拍板按钮；拍板＝loadRemote('scene',
    // {action:'advance', decision:'approved'})——user gate 推进唯一入口，拍板权在人
    // （agent 可代填、可建议，不可代拍）。details.sceneId 缺席 ⇒ 按钮禁用＋明说原因
    // （不猜 sceneId、不寄空 payload）；结果如实上屏（成功/失败都不装）。
    // 锚点：根 data-media-verb="<verb>"＋data-media-scene-gate-card；拍板按钮
    // data-media-scene-gate-approve。
    function SceneGateCardBody(props) {
      const t = props && props.t;
      const verb = props && props.verb;
      const loadRemote = props && typeof props.loadRemote === 'function' ? props.loadRemote : null;
      const details = (props && props.proposal && typeof props.proposal.details === 'object' && props.proposal.details) || null;
      const label = (key) => (typeof t === 'function' ? t(key) : (DICT.zh[key] || key));
      const sceneId = details && typeof details.sceneId === 'string' && details.sceneId.trim() ? details.sceneId.trim() : '';
      const [busy, setBusy] = useState(false);
      const [note, setNote] = useState(null);          // {ok, text}——拍板结果如实上屏
      const canApprove = !!sceneId && !!loadRemote && !busy;
      const doApprove = () => {
        if (!canApprove) return;
        setBusy(true);
        setNote(null);
        Promise.resolve(loadRemote('scene', { action: 'advance', sceneId, decision: 'approved' }))
          .then((out) => {
            setBusy(false);
            const next = out && typeof out === 'object' ? (out.nextStep ?? null) : null;
            setNote({ ok: true, text: `${label('sceneAdvanced')}${next ? `：${next}` : ''}` });
          })
          .catch((e) => { setBusy(false); setNote({ ok: false, text: `${label('sceneActionFailed')}：${sceneErrText(e)}` }); });
      };
      const verbLabel = verb === 'confirm-cast' ? label('verbConfirmCast')
        : (verb === 'fix-anchor' ? label('verbFixAnchor') : label('verbConfirmFilm'));
      // 摘要行：场景/类型/步骤——缺席走"未知"（未知≠0 纪律），不编数据。
      const sumRow = (fieldKey, value, anchor) => h('span', {
        style: PS.cell, ...(value == null ? {} : { [anchor]: String(value) }),
      },
        h('span', { style: PS.key }, `${label(fieldKey)}:`),
        h('span', { style: PS.val }, isMissing(value) ? unknownLabel(t) : String(value)));
      const btnStyle = {
        border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 6,
        background: 'var(--dsw-alias-state-success-primary)', color: 'var(--dsw-alias-bg-base)',
        padding: '4px 12px', fontSize: 12, cursor: 'pointer', opacity: canApprove ? 1 : 0.5,
      };
      return h('div', {
        style: { display: 'flex', flexDirection: 'column', gap: 6, padding: '4px 0' },
        'data-media-scene-gate-card': verb || '', 'data-media-verb': verb || '',
      },
        h('span', { style: { fontSize: 12, fontWeight: 600 }, 'data-media-scene-gate-verb-label': verb || '' }, verbLabel),
        h('div', { style: PS.row, 'data-media-scene-gate-summary': true },
          sumRow('fldScene', sceneId, 'data-media-scene-gate-scene'),
          sumRow('fldSceneType', details && details.type, 'data-media-scene-gate-type'),
          sumRow('fldStepId', details && details.stepId, 'data-media-scene-gate-step')),
        sceneId ? null : h('span', {
          style: { fontSize: 11, color: 'var(--dsw-alias-state-warn-primary)' }, 'data-media-scene-gate-no-scene': true,
        }, label('sceneGateNoScene')),
        h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
          h('button', {
            type: 'button', style: btnStyle, disabled: !canApprove, onClick: doApprove,
            'data-media-scene-gate-approve': true,
          }, busy ? label('loadingLabel') : label('sceneGateApprove')),
          note ? h('span', {
            style: { fontSize: 11, color: note.ok ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-state-error-primary)' },
            'data-media-scene-gate-note': note.ok ? 'ok' : 'err',
          }, note.text) : null));
    }

    // ══ M1-11：右栏四页签 + Settings + composer dock ════════════════════════
    //
    // 渲染纪律（m11-criteria 判据逐条对账）：
    //   · 逐字段一致：每行渲染的字段集合与 src/tools/index.mjs 的 list 返回一一对应
    //     （queue：runId/state/kind/provider/externalId/updatedAt；
    //      assets：assetIds+total，单项 summary 八字段；
    //      services：id/provider/running/endpoint/lanes/observationOnly/containment/mode；
    //      models：model/sha256/present/bytes/lastSeenAt）。
    //   · **未知≠0**：null/undefined/键不存在 → "未知"；显式 0 / false 是合法值，
    //     原样渲染（bytes:0、present:false 不许吞成"未知"）。
    //   · state/containment 等枚举只呈现 Host 下发的原值（词表在 src/ledgers/vocab.mjs，
    //     UI 不造词、不映射）。'unverified' 是合法下发值，原样呈现。
    //   · 无副作用渲染：组件是纯函数（props → 元素），数据拉取在 apply 世界，
    //     全部挂 ctx.effect，卸载无残留。

    /** "未知"占位文案（数据缺失的统一呈现；翻译器缺席时退到 zh 词表）。 */
    function unknownLabel(t) {
      return typeof t === 'function' ? String(t('fieldMissing')) : DICT.zh.fieldMissing;
    }

    /** 字段缺失判据：null / undefined / 键不存在。0 与 false 是合法数据，不算缺失。 */
    function isMissing(v) {
      return v === null || v === undefined;
    }

    /** 值呈现：缺失 → "未知"；其余原样字符串化（0/false 不吞）。 */
    function present(v, t) {
      return isMissing(v) ? unknownLabel(t) : String(v);
    }

    /** 布尔呈现：true/false 走 DICT 词表（批次 A：不再硬编码 yes/no 字面量），缺失才"未知"。 */
    function presentBool(v, t) {
      if (isMissing(v)) return unknownLabel(t);
      return v ? tk(t, 'yesLabel') : tk(t, 'noLabel');
    }

    // ── 批次 A（2026-12-08 UX 全面优化）：列表人性化纯函数 ──────────────────
    // 纪律：全部纯函数（判据可直测）；缺失一律走 unknownLabel（未知≠0）；
    // 枚举值（state/containment 等）不翻译不映射——词表之家在 src/ledgers/vocab.mjs，
    // UI 只呈现 Host 下发原值；这里只翻译**字段标签**与**物理量呈现**（bytes/时长/时间）。

    /** 字段标签词表：recordRow 的字段名 → DICT 键（未在册字段回落原字段名，不造词）。 */
    const FIELD_LABEL_KEYS = {
      runId: 'fldRunId', state: 'fldState', kind: 'fldKind', provider: 'fldProvider',
      externalId: 'fldExternalId', updatedAt: 'fldUpdatedAt', id: 'fldId',
      running: 'fldRunning', endpoint: 'fldEndpoint', lanes: 'fldLanes',
      observationOnly: 'fldObservationOnly', containment: 'fldContainment', mode: 'fldMode',
      model: 'fldModel', sha256: 'fldSha256', present: 'fldPresent', bytes: 'fldBytes',
      lastSeenAt: 'fldLastSeenAt', mime: 'fldMime', width: 'fldWidth', height: 'fldHeight',
      durationS: 'fldDurationMs', truth: 'fldTruth', compliance: 'fldCompliance',
      aiLabel: 'fldAiLabel', watermark: 'fldWatermark', visibility: 'fldVisibility',
      ref: 'fldRef', failure: 'fldFailure',
      stub: 'fldStub', placeholder: 'fldPlaceholder', kindStub: 'fldKindStub', degradation: 'fldDegradation',
    };

    /** 字段标签呈现：在册字段走 DICT，未在册回落原字段名（翻译器缺席退 zh 词表）。 */
    function fieldLabel(f, t) {
      const key = FIELD_LABEL_KEYS[f];
      if (!key) return String(f);
      return typeof t === 'function' ? String(t(key)) : DICT.zh[key];
    }

    /** bytes 人性化：0 是合法值显 "0 B"；缺失由调用方先走未知占位，不进这里。 */
    function humanBytes(n) {
      if (!Number.isFinite(n) || n < 0) return String(n);
      if (n < 1024) return `${n} B`;
      const units = ['KB', 'MB', 'GB', 'TB'];
      let v = n / 1024;
      let u = 0;
      while (v >= 1024 && u < units.length - 1) { v /= 1024; u += 1; }
      return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[u]}`;
    }

    /** 毫秒时长人性化：0 合法显 "0 ms"；<1s 显 ms，<60s 显 s，其余显 m+s。 */
    function humanDuration(ms) {
      if (!Number.isFinite(ms) || ms < 0) return String(ms);
      if (ms < 1000) return `${Math.round(ms)} ms`;
      if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
      const m = Math.floor(ms / 60_000);
      const s = Math.round((ms % 60_000) / 1000);
      return s ? `${m} m ${s} s` : `${m} m`;
    }

    /** epoch 毫秒 → 本地可读时间（无效值原样字符串化，不猜）。 */
    function humanTime(ms) {
      if (!Number.isFinite(ms) || ms <= 0) return String(ms);
      try {
        const d = new Date(ms);
        const p = (x) => String(x).padStart(2, '0');
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
      } catch { return String(ms); }
    }
    /** 批次 G2（2026-12-08 用户需求"看出样本产出先后"）：资产时间文案——
     *  createdAt 优先、updatedAt 兜底；两者都无 ⇒ "时间未观测"（老资产落盘时无
     *  此字段），不编时间。 */
    function assetTimeText(rec, t) {
      const ms = Number.isFinite(rec && rec.createdAt) ? rec.createdAt
        : (Number.isFinite(rec && rec.updatedAt) ? rec.updatedAt : null);
      return ms == null ? tk(t, 'timeUnobserved') : humanTime(ms);
    }

    /** sha256/assetId 短哈希：保留前 8 位可辨识段 + 省略号（完整值经复制按钮取）。 */
    function shortHash(s) {
      const str = String(s ?? '');
      return str.length > 12 ? `${str.slice(0, 12)}…` : str;
    }

    /** 复制到剪贴板：navigator.clipboard 缺席（Node 判据/老浏览器）静默不抛。 */
    function copyText(text) {
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          return navigator.clipboard.writeText(String(text));
        }
      } catch { /* 静默：复制是增强面，缺席不影响渲染 */ }
      return null;
    }

    /** kind → 标题词 DICT 键（未在册 kind 回落原值，不造词）。 */
    const KIND_TITLE_KEYS = { image: 'titleImage', video: 'titleVideo', music: 'titleMusic', voice: 'titleVoice', train: 'titleTrain' };

    /**
     * 友好标题（批次 A）：kind + 尺寸 + 格式 派生（如「图像 · 512×512 · PNG」）。
     * 纪律：不含 prompt（manifest 只存 lineage.promptHash，无 prompt 文本——用户裁决
     * 不存 prompt）；缺失维度直接省略（不显"未知"噪声）；kind 缺失回落 titleAsset。
     */
    function friendlyTitle(rec, t) {
      const dict = typeof t === 'function' ? ((k) => String(t(k))) : ((k) => DICT.zh[k]);
      const kindKey = rec && rec.kind && KIND_TITLE_KEYS[rec.kind] ? KIND_TITLE_KEYS[rec.kind] : 'titleAsset';
      const parts = [dict(kindKey)];
      const w = rec && Number.isFinite(rec.width) ? rec.width : null;
      const hgt = rec && Number.isFinite(rec.height) ? rec.height : null;
      if (w != null && hgt != null) parts.push(`${w}×${hgt}`);
      else if (w != null) parts.push(`${w}`);
      else if (hgt != null) parts.push(`${hgt}`);
      const mime = rec && rec.mime ? String(rec.mime) : '';
      if (mime) {
        const subtype = mime.split('/')[1] || mime;
        parts.push(subtype.toUpperCase());
      }
      const dur = rec && Number.isFinite(rec.durationS) && rec.durationS > 0 ? rec.durationS : null;
      if (dur != null) parts.push(humanDuration(dur * 1000)); // manifest 单位秒；humanDuration 口径毫秒，边界换算
      return parts.join(' · ');
    }

    // ── UX 打磨（2026-12-09 lead 差距清单 G-4）：资产行友好名构件 ──────────────
    // 显示名改「{类型} · {mm-dd hh:mm} · {所属场景名或「未挂场景」}」；
    // 原 sha 前缀降级为次行 meta（机检锚点 data-media-asset* 原样保留）。
    // 纪律不变：类型词走 DICT（未在册 kind 回落 titleAsset，不造词）；时间缺失走
    // timeUnobserved（不编时间）；场景名＝场景标题＞sceneId＞未挂场景（不猜）。
    function assetKindWord(rec, t) {
      const dict = typeof t === 'function' ? ((k) => String(t(k))) : ((k) => DICT.zh[k]);
      const kindKey = rec && rec.kind && KIND_TITLE_KEYS[rec.kind] ? KIND_TITLE_KEYS[rec.kind] : 'titleAsset';
      return dict(kindKey);
    }
    /** 紧凑时间（mm-dd hh:mm）：createdAt 优先/updatedAt 兜底/都无显"时间未观测"。 */
    function assetShortTime(rec, t) {
      const ms = Number.isFinite(rec && rec.createdAt) ? rec.createdAt
        : (Number.isFinite(rec && rec.updatedAt) ? rec.updatedAt : null);
      if (ms == null) return tk(t, 'timeUnobserved');
      try {
        const d = new Date(ms);
        const p = (x) => String(x).padStart(2, '0');
        return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
      } catch { return String(ms); }
    }
    /** 次行 meta 的尺寸/格式/时长段（friendlyTitle 去类型头——类型已进显示名，不重复）。 */
    function assetDetailMeta(rec, t) {
      const parts = [];
      const w = rec && Number.isFinite(rec.width) ? rec.width : null;
      const hgt = rec && Number.isFinite(rec.height) ? rec.height : null;
      if (w != null && hgt != null) parts.push(`${w}×${hgt}`);
      else if (w != null) parts.push(String(w));
      else if (hgt != null) parts.push(String(hgt));
      const mime = rec && rec.mime ? String(rec.mime) : '';
      if (mime) parts.push((mime.split('/')[1] || mime).toUpperCase());
      const dur = rec && Number.isFinite(rec.durationS) && rec.durationS > 0 ? rec.durationS : null;
      if (dur != null) parts.push(humanDuration(dur * 1000));
      return parts.join(' · ');
    }
    /** 所属场景名：场景标题＞sceneId＞「未挂场景」（sceneMeta 缺席回落 sceneId，不猜）。 */
    function assetSceneName(vr, sceneMeta, t) {
      const sceneId = vr && vr.scene && typeof vr.scene === 'object' && typeof vr.scene.sceneId === 'string' ? vr.scene.sceneId : '';
      if (!sceneId) return tk(t, 'assetSceneUnbound');
      const s = (sceneMeta || []).find((x) => x && x.sceneId === sceneId);
      return s && s.title ? String(s.title) : sceneId;
    }

    /** 字段值人性化呈现：bytes→humanBytes、durationMs→humanDuration、时间戳→humanTime、
     *  sha256→短哈希；其余走 present（缺失→未知，0/false 不吞）。枚举不翻译。 */
    function fmtField(f, v, t) {
      if (isMissing(v)) return unknownLabel(t);
      if (f === 'bytes') return humanBytes(v);
      if (f === 'durationS') return humanDuration(v * 1000); // 秒 → 毫秒口径
      if (f === 'lastSeenAt' || f === 'updatedAt') return humanTime(v);
      if (f === 'sha256') return shortHash(v);
      return present(v, t);
    }

    /** 共享样式（全部 --dsw-alias-* 宿主主题 token，无字面颜色）。 */
    const PS = {
      root: { display: 'flex', flexDirection: 'column', gap: 8, padding: 8, fontSize: 12, color: 'var(--dsw-alias-label-primary)' },
      head: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
      title: { fontSize: 13, fontWeight: 600 },
      meta: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)' },
      row: { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '2px 10px', border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 6, padding: '6px 8px', background: 'var(--dsw-alias-bg-layer-1)' },
      cell: { display: 'flex', gap: 6, minWidth: 0 },
      key: { color: 'var(--dsw-alias-label-secondary)', flex: '0 0 auto' },
      val: { color: 'var(--dsw-alias-label-primary)', overflowWrap: 'anywhere', minWidth: 0 },
      empty: { border: '1px dashed var(--dsw-alias-border-l2)', borderRadius: 6, padding: '10px 8px', color: 'var(--dsw-alias-label-secondary)', background: 'var(--dsw-alias-bg-layer-1)' },
      btn: { border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 6, background: 'var(--dsw-alias-bg-layer-1)', color: 'var(--dsw-alias-label-primary)', padding: '2px 10px', fontSize: 12, cursor: 'pointer' },
      section: { display: 'flex', flexDirection: 'column', gap: 6 },
      sectionTitle: { fontSize: 12, fontWeight: 600, color: 'var(--dsw-alias-label-secondary)' },
    };

    // 批次 E（2026-12-08）：表单输入样式去重——CreatePanel 与 Settings CRUD 表单
    // 原本各持一份逐字相同的 inputStyle/cfgInputStyle（3+ 处复制），收敛到这一份。
    const FORM_INPUT_STYLE = { border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 6, background: 'var(--dsw-alias-bg-layer-1)', color: 'var(--dsw-alias-label-primary)', padding: '4px 8px', fontSize: 12, width: '100%', boxSizing: 'border-box' };

    /**
 * 一条记录行：fields 与 list 返回字段逐字对应；render 可选（逐字段定制呈现）。
 * 批次 A（2026-12-08）：① 字段标签走 DICT 翻译（fieldLabel，未在册回落原名）；
 * ② 每个字段格带 data-media-record-field=原字段名（判据属性锚点，替代旧的
 *    "provider:" 文本正则——标签翻译后文本正则会漂）；③ 默认呈现走 fmtField
 *    （bytes/durationMs/时间戳/sha256 人性化；缺失仍显未知，0/false 不吞）。
 */
    function recordRow(fields, row, t, render) {
      return h('div', { style: PS.row, 'data-media-record': true },
        fields.map((f) => h('span', { key: f, style: PS.cell, 'data-media-record-field': f },
          h('span', { style: PS.key }, `${fieldLabel(f, t)}:`),
          h('span', { style: PS.val }, render ? render(f, (row || {})[f]) : fmtField(f, (row || {})[f], t)))));
    }

    /** 消息位（truncated/total/cached/note 这类非记录字段）：只在有值时呈现。 */
    function messageLine(v, t, render) {
      if (isMissing(v)) return null;
      return h('div', { style: PS.meta }, render ? render(v, t) : String(v));
    }

    // ── 批次 A（2026-12-08）：列表工具（客户端排序/筛选/搜索/分页）──────────
    // 纪律：纯客户端对已取回的 rows 做视图变换，**不新增数据通道**（取数仍走
    // fetchList/callHost 同一条路）；分页只隐藏不丢弃（total 对账不变）；
    // 搜索/筛选不碰 Host 侧概念（行内字段就是 Host 下发的全部字段）。
    // 2026-12-09 用户指定：分页模式 10 条每页（原 50——条数少时分页条不显，用户要可见的翻页节奏）。
    const LIST_PAGE_SIZE = 10;

    /** 行的可搜索文本：所有自身字符串/数值字段拼合（小写）。 */
    function rowHaystack(row) {
      if (!row || typeof row !== 'object') return '';
      const parts = [];
      for (const [k, v] of Object.entries(row)) {
        if (v == null) continue;
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') parts.push(`${k}:${v}`);
      }
      return parts.join(' ').toLowerCase();
    }

    /** 行的时间键：updatedAt/lastSeenAt 取第一个有限值，否则 0（缺时间排最后）。 */
    function rowTime(row) {
      if (!row || typeof row !== 'object') return 0;
      for (const k of ['updatedAt', 'lastSeenAt']) {
        if (Number.isFinite(row[k])) return row[k];
      }
      return 0;
    }

    /** 行的名称键：第一个在案的名称字段（model/runId/id/assetId/kind），否则 ''。 */
    function rowName(row) {
      if (!row || typeof row !== 'object') return '';
      for (const k of ['model', 'runId', 'id', 'assetId', 'kind']) {
        if (typeof row[k] === 'string' && row[k]) return row[k];
      }
      return '';
    }

    /**
     * 列表工具纯函数：筛选（单值/全部）→ 搜索（大小写不敏感子串）→ 排序
     * （timeDesc/timeAsc/name）→ 分页（页码夹到合法区间）。返回 visible/pageCount/total。
     */
    function applyListTools(rows, tools) {
      let out = Array.isArray(rows) ? rows.slice() : [];
      const total = out.length;
      const f = tools && tools.filter;
      if (f && f.field && f.value) out = out.filter((r) => r && r[f.field] === f.value);
      const q = tools && tools.query ? String(tools.query).trim().toLowerCase() : '';
      if (q) out = out.filter((r) => rowHaystack(r).includes(q));
      const sort = tools && tools.sort;
      if (sort === 'timeDesc') out.sort((a, b) => rowTime(b) - rowTime(a));
      else if (sort === 'timeAsc') out.sort((a, b) => rowTime(a) - rowTime(b));
      else if (sort === 'name') out.sort((a, b) => rowName(a).localeCompare(rowName(b)));
      const pageCount = Math.max(1, Math.ceil(out.length / LIST_PAGE_SIZE));
      const page = Math.min(Math.max(1, (tools && tools.page) || 1), pageCount);
      const visible = out.slice((page - 1) * LIST_PAGE_SIZE, page * LIST_PAGE_SIZE);
      return { visible, pageCount, page, total };
    }

    /**
     * 列表工具条 UI：搜索框 + 排序 + 筛选 + 分页（pageCount>1 才出分页）。
     * 全部控件带 data-media-list-* 锚点（只增不改）；受控组件，状态在面板侧。
     */
    function ListToolbar(props) {
      const t = props && props.t;
      const parts = [];
      if (props.onQuery) {
        parts.push(h('input', {
          type: 'search', style: { ...PS.btn, flex: 1, minWidth: 90, cursor: 'text', textAlign: 'left' },
          value: props.query || '', placeholder: tk(t, 'searchPlaceholder'),
          onChange: (e) => props.onQuery(e.target.value), 'data-media-list-search': true,
        }));
      }
      if (props.onSort) {
        parts.push(h('select', {
          style: { ...PS.btn, cursor: 'pointer' }, value: props.sort || '',
          onChange: (e) => props.onSort(e.target.value), 'data-media-list-sort': true,
        },
          h('option', { value: '' }, tk(t, 'sortLabel')),
          h('option', { value: 'timeDesc' }, tk(t, 'sortTimeDesc')),
          h('option', { value: 'timeAsc' }, tk(t, 'sortTimeAsc')),
          h('option', { value: 'name' }, tk(t, 'sortName'))));
      }
      if (props.onFilter && Array.isArray(props.filterOptions) && props.filterOptions.length) {
        parts.push(h('select', {
          style: { ...PS.btn, cursor: 'pointer' }, value: (props.filter && props.filter.value) || '',
          onChange: (e) => props.onFilter(e.target.value), 'data-media-list-filter': true,
        },
          h('option', { value: '' }, tk(t, 'filterAll')),
          props.filterOptions.map((v) => h('option', { key: v, value: v }, String(v)))));
      }
      if (parts.length) {
        return h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }, 'data-media-list-toolbar': true }, parts);
      }
      return null;
    }

    /** 分页条 UI：prev/next 夹边界，pageLabel 带 {a}/{b}。
     *  2026-12-09 用户反馈"资产没分页"：条数少 ⇒ pageCount=1 ⇒ 整条隐藏，用户以为
     *  没有分页。alwaysShow ⇒ 单页也渲染分页条（页码＋总条数），"有分页"看得见。 */
    function ListPager(props) {
      const t = props && props.t;
      if (!props) return null;
      if (props.alwaysShow) {
        if (!props.total) return null;
      } else if (!props.pageCount || props.pageCount <= 1) return null;
      const go = (p) => { if (typeof props.onPage === 'function') props.onPage(p); };
      const pages = Math.max(1, props.pageCount || 1);
      return h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', justifyContent: 'center' }, 'data-media-list-pager': true },
        h('button', { type: 'button', style: { ...PS.btn, opacity: props.page <= 1 ? 0.5 : 1 }, disabled: props.page <= 1, onClick: () => go(props.page - 1), 'data-media-list-prev': true }, tk(t, 'prevPage')),
        h('span', { style: PS.meta },
          tk(t, 'pageLabel').replace('{a}', String(props.page)).replace('{b}', String(pages)),
          props.total ? ` · ${tk(t, 'totalLabel').replace('{n}', String(props.total))}` : ''),
        h('button', { type: 'button', style: { ...PS.btn, opacity: props.page >= pages ? 0.5 : 1 }, disabled: props.page >= pages, onClick: () => go(props.page + 1), 'data-media-list-next': true }, tk(t, 'nextPage')));
    }

    // 2026-12-09 用户要求：媒体面板入库走 DSH-Phone 选图桥（一键直选，无中间步骤）——
    // 页面 callHandler('onMediaPickRequest', {source, requestId}) ⇒ App 开系统选图器
    // ⇒ base64 经 window.__dshMediaPick.deliver(requestId, …) 回写 ⇒ Promise 以 File 兑现。
    // 旧 APK 没有该 handler ⇒ callHandler 挂起或抛 ⇒ 超时/拒绝 ⇒ 面板落回旧桥等待路径
    // （armed），不死路。PC 无 flutter 桥 ⇒ 调用方直接走 file input，不进本函数。
    const MEDIA_PICK_TIMEOUT_MS = 2500;
    function mediaPickRequest(source) {
      return new Promise((resolve, reject) => {
        try {
          if (typeof window === 'undefined' || !window.flutter_inappwebview
              || typeof window.flutter_inappwebview.callHandler !== 'function') {
            reject(new Error('flutter bridge absent'));
            return;
          }
          if (!window.__dshMediaPick) {
            const waiters = {};
            window.__dshMediaPickWaiters = waiters;
            window.__dshMediaPick = {
              deliver: (id, b64, name, mime) => {
                const w = waiters[id];
                if (!w) return; // 无等待者（超时已清/重复回写）⇒ 如实丢，不编结果
                delete waiters[id];
                try {
                  const bin = atob(b64);
                  const bytes = new Uint8Array(bin.length);
                  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
                  w.resolve(new File([bytes], name || 'image.jpg', { type: mime || 'image/jpeg' }));
                } catch (e) { w.reject(e); }
              },
            };
          }
          const waiters = window.__dshMediaPickWaiters;
          const id = `mp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
          const timer = setTimeout(() => {
            if (waiters[id]) { delete waiters[id]; reject(new Error('media pick timeout')); }
          }, MEDIA_PICK_TIMEOUT_MS);
          waiters[id] = {
            resolve: (f) => { clearTimeout(timer); resolve(f); },
            reject: (e) => { clearTimeout(timer); reject(e); },
          };
          window.flutter_inappwebview.callHandler('onMediaPickRequest', { source, requestId: id });
        } catch (e) { reject(e); }
      });
    }

    /** 刷新按钮：只调注入的 refresh 回调（apply 世界收口），不自拼 RPC。 */
    function refreshButton(t, refresh) {
      return h('button', {
        type: 'button', style: PS.btn, 'data-media-refresh': true,
        onClick: () => { if (typeof refresh === 'function') refresh(); },
      }, typeof t === 'function' ? t('refresh') : DICT.zh.refresh);
    }

    const tk = (t, key) => (typeof t === 'function' ? String(t(key)) : (DICT.zh[key] || key));

    // 2026-12-11「开箱可配置」：内置类型标签（Host 目录 id → 本地词表 cfgTypeId_<id>；
    // 未知 id 回退原样 id——目录加新类型而词表没跟时显示裸 id，不编中文）。
    const typeLabel = (t, id) => { const key = `cfgTypeId_${id}`; const v = tk(t, key); return v === key ? String(id) : v; };

    // ── Queue 页签（media_job{action:"list"}，src/tools/index.mjs :252-263）──
    // 记录字段：runId / state / kind / provider / externalId / updatedAt（逐字）。
    // 消息位：truncated（有值才渲染）。数据缺失（payload 为 null）→ noData 占位，
    // 不编 0 条作业。
    // P1-4（2026-12-08）：非终态行渲染取消按钮（cancelJob 句柄由 panelInject 给，
    // 走同一条 fetchList 通道；缺席 ⇒ 按钮不渲染、不抛错——ServicesPanel 的
    // svcAction 同款降级纪律）。行内 busy/结果如实上屏，不装"已取消"。
    function QueuePanel(props) {
      const t = props && props.t;
      const payload = props && props.data;
      const jobs = payload && Array.isArray(payload.jobs) ? payload.jobs : null;
      const cancelJob = props && typeof props.cancelJob === 'function' ? props.cancelJob : null;
      const [cancelState, setCancelState] = useState({});
      // 批次 A（2026-12-08）：列表工具状态（搜索/排序/筛选/分页——纯客户端视图变换）。
      const [query, setQuery] = useState('');
      const [sort, setSort] = useState('');
      const [filterVal, setFilterVal] = useState('');
      const [page, setPage] = useState(1);
      const filterOptions = jobs ? [...new Set(jobs.map((j) => j && j.kind).filter(Boolean))] : [];
      const tool = applyListTools(jobs, { query, sort, filter: filterVal ? { field: 'kind', value: filterVal } : null, page });
      const doCancel = (runId) => {
        if (!cancelJob) return;
        setCancelState((s) => ({ ...s, [runId]: { busy: true } }));
        Promise.resolve(cancelJob({ action: 'cancel', runId }))
          .then((r) => {
            const ok = !!(r && r.ok);
            const note = r && (r.note ?? r.error ?? null);
            setCancelState((s) => ({ ...s, [runId]: { busy: false, ok, text: ok ? `${tk(t, 'cancelDone')}${note ? `: ${note}` : ''}` : `${tk(t, 'cancelFailed')}: ${note ?? 'unknown'}` } }));
          })
          .catch((e) => setCancelState((s) => ({ ...s, [runId]: { busy: false, ok: false, text: `${tk(t, 'cancelFailed')}: ${e && e.message ? e.message : String(e)}` } })));
      };
      // 批次 D（2026-12-08）：state 视觉区分——成功绿/失败红/取消黄（宿主主题 token，
      // 无字面颜色）；运行中/排队中保持主色。枚举值本身不翻译（词表之家纪律）。
      const STATE_COLORS = {
        succeeded: 'var(--dsw-alias-state-success-primary)',
        failed: 'var(--dsw-alias-state-error-primary)',
        cancelled: 'var(--dsw-alias-state-warn-primary)',
      };
      // 批次 D（2026-12-08）：run.failure 上屏（code/stage/message 如实呈现，
      // 不造词不猜测；缺席不渲染——失败原因只在 Host 落了 failure 时才有）。
      const failureText = (job) => {
        const f = job && job.failure;
        if (!f || typeof f !== 'object') return null;
        const parts = [];
        if (f.code) parts.push(String(f.code));
        if (f.stage) parts.push(String(f.stage));
        const msg = f.message ?? f.detailRedacted ?? null;
        if (msg) parts.push(String(msg));
        return parts.length ? parts.join(' · ') : null;
      };
      // 2026-12-09 UX 施工（lead 裁决②：资产面板同款嵌套跟进）：内层自渲「队列」标题＋刷新删除——
      // 外层（页签 chip/分区头）已渲 queueTitle；head 内无独特控件（纯标题＋刷新），整块删。
      return h('div', { style: PS.root, 'data-media-panel': 'queue' },
        jobs === null
          ? h('div', { style: PS.empty }, tk(t, 'noData'))
          : jobs.length === 0
            ? h('div', { style: PS.empty }, tk(t, 'emptyList'))
            : h('div', { style: PS.section },
              h(ListToolbar, {
                t, query, onQuery: setQuery, sort, onSort: setSort,
                filter: filterVal ? { field: 'kind', value: filterVal } : null,
                onFilter: setFilterVal, filterOptions, page, onPage: setPage,
              }),
              tool.visible.length === 0
                ? h('div', { style: PS.empty, 'data-media-list-empty': true }, tk(t, 'noSearchHit'))
                : tool.visible.map((job, i) => {
                  const cs = job && job.runId ? cancelState[job.runId] : null;
                  const cancellable = !!(cancelJob && job && !TERMINAL_STATES.has(job.state));
                  const ft = failureText(job);
                  return h('div', { key: (job && job.runId) || i, style: { display: 'flex', flexDirection: 'column', gap: 4 } },
                    recordRow(['runId', 'state', 'kind', 'provider', 'externalId', 'updatedAt'], job, t, (f, v) => {
                      if (f === 'state') {
                        const color = STATE_COLORS[v];
                        return color ? h('span', { style: { color }, 'data-media-job-state': v }) : present(v, t);
                      }
                      return fmtField(f, v, t);
                    }),
                    ft ? h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-state-error-primary)' }, 'data-media-job-failure': (job && job.runId) || '' }, `${tk(t, 'fldFailure')}: ${ft}`) : null,
                    cancellable
                      ? h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
                        h('button', {
                          type: 'button', style: { ...PS.btn, opacity: cs && cs.busy ? 0.6 : 1 },
                          disabled: !!(cs && cs.busy),
                          onClick: () => doCancel(job.runId), 'data-media-cancel': job.runId,
                        }, cs && cs.busy ? tk(t, 'cancelBusy') : tk(t, 'cancelJob')),
                        cs && cs.text ? h('span', { style: PS.meta }, cs.text) : null)
                      : null);
                }),
              h(ListPager, { t, page: tool.page, pageCount: tool.pageCount, onPage: setPage })),
        messageLine(payload && payload.truncated, t, (v) => tk(t, 'truncated')));
    }

    // 功能 A（2026-12-07）：按 mime 选预览/播放元素。image→<img> 缩略；audio→<audio controls>；
// video→<video controls>；其余→null（不编预览）。url 是内容寻址 /media/objects/<assetId>，
// 浏览器经隧道带会话取字节（Host 侧 publishGate 自校验 visibility）。
function assetPreview(item, t, onImageClick, altText) {
      const url = item && item.objectUrl;
      const mime = (item && item.mime) || '';
      if (!url) return null;
      const mediaStyle = { maxWidth: '100%', maxHeight: 220, borderRadius: 6, border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsw-alias-bg-layer-1)' };
      if (mime.indexOf('image/') === 0) {
        // 批次 G1：objectFit contain——maxWidth/maxHeight 夹取后盒比例与内容不符时
        // 默认 fill 会拉伸变形（用户截图实证 video 拉伸；img 同险同防）。
        // 2026-12-09 用户要求：① 图片点击放大预览（onImageClick ⇒ 面板 lightbox 全屏）；
        // ② alt 改资产标题——旧版 alt="预览" 在图加载失败时满屏显"预览"二字
        //   （用户实证"不少预览字样没作用多余"），失败时至少显得出是哪个资产。
        return h('img', { src: url, alt: altText || String((item && item.assetId) || ''), loading: 'lazy', style: { ...mediaStyle, objectFit: 'contain', cursor: onImageClick ? 'zoom-in' : 'default' }, onClick: onImageClick || undefined, 'data-media-asset-preview': 'image' });
      }
      if (mime.indexOf('audio/') === 0) {
        return h('audio', { src: url, controls: true, preload: 'metadata', style: { width: '100%' }, 'data-media-asset-preview': 'audio' });
      }
      if (mime.indexOf('video/') === 0) {
        // 批次 G1（用户截图实证拉伸变形）：根因＝<video> 默认 object-fit:fill，
        // mediaStyle 只有 max 约束——盒比例与内容比例不符时内容被拉伸。
        // 修：width 100% + height auto（比例由内在尺寸驱动）+ objectFit contain
        // 兜底（极端夹取时 letterbox 黑边，不变形）。
        return h('video', { src: url, controls: true, preload: 'metadata', style: { ...mediaStyle, width: '100%', height: 'auto', objectFit: 'contain' }, 'data-media-asset-preview': 'video' });
      }
      return h('span', { style: PS.meta }, tk(t, 'noPreview'));
    }

    // ── Assets 页签（media_asset{action:"list"} :341-352 + {action:"get"} :325-339）
    // list 返回只有 assetIds[] 与 total：列表行渲染 assetId，total 进消息位。
    // 单项 summary 经 get 取回后渲染（mime/bytes/width/height/durationMs/sha256/
    // truth/compliance 逐字）；未取回前该行只有 id + summaryPending，不编摘要。
    // W1⑦（2026-12-09）：模式过滤芯片（standard＝今天平铺【回归锚点逐字不动】/
    // scene＝按 sceneId 分组视图，组头＝sceneId＋类型徽章）＋role 过滤芯片（7 词表值）。
    // 分组视图手机形态沿用 SceneStudio 的 formFactor 判据（单列堆叠）。
    // role 词表与 src/core/asset-index.mjs ROLE_VALUES 同源（selfcheck 交叉对账）。
    const ASSET_ROLE_VALUES = ['source', 'anchor', 'keyframe', 'take', 'film', 'standard', 'frame'];
    // 2026-12-09T23:5x 修复 role 芯片标签：旧 `role_${r}` snake 键取不到 DICT camelCase 键⇒回落原值泄漏工程师词汇；
    // 改映射表零括号直取（防手滑括号）。键与 DICT roleSource… 逐字同源。
    const ROLE_LABEL_KEY = { source: 'roleSource', anchor: 'roleAnchor', keyframe: 'roleKeyframe', take: 'roleTake', film: 'roleFilm', standard: 'roleStandard', frame: 'roleFrame' };
    function AssetPanel(props) {
      const t = props && props.t;
      const payload = props && props.data;
      const summaries = (props && props.summaries) || null;
      // 批次 A（2026-12-08）：列表工具状态（搜索/排序/筛选/分页——纯客户端视图变换）。
      // 2026-12-09 用户要求：默认时间倒序（最新在前）；host list 也已按时间倒序下发，
      // 客户端再排一次是稳态（旧数据/无 items 退回路径同序）。
      const [query, setQuery] = useState('');
      const [sort, setSort] = useState('timeDesc');
      const [filterVal, setFilterVal] = useState('');
      const [page, setPage] = useState(1);
      // W1⑦（2026-12-09）：双模＋role 过滤（additive——standard 平铺＝回归锚点不动）。
      // 模式芯片：standard＝今天平铺 / scene＝按 sceneId 分组（组头＝sceneId＋类型徽章）；
      // role 芯片：7 词表值，激活 ⇒ 数据缝换 loadRemote('asset',{action:'list',role})
      // 取数结果；loadRemote 缺席 ⇒ 全量上客户端过滤 role 兜底（别假设索引一定在，spec §1）。
      const loadRemote = props && typeof props.loadRemote === 'function' ? props.loadRemote : null;
      const [assetMode, setAssetMode] = useState('standard');   // standard | scene
      const [roleFilter, setRoleFilter] = useState('');         // ''＝全部；其余＝role 词表值
      const [roleData, setRoleData] = useState(null);           // role 过滤取数结果；null＝未取/无过滤
      const [roleError, setRoleError] = useState(null);         // 取数失败原因（如实上屏）
      const [sceneMeta, setSceneMeta] = useState(null);        // 场景列表（组头类型徽章源）；null＝未取
      const [sceneMetaError, setSceneMetaError] = useState(null);
      const [formFactor, setFormFactor] = useState('pc');
      const rootRef = useRef(null);
      const filtering = roleFilter !== '';
      // 有效数据源：role 过滤激活 ⇒ 取数结果（loadRemote 在场）或原 payload（缺席兜底路）；
      // 否则＝今天的 props.data 路径（standard 平铺逐字回归）。
      const effPayload = filtering ? (loadRemote ? roleData : payload) : payload;
      const effIds = effPayload && Array.isArray(effPayload.assetIds) ? effPayload.assetIds : null;
      // 2026-12-09 用户要求：删除（两步确认）。delState[id] = {confirming, busy, note}；
      // 首点删除 ⇒ confirming（行内出"确认删除？/确认/取消"）；再点确认 ⇒ approve:true 走
      // host gc 四步回收；结果如实上屏（usedBy>0 拒删回显占用者），成功 ⇒ 清行 + refresh。
      const deleteAsset = props && typeof props.deleteAsset === 'function' ? props.deleteAsset : null;
      const [delState, setDelState] = useState({});
      // 2026-12-09 用户要求：图片点击放大预览——lightbox 全屏浮层（点任意处关闭）。
      const [lightbox, setLightbox] = useState(null);
      // G-5（2026-12-09 lead 差距清单）：phone 形态资产面板默认折叠（创作面独占主路径）。
      // collapseUser：null＝随形态默认（phone 折叠/pc 展开）；true/false＝用户手动态优先。
      const doDelete = (id, force) => {
        if (!deleteAsset) return;
        setDelState((s) => ({ ...s, [id]: { ...(s[id] || {}), busy: true, note: null, inUse: false } }));
        // 2026-12-09 修复"删除失败"真根因：host delete 回的是 gc 原生形态
        // {results:[逐资产结果], approvalRequests}——顶层无 ok/error 字段。旧代码只看
        // r.ok ⇒ 成功/拒删/跳过全报"delete failed"，且成功后不刷列表（行留在原地、
        // 用户对着旧行反复点）。现按逐资产结果如实解析：deleted ⇒ 成功+刷新；
        // IN_USE ⇒ 列出引用方＋给强制删除入口；其余 denied/skipped ⇒ 原因上屏。
        Promise.resolve(deleteAsset({ action: 'delete', assetId: id, approve: true, approved: true, reason: 'panel-delete-confirm', force: !!force }))
          .then((r) => {
            const entry = r && Array.isArray(r.results) && r.results.length ? r.results[0] : null;
            const ok = (r && r.ok === true) || (entry && entry.deleted === true);
            if (ok) {
              setDelState((s) => { const n = { ...s }; delete n[id]; return n; });
              if (typeof props.refresh === 'function') props.refresh();
              return;
            }
            let note = (r && (r.error ?? r.note ?? r.message)) || '';
            let inUse = false;
            if (!note && entry) {
              if (entry.denied === 'IN_USE') {
                inUse = true;
                note = `${tk(t, 'deleteInUse')}${entry.usedBy}：${(entry.referrers || []).slice(0, 4).join('、') || '—'}`;
              } else if (entry.denied) {
                note = `${entry.denied}${entry.note ? `：${entry.note}` : ''}`;
              } else if (entry.skipped) {
                note = t[`deleteSkipped_${entry.skipped}`] || entry.skipped;
              }
            }
            note = note || 'delete failed';
            setDelState((s) => ({ ...s, [id]: { confirming: true, busy: false, note, inUse } }));
          })
          .catch((e) => {
            setDelState((s) => ({ ...s, [id]: { confirming: true, busy: false, note: String((e && e.message) || e) } }));
          });
      };
      // W1⑦：role 过滤芯片 ⇒ loadRemote('asset',{action:'list',role}) 取数（Host 走
      // 索引/全扫过滤；客户端再按 role 复核一道是索引失步的双保险）。失败 ⇒ 原因上屏。
      // loadRemote 缺席 ⇒ 不取数（数据缝走 effPayload 的客户端过滤兜底路）。
      useEffect(() => {
        if (!roleFilter || !loadRemote) { setRoleData(null); setRoleError(null); return; }
        let dead = false;
        setRoleError(null);
        Promise.resolve(loadRemote('asset', { action: 'list', role: roleFilter }))
          .then((out) => { if (!dead) { setRoleData(out && typeof out === 'object' ? out : null); setRoleError(null); } })
          .catch((e) => { if (!dead) { setRoleData(null); setRoleError(sceneErrText(e)); } });
        return () => { dead = true; };
      }, [roleFilter, loadRemote]);
      // W1⑦：scene 模式组头类型徽章源＝场景列表（sceneId→type）。缝缺席 ⇒ 徽章
      // 明说不可用（不编类型）。只取一次（sceneMeta/sceneMetaError 在场即停）。
      useEffect(() => {
        if (assetMode !== 'scene' || !loadRemote || sceneMeta || sceneMetaError) return;
        Promise.resolve(loadRemote('scene', { action: 'list' }))
          .then((out) => { setSceneMeta(out && Array.isArray(out.scenes) ? out.scenes : []); })
          .catch((e) => { setSceneMetaError(sceneErrText(e)); });
      }, [assetMode, loadRemote]);
      // W8 形态判定（沿用 SceneStudio 判据：容器宽<720 或 pointer:coarse ⇒ phone）。
      // 测试缝 formFactorOverride 直接指定（Node 判据环境无 DOM）。
      useEffect(() => {
        const override = props && props.formFactorOverride;
        if (override === 'pc' || override === 'phone') { setFormFactor(override); return; }
        try {
          const el = rootRef.current;
          const w = el && typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect().width : 0;
          const coarse = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
            ? window.matchMedia('(pointer:coarse)').matches === true : false;
          setFormFactor(sceneFormFactor(w, coarse));
        } catch { setFormFactor('pc'); }
      }, [props && props.formFactorOverride]);
      // G-5：折叠态＝用户手动态优先，否则随形态（phone 默认折叠）。
      // 计数＝有效数据源条数（effIds 优先/total 兜底/无 ⇒ '?'，不编数）。
      const assetCount = effIds ? effIds.length
        : (effPayload && Number.isFinite(effPayload.total) ? effPayload.total : null);
      // 2026-12-09 UX 施工（用户「资产下面怎么还套这一层资产」）：内层「资产」标题＋刷新行删除——
      // 一个面板只留一个标题（右栏＝页签 chip、主区域＝分区头，外层已渲 assetsTitle）。内层刷新
      // 与外层 doLoad 是同一函数（props.refresh 最终解析为 MediaTabBody 的 doLoad，只重取资产
      // 列表；不重取 sceneMeta/role 词表——那两个各有专属 effect），职责重复 ⇒ 删（主区域另有
      // 页级 refreshAll）。若将来要"重取 sceneMeta"这类独特职责刷新，挂筛选工具条小图标钮，
      // 不再回双标题。
      // lead 裁决（2026-12-09）：右栏刷新钮**不补**——用户面向面是主区域（外层页签头已有
      // 「资产＋刷新」），右栏是会话面板非媒体面，不堆冗余控件。
      // 2026-12-10 用户反馈推翻 G-5 内层折叠条：「有两个资产的标题，不合适／要点两次才能出列表」——
      // 外层 section 头（▾ 资产）已提供折叠 affordance，内层「资产（N）」条属双标题＋多一次点击 ⇒ 整块移除；
      // 列表默认直出（一次点击出列表），phone 折叠诉求由外层 section 头承担。锚点 data-media-asset-collapse 退役。
      return h('div', { style: PS.root, ref: rootRef, 'data-media-panel': 'assets' },
        // 2026-12-09 UX 施工（用户「过滤筛选项怎么搞到一块」）：筛选工具条两行收拢＋分组小标签
        // （PS.meta 字号）。行1＝视图 [标准平铺|场景分组] · 角色 [全部|7 词表值]；行2（标准平铺
        // 视图，见下）＝类型/排序/搜索。纪律：data-* 锚点值逐字不动
        // （data-media-asset-mode/-mode-chips/-role-chips/-role-filter）；芯片按钮文案与交互
        // （setAssetMode/setRoleFilter＋setPage(1)）逐字不动（scene-ui2 钉）。
        h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' } },
          h('span', { style: PS.meta }, tk(t, 'filterViewLabel')),
          // W1⑦：模式过滤芯片（additive——平铺工具条/分页锚点不动）。
          // standard＝今天平铺【回归锚点逐字不动】；scene＝按 sceneId 分组视图。
          // 锚点：data-media-asset-mode="standard|scene"。
          h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }, 'data-media-asset-mode-chips': true },
            [{ m: 'standard', key: 'assetModeStandard' }, { m: 'scene', key: 'assetModeScene' }].map(({ m, key }) => h('button', {
              key: m, type: 'button',
              style: { ...PS.btn, background: assetMode === m ? 'var(--dsw-alias-state-business-primary)' : undefined, color: assetMode === m ? 'var(--dsw-alias-bg-layer-0)' : undefined, fontWeight: assetMode === m ? 600 : 400 },
              onClick: () => { setAssetMode(m); setPage(1); },
              'data-media-asset-mode': m,
            }, tk(t, key)))),
          h('span', { style: PS.meta }, tk(t, 'filterRoleLabel')),
          // W1⑦：role 过滤芯片（7 词表值＋全部）。锚点：data-media-asset-role-filter="<role|all>"。
          // 点中同一 role＝取消过滤；换 role＝重发 loadRemote('asset',{action:'list',role})。
          h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }, 'data-media-asset-role-chips': true },
            h('button', {
              key: 'all', type: 'button',
              style: { ...PS.btn, background: !filtering ? 'var(--dsw-alias-state-business-primary)' : undefined, color: !filtering ? 'var(--dsw-alias-bg-layer-0)' : undefined, fontWeight: !filtering ? 600 : 400 },
              onClick: () => { setRoleFilter(''); setPage(1); },
              'data-media-asset-role-filter': 'all',
            }, tk(t, 'filterAll')),
            ASSET_ROLE_VALUES.map((r) => h('button', {
              key: r, type: 'button',
              style: { ...PS.btn, background: roleFilter === r ? 'var(--dsw-alias-state-business-primary)' : undefined, color: roleFilter === r ? 'var(--dsw-alias-bg-layer-0)' : undefined, fontWeight: roleFilter === r ? 600 : 400 },
              onClick: () => { setRoleFilter(roleFilter === r ? '' : r); setPage(1); },
              'data-media-asset-role-filter': r,
              // 2026-12-09T23:4x 修复：标签键 camelCase（roleSource…），旧 `role_${r}` snake 取不到键⇒回落原值泄漏工程师词汇（w16 文案曾未真正上芯片，测试只钉锚点未钉文案）。
            }, tk(t, ROLE_LABEL_KEY[r]))))),
        // 2026-12-09 用户要求：图片放大预览浮层——fixed 全屏（DOM 位置无关，紧跟头部即可）；
        // 点任意处关闭；图加载失败时浮层内如实显 alt（不装"已放大"）。
        lightbox ? h('div', {
          style: { position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,0.85)', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'zoom-out', padding: 12, boxSizing: 'border-box' },
          onClick: () => setLightbox(null), 'data-media-lightbox': 'true',
        }, h('img', { src: lightbox.url, alt: lightbox.title || '', style: { maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', borderRadius: 6 }, 'data-media-lightbox-img': 'true' })) : null,
        // W1⑦：role 过滤取数在途/失败 ⇒ 专属状态（不拿"暂无数据"冒充加载中/失败）。
        filtering && loadRemote && !roleData && !roleError
          ? h('div', { style: PS.empty, 'data-media-asset-role-loading': true }, tk(t, 'loadingLabel'))
          : filtering && loadRemote && roleError
            ? h('div', { style: PS.empty, 'data-media-asset-role-error': true }, `${tk(t, 'loadFailedLabel')}: ${roleError}`)
            : effIds === null
              ? h('div', { style: PS.empty }, tk(t, 'noData'))
              : effIds.length === 0
                ? h('div', { style: PS.empty }, filtering ? tk(t, 'assetRoleEmpty') : tk(t, 'emptyList'))
                : (function () {
              // 功能 A（2026-12-07）：优先用 list 附带的 items（含 mime/kind/objectUrl），
              // 无 items（旧契约/判据环境）退回 assetIds + summaries。
              // 批次 A（2026-12-08）：标题改 friendlyTitle（kind·尺寸·格式·时长），
              // assetId 降级为短哈希芯片 + 复制按钮（完整值在 title 提示与复制里）。
              // W1⑦：数据源随 role 过滤切到 effPayload（缝缺席 ⇒ 客户端过滤兜底路）。
              const items = effPayload && Array.isArray(effPayload.items) ? effPayload.items : null;
              const entries = items
                ? items.map((it) => ({ id: it.assetId, item: it }))
                : effIds.map((id) => ({ id, item: null }));
              // W1⑦：ids-only（无 items）＋role 过滤激活 ⇒ 没有 role 字段可滤 ⇒ 明说
              // "过滤不可用"（不拿空集冒充"该角色无资产"）。
              if (filtering && !items) {
                return h('div', { style: PS.empty, 'data-media-asset-role-unsupported': true }, tk(t, 'assetRoleNoField'));
              }
              // 扁平视图行（列表工具在扁平字段上搜索/排序/筛选；item 字段摊平）。
              const viewRowsAll = entries.map(({ id, item }) => ({ assetId: id, ...(item || {}) }));
              // W1⑦：客户端 role 复核双保险——loadRemote 缺席时这是唯一过滤路；
              // loadRemote 在场时 Host 已滤（索引/全扫），此为 no-op（manifest 是真相，不猜）。
              const viewRows = filtering ? viewRowsAll.filter((r) => (r.role ?? null) === roleFilter) : viewRowsAll;
              const entryOf = new Map(entries.map((e) => [e.id, e]));
              // 行渲染（标准平铺与场景分组视图共用——markup/锚点逐字一致，W1⑦ 加性提取）。
              const rowFor = (vr) => {
                const id = vr.assetId;
                const entry = entryOf.get(id) || { id, item: null };
                const item = entry.item;
                const has = summaries && Object.prototype.hasOwnProperty.call(summaries, id);
                const summary = has ? summaries[id] : undefined;
                const url = item && item.objectUrl ? item.objectUrl : null;
                const mime = (item && item.mime) || '';
                const isPlayable = mime.indexOf('audio/') === 0 || mime.indexOf('video/') === 0;
                // 友好标题的数据源：items 字段优先，summary 兜底（都不猜）。
                const titleRec = {
                  kind: (item && item.kind) || null,
                  width: Number.isFinite(vr.width) ? vr.width : (summary ? summary.width : undefined),
                  height: Number.isFinite(vr.height) ? vr.height : (summary ? summary.height : undefined),
                  mime: mime || (summary ? summary.mime : ''),
                  durationS: Number.isFinite(vr.durationS) ? vr.durationS : (summary ? summary.durationS : undefined),
                };
                // G-4（2026-12-09 lead 差距清单）：显示名改「{类型} · {mm-dd hh:mm} ·
                // {所属场景名或「未挂场景」}」；sha 前缀＋尺寸/格式/时长＋完整时间降级
                // 为次行 meta（data-media-asset* 机检锚点原样保留，复制/提示行为不变）。
                const kindWord = assetKindWord(titleRec, t);
                const shortTime = assetShortTime(vr, t);
                const sceneName = assetSceneName(vr, sceneMeta, t);
                const detailMeta = assetDetailMeta(titleRec, t);
                return h('div', { key: id, style: { display: 'flex', flexDirection: 'column', gap: 6 } },
                  h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
                    h('span', { style: { fontSize: 13, fontWeight: 600 }, 'data-media-asset-title': id }, `${kindWord} · ${shortTime} · ${sceneName}`)),
                  h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }, 'data-media-asset-meta': id },
                    h('span', {
                      style: { ...PS.meta, border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 4, padding: '0 4px', cursor: 'copy' },
                      title: String(id), 'data-media-asset': id, 'data-media-asset-copy': id,
                      onClick: () => { copyText(id); },
                    }, shortHash(id)),
                    detailMeta ? h('span', { style: PS.meta }, detailMeta) : null,
                    // 批次 G2：产出时间（createdAt 优先/updatedAt 兜底/都无显"时间未观测"）
                    h('span', { style: PS.meta, 'data-media-asset-time': id }, assetTimeText(vr, t))),
                  // 2026-12-09 用户要求：图片点击放大——整图可点（zoom-in 光标），
                  // lightbox 全屏看原图；alt 同步给资产标题（失败时不再满屏"预览"）。
                  url ? assetPreview(item, t, () => setLightbox({ url, title: friendlyTitle(titleRec, t) }), friendlyTitle(titleRec, t)) : null,
                  h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
                    // 2026-12-09 用户要求：下载与 DSH-Phone APK 劫持下载接线——
                    // APK 桥（window.__dshArtifactBridge）认 data-file-path chip，title 放
                    // 带扩展名导出链接（桥按扩展名判资源型 ⇒ 走 SFTP 下载分支，路径即真文件）；
                    // 桌面浏览器无桥 ⇒ 同元素原生 <a download> HTTP 下载（download 属性给保存名）。
                    url ? h('a', {
                      href: url,
                      download: (item && item.downloadName) || id,
                      title: (item && item.exportPath) || url,
                      'data-file-path': (item && item.exportPath) || '',
                      style: PS.btn, 'data-media-asset-download': id,
                    }, tk(t, 'downloadLabel')) : null,
                    // 2026-12-09 用户要求：删除按钮＋行内两步确认（首点出确认问，再点才删）。
                    // deleteAsset 句柄缺席 ⇒ 不渲染（判据/旧通道环境同 QueuePanel 降级纪律）。
                    deleteAsset ? h('span', { style: { display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }, 'data-media-asset-del': id },
                      (delState[id] && delState[id].confirming) ? h('span', { style: PS.meta, 'data-media-asset-del-q': id }, tk(t, 'deleteConfirmQ')) : null,
                      (delState[id] && delState[id].confirming)
                        ? h('button', { type: 'button', style: PS.btn, disabled: !!(delState[id] && delState[id].busy), onClick: () => doDelete(id), 'data-media-asset-del-confirm': id }, (delState[id] && delState[id].busy) ? tk(t, 'deleteBusy') : tk(t, 'deleteConfirmBtn'))
                        : h('button', { type: 'button', style: PS.btn, onClick: () => setDelState((s) => ({ ...s, [id]: { confirming: true, busy: false, note: null } })), 'data-media-asset-del-btn': id }, tk(t, 'deleteLabel')),
                      (delState[id] && delState[id].confirming)
                        ? h('button', { type: 'button', style: PS.btn, disabled: !!(delState[id] && delState[id].busy), onClick: () => setDelState((s) => { const n = { ...s }; delete n[id]; return n; }), 'data-media-asset-del-cancel': id }, tk(t, 'deleteCancel'))
                        : null,
                      // 2026-12-09：IN_USE 拒删后给强制删除入口（gc 原生支持 force；
                      // 下游血缘会被 gc 断链标记，引用方显"断链"不显假数据）。
                      (delState[id] && delState[id].inUse)
                        ? h('button', { type: 'button', style: PS.btn, disabled: !!(delState[id] && delState[id].busy), onClick: () => doDelete(id, true), 'data-media-asset-del-force': id }, tk(t, 'deleteForce'))
                        : null,
                      (delState[id] && delState[id].note) ? h('span', { style: PS.meta, 'data-media-asset-del-note': id }, delState[id].note) : null) : null,
                    url && isPlayable ? h('span', { style: PS.meta }, tk(t, 'playbackNote')) : null,
                    has ? null : h('span', { style: PS.meta }, tk(t, 'summaryPending'))),
                  has
                    ? recordRow(['mime', 'bytes', 'width', 'height', 'durationS', 'sha256', 'truth', 'compliance'], summary, t, (f, v) => {
                      if (f === 'compliance') return complianceCell(v, t);
                      if (f === 'truth') return truthCell(v, t);
                      return fmtField(f, v, t);
                    })
                    : null);
              };
              // W1⑦：scene 模式——按 sceneId 分组（组头＝sceneId＋类型徽章）；
              // 手机形态（W8 规则沿用 SceneStudio 判据）单列堆叠。
              if (assetMode === 'scene') {
                const sorted = viewRows.slice().sort((a, b) => rowTime(b) - rowTime(a));
                const groups = [];
                const byScene = new Map();
                for (const vr of sorted) {
                  const info = vr.scene && typeof vr.scene === 'object' && typeof vr.scene.sceneId === 'string' && vr.scene.sceneId ? vr.scene : null;
                  const key = info ? info.sceneId : '';
                  if (!byScene.has(key)) { byScene.set(key, []); groups.push(key); }
                  byScene.get(key).push(vr);
                }
                const typeOf = (sceneId) => {
                  const s = (sceneMeta || []).find((x) => x && x.sceneId === sceneId);
                  return s && typeof s.type === 'string' ? s.type : null;
                };
                return h('div', {
                  style: { display: 'grid', gridTemplateColumns: formFactor === 'phone' ? '1fr' : 'repeat(2, minmax(0, 1fr))', gap: 8, alignItems: 'start' },
                  'data-media-asset-groups': true,
                  'data-media-asset-groups-cols': formFactor === 'phone' ? 1 : 2,
                  'data-media-form-factor': formFactor,
                }, groups.length === 0
                  ? h('div', { style: PS.empty, 'data-media-list-empty': true }, filtering && !String(query || '').trim() ? tk(t, 'assetRoleEmpty') : tk(t, 'emptyList'))
                  : groups.map((key) => {
                    const list = byScene.get(key);
                    const type = key ? typeOf(key) : null;
                    return h('div', {
                      key: key || '__unbound__',
                      style: { border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 6, padding: 8, display: 'flex', flexDirection: 'column', gap: 6, background: 'var(--dsw-alias-bg-layer-1)', minWidth: 0 },
                      'data-media-asset-group': key || 'unbound',
                    },
                      h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }, 'data-media-asset-group-head': key || 'unbound' },
                        h('span', { style: { fontSize: 12, fontWeight: 600 }, 'data-media-asset-group-scene': key || 'unbound' }, key || tk(t, 'assetSceneUnbound')),
                        key
                          ? (type
                            ? h('span', { style: { ...PS.meta, border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 4, padding: '0 4px' }, 'data-media-asset-group-type': type }, type)
                            : h('span', { style: PS.meta, 'data-media-asset-group-type-missing': true }, sceneMetaError ? `${tk(t, 'assetSceneTypeMissing')}——${sceneMetaError}` : tk(t, 'assetSceneTypeMissing')))
                          : null,
                        h('span', { style: PS.meta }, `×${list.length}`)),
                      list.map((vr) => rowFor(vr)));
                  }));
              }
              const filterOptions = [...new Set(viewRows.map((r) => r.kind).filter(Boolean))];
              const tool = applyListTools(viewRows, { query, sort, filter: filterVal ? { field: 'kind', value: filterVal } : null, page });
              // 2026-12-09 UX 施工：行2＝类型/排序/搜索（分组小标签 PS.meta）。不复用 ListToolbar——
              // 它被 queue/services/models 三面板共用（那三家工具条保持原序无标签形态，不动）；
              // 资产面要分组标签＋类型→排序→搜索序。控件锚点/选项文案与 ListToolbar 逐字同款
              // （data-media-list-toolbar/-filter/-sort/-search＋filterAll/sort* 词表），行为仍走
              // setFilterVal/setSort/setQuery（纯客户端视图变换，数据缝不动）。
              return h('div', { style: PS.section },
                h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }, 'data-media-list-toolbar': true },
                  h('span', { style: PS.meta }, tk(t, 'filterTypeLabel')),
                  filterOptions.length
                    ? h('select', {
                      style: { ...PS.btn, cursor: 'pointer' }, value: filterVal || '',
                      onChange: (e) => setFilterVal(e.target.value), 'data-media-list-filter': true,
                    },
                      h('option', { value: '' }, tk(t, 'filterAll')),
                      filterOptions.map((v) => h('option', { key: v, value: v }, String(v))))
                    : null,
                  h('span', { style: PS.meta }, tk(t, 'filterSortLabel')),
                  h('select', {
                    style: { ...PS.btn, cursor: 'pointer' }, value: sort || '',
                    onChange: (e) => setSort(e.target.value), 'data-media-list-sort': true,
                  },
                    h('option', { value: '' }, tk(t, 'sortLabel')),
                    h('option', { value: 'timeDesc' }, tk(t, 'sortTimeDesc')),
                    h('option', { value: 'timeAsc' }, tk(t, 'sortTimeAsc')),
                    h('option', { value: 'name' }, tk(t, 'sortName'))),
                  h('span', { style: PS.meta }, tk(t, 'filterSearchLabel')),
                  h('input', {
                    type: 'search', style: { ...PS.btn, flex: 1, minWidth: 90, cursor: 'text', textAlign: 'left' },
                    value: query || '', placeholder: tk(t, 'searchPlaceholder'),
                    onChange: (e) => setQuery(e.target.value), 'data-media-list-search': true,
                  })),
                tool.visible.length === 0
                  ? h('div', { style: PS.empty, 'data-media-list-empty': true }, filtering && !String(query || '').trim() ? tk(t, 'assetRoleEmpty') : tk(t, 'noSearchHit'))
                  : tool.visible.map((vr) => rowFor(vr)),
                h(ListPager, { t, page: tool.page, pageCount: tool.pageCount, onPage: setPage, total: tool.total, alwaysShow: true }));
            })(),
        // W1⑦：total 随有效数据源（role 过滤激活 ⇒ 滤后 total；standard ⇒ 原契约逐字）。
        messageLine(effPayload && effPayload.total, t, (v) => tk(t, 'totalLabel').replace('{n}', String(v))));
    }

    /** truth 呈现（批次 A）：布尔走 yes/no 词表，degradation 原值，缺失走未知。 */
    function truthCell(v, t) {
      if (isMissing(v)) return unknownLabel(t);
      if (typeof v !== 'object') return present(v, t);
      return h('span', null,
        h('span', { style: PS.cell, 'data-media-record-field': 'stub' }, h('span', { style: PS.key }, `${fieldLabel('stub', t)}:`), h('span', { style: PS.val }, presentBool(v.stub, t))),
        h('span', { style: PS.cell, 'data-media-record-field': 'placeholder' }, h('span', { style: PS.key }, `${fieldLabel('placeholder', t)}:`), h('span', { style: PS.val }, presentBool(v.placeholder, t))),
        h('span', { style: PS.cell, 'data-media-record-field': 'kindStub' }, h('span', { style: PS.key }, `${fieldLabel('kindStub', t)}:`), h('span', { style: PS.val }, presentBool(v.kindStub, t))),
        h('span', { style: PS.cell, 'data-media-record-field': 'degradation' }, h('span', { style: PS.key }, `${fieldLabel('degradation', t)}:`), h('span', { style: PS.val }, present(v.degradation, t))));
    }

    function complianceCell(v, t) {
      if (isMissing(v)) return unknownLabel(t);
      if (typeof v !== 'object') return present(v, t);
      return h('span', null,
        h('span', { style: PS.cell, 'data-media-record-field': 'aiLabel' }, h('span', { style: PS.key }, `${fieldLabel('aiLabel', t)}:`), h('span', { style: PS.val }, presentBool(v.aiLabel, t))),
        h('span', { style: PS.cell, 'data-media-record-field': 'watermark' }, h('span', { style: PS.key }, `${fieldLabel('watermark', t)}:`), h('span', { style: PS.val }, presentBool(v.watermark, t))),
        h('span', { style: PS.cell, 'data-media-record-field': 'visibility' }, h('span', { style: PS.key }, `${fieldLabel('visibility', t)}:`), h('span', { style: PS.val }, present(v.visibility, t))));
    }

    // ── 面板内配置层（2026-12-11 用户裁决：查询列表与设置不割裂）────────────
    // services/models 页签从「只读查询」升级为「配置面」：增删改就地做，不再让用户
    // 跳去 DSH 全局设置找入口。数据缝不另起——panelInject 给每个页签的 loadRemote
    // 通用通道（remote 主、fetch 备）走 config 命名空间（Host kernel.configApi）。
    // 句柄缺席（旧注入/判据环境）⇒ cfgAvailable=false，配置层整块不渲染，
    // 列表面与旧版逐字一致（svcAction 缺席同款降级纪律）。
    function useConfigLayer(props) {
      const loadRemote = props && typeof props.loadRemote === 'function' ? props.loadRemote : null;
      const [cfg, setCfg] = useState(null);
      const [cfgError, setCfgError] = useState(null);
      const reload = useCallback(() => {
        if (!loadRemote) return;
        Promise.resolve(loadRemote('config', { action: 'list' }))
          .then((out) => { setCfg(out && typeof out === 'object' ? out : null); setCfgError(null); })
          .catch((e) => setCfgError(e && e.message ? String(e.message) : String(e)));
      }, [loadRemote]);
      useEffect(() => { reload(); }, [reload]);
      // 配置写缝：mutate 后重拉配置层＋列表（props.refresh＝MediaTabBody 的 doLoad）。
      // 返回值带出（saveProvider 的 modelAutoRegistered 供保存后提示）。
      const mutate = (action, args) => {
        if (!loadRemote) return Promise.reject(new Error('DEPENDENCY_MISSING: loadRemote 缝缺席'));
        return Promise.resolve(loadRemote('config', { action, ...(args || {}) })).then((out) => {
          reload();
          if (props && typeof props.refresh === 'function') props.refresh();
          return out;
        });
      };
      return { cfg, cfgError, reload, mutate, cfgAvailable: !!loadRemote };
    }

    // ── Services 页签（media_service{action:"list"}，:389-395）──────────────
    // 记录字段：id / provider / running / endpoint / lanes / observationOnly /
    // containment / mode（逐字，2026-12-08 补 mode 与 m1_ui 锚点对齐——Host 恒下发，
    // UI 渲染它才守"锚点=UI 可渲染字段"的契约）。containment 的 'unverified' 是
    // Host 下发的合法值，原样呈现；endpoint/lanes/mode 缺失走"未知"。
    // 2026-12-11 面板内配置：本页兼「服务配置面」——就地添加/编辑/删除 provider、
    // 凭据 subsection 同页（configApi 经 loadRemote）。列表行=运行态，配置态
    // （spec/opts/注册与否）来自 config.list，两源按名字对齐、各表各的。
    function ServicesPanel(props) {
      const t = props && props.t;
      const payload = props && props.data;
      const services = payload && Array.isArray(payload.services) ? payload.services : null;
      // probe 行内结果（2026-12-07）：id → {busy, text, ok}。fleet 缺席/未登记/
      // 探测失败都如实上屏，不装"已探活"。svcAction 缺席（旧注入）⇒ 按钮不渲染。
      const [probeState, setProbeState] = useState({});
      // 起停行内结果（2026-12-07）：id → {busy, text, ok}。start/stop 走确认票
      // （'起服务'），票批了才动进程；拒了/失败都如实上屏，不装已起停。
      const [lifecycleState, setLifecycleState] = useState({});
      // 批次 A（2026-12-08）：列表工具状态（搜索/筛选 provider/分页）。
      const [query, setQuery] = useState('');
      const [filterVal, setFilterVal] = useState('');
      const [page, setPage] = useState(1);
      // 2026-12-11：面板内配置层（服务 CRUD＋凭据＋类型目录都在本页）。
      const cfgLayer = useConfigLayer(props);
      const cfg = cfgLayer.cfg;
      const cfgProviders = cfg && Array.isArray(cfg.providers) ? cfg.providers : [];
      const cfgCredentials = cfg && Array.isArray(cfg.credentials) ? cfg.credentials : [];
      // 注册表实况对账：config.registeredProviders 是数组才判「未入册」（缺席不判，
      // 免得把「没上报」渲染成「全部加载失败」）。
      const hasRegInfo = !!(cfg && Array.isArray(cfg.registeredProviders));
      const registered = new Set(hasRegInfo ? cfg.registeredProviders : []);
      const [showProviderForm, setShowProviderForm] = useState(false);
      const [editingProvider, setEditingProvider] = useState(null);
      const [showCredentialForm, setShowCredentialForm] = useState(false);
      const [notice, setNotice] = useState(null);
      const svcAction = props && typeof props.svcAction === 'function' ? props.svcAction : null;
      const doProbe = (id) => {
        if (!svcAction) return;
        setProbeState((s) => ({ ...s, [id]: { busy: true } }));
        Promise.resolve(svcAction({ action: 'probe', service: id }))
          .then((r) => {
            const ok = !!(r && r.ok);
            const state = r && (r.state ?? r.verdict ?? null);
            const err = r && (r.error ?? r.reason ?? null);
            setProbeState((s) => ({ ...s, [id]: { busy: false, ok, text: ok ? `${tk(t, 'svcProbed')}: ${state ?? 'ok'}` : `${tk(t, 'svcProbeFailed')}: ${err ?? state ?? 'unknown'}` } }));
          })
          .catch((e) => setProbeState((s) => ({ ...s, [id]: { busy: false, ok: false, text: `${tk(t, 'svcProbeFailed')}: ${e && e.message ? e.message : String(e)}` } })));
      };
      const doLifecycle = (id, action) => {
        if (!svcAction) return;
        setLifecycleState((s) => ({ ...s, [id]: { busy: true } }));
        Promise.resolve(svcAction({ action, service: id }))
          .then((r) => {
            const ok = !!(r && r.ok);
            const state = r && (r.state ?? null);
            const deferred = r && (r.deferred ?? null);
            const err = r && (r.error ?? r.reason ?? null);
            const text = ok
              ? `${action === 'start' ? tk(t, 'svcStarted') : tk(t, 'svcStopped')}${state ? `: ${state}` : ''}`
              : `${tk(t, 'svcActionFailed')}: ${deferred ?? err ?? state ?? 'unknown'}`;
            setLifecycleState((s) => ({ ...s, [id]: { busy: false, ok, text } }));
          })
          .catch((e) => setLifecycleState((s) => ({ ...s, [id]: { busy: false, ok: false, text: `${tk(t, 'svcActionFailed')}: ${e && e.message ? e.message : String(e)}` } })));
      };
      // 行级配置动作（2026-12-11）：编辑＝同名重存（registerProvider 是覆盖语义，
      // registry.set 同名即替换）；删除＝removeProvider（摘注册表＋服务行＋配置条目
      // 三处同进退）。confirm 走宿主 window.confirm（缺席直接执行——设置页同款纪律）。
      const rowId = (row) => ((row && (row.id || row.provider)) || null);
      const providerEntryFor = (row) => {
        const id = rowId(row);
        return id ? (cfgProviders.find((p) => p && p.name === id) ?? null) : null;
      };
      const startEdit = (row) => {
        const e = providerEntryFor(row);
        if (!e) return;
        setEditingProvider(e); setShowProviderForm(true);
      };
      const removeRow = (row) => {
        const id = rowId(row);
        if (!id) return;
        if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(tk(t, 'removeConfirm'))) return;
        cfgLayer.mutate('removeProvider', { name: id })
          .then(() => setNotice(null))
          .catch(() => { /* 写失败不弹窗：cfgError 位与下一轮重拉如实呈现 */ });
      };
      const saveProviderFromPanel = (v) => cfgLayer.mutate('saveProvider', v).then((out) => {
        setShowProviderForm(false); setEditingProvider(null);
        const auto = out && out.modelAutoRegistered;
        setNotice(auto ? tk(t, 'cfgAutoModelDone').replace('{m}', String(auto)) : null);
      });
      const svcFilterOptions = services ? [...new Set(services.map((s) => s && s.provider).filter(Boolean))] : [];
      const svcTool = applyListTools(services, { query, filter: filterVal ? { field: 'provider', value: filterVal } : null, page });
      // 已登记但无服务行的 provider（saveProvider/boot 播种失败等边缘）：合成行如实
      // 列出（running=未知不编数），编辑/删除同排——「保存了却看不见」不许发生。
      const svcNames = new Set((services || []).map(rowId).filter(Boolean));
      const configOnly = cfgLayer.cfgAvailable ? cfgProviders.filter((p) => p && p.name && !svcNames.has(p.name)) : [];
      // 行操作按钮排（探活/起停＝运行态动作；编辑/删除＝配置动作）——两族各自
      // 句柄在场才渲染（svcAction/cfgAvailable 缺席纪律）。
      const rowActions = (svc, id) => {
        const ps = id ? probeState[id] : null;
        const ls = id ? lifecycleState[id] : null;
        const managed = !!(svc && svc.mode === 'managed');
        const entry = cfgLayer.cfgAvailable && id ? providerEntryFor(svc) : null;
        const notReg = cfgLayer.cfgAvailable && hasRegInfo && id && !registered.has(id);
        if (!svcAction && !(cfgLayer.cfgAvailable && id)) return null;
        return h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
          svcAction && id
            ? h('button', {
              type: 'button', style: { ...PS.btn, opacity: ps && ps.busy ? 0.6 : 1 },
              disabled: !!(ps && ps.busy),
              onClick: () => doProbe(id), 'data-media-svc-probe': id,
            }, ps && ps.busy ? tk(t, 'svcProbing') : tk(t, 'svcProbe'))
            : null,
          svcAction && id && managed
            ? h('button', {
              type: 'button', style: { ...PS.btn, opacity: ls && ls.busy ? 0.6 : 1 },
              disabled: !!(ls && ls.busy),
              onClick: () => doLifecycle(id, 'start'), 'data-media-svc-start': id,
            }, ls && ls.busy ? tk(t, 'svcStarting') : tk(t, 'svcStart'))
            : null,
          svcAction && id && managed
            ? h('button', {
              type: 'button', style: { ...PS.btn, opacity: ls && ls.busy ? 0.6 : 1 },
              disabled: !!(ls && ls.busy),
              onClick: () => doLifecycle(id, 'stop'), 'data-media-svc-stop': id,
            }, ls && ls.busy ? tk(t, 'svcStarting') : tk(t, 'svcStop'))
            : null,
          cfgLayer.cfgAvailable && id && entry
            ? cfgActionBtn(t, tk(t, 'cfgEdit'), () => startEdit(svc), { busy: false })
            : null,
          cfgLayer.cfgAvailable && id
            ? cfgActionBtn(t, tk(t, 'cfgRemove'), () => removeRow(svc), { danger: true })
            : null,
          notReg
            ? h('span', { style: { fontSize: 11, color: 'var(--dsw-alias-status-error, #e55)' }, 'data-media-svc-not-registered': id }, tk(t, 'cfgNotRegistered'))
            : null,
          ps && !ps.busy && ps.text
            ? h('span', { style: { fontSize: 11, color: ps.ok ? 'var(--dsw-alias-label-secondary)' : 'var(--dsw-alias-status-error, #e55)' }, 'data-media-svc-probe-result': id }, ps.text)
            : null,
          ls && !ls.busy && ls.text
            ? h('span', { style: { fontSize: 11, color: ls.ok ? 'var(--dsw-alias-label-secondary)' : 'var(--dsw-alias-status-error, #e55)' }, 'data-media-svc-lifecycle-result': id }, ls.text)
            : null);
      };
      // 2026-12-09 UX 施工（lead 裁决②：资产面板同款嵌套跟进）：内层自渲「服务」标题＋刷新删除——
      // 外层（页签 chip/分区头）已渲 servicesTitle；head 内无独特控件（纯标题＋刷新），整块删。
      return h('div', { style: PS.root, 'data-media-panel': 'services' },
        // 配置工具条（2026-12-11）：添加服务入口在本页——列表与设置同一面。
        cfgLayer.cfgAvailable
          ? h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', marginBottom: 6 }, 'data-media-svc-toolbar': true },
            cfgActionBtn(t, tk(t, 'cfgAddService'), () => { setEditingProvider(null); setShowProviderForm((v) => !v); }))
          : null,
        showProviderForm
          ? h(ProviderForm, {
            t, editing: editingProvider, catalog: cfg, onSubmit: saveProviderFromPanel,
            onCancel: () => { setShowProviderForm(false); setEditingProvider(null); },
          })
          : null,
        notice ? h('div', { style: { fontSize: 11, opacity: 0.85, marginTop: 4 }, 'data-media-svc-notice': true }, notice) : null,
        cfgLayer.cfgError ? h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-status-error, #e55)' }, 'data-media-svc-cfg-error': true }, `${tk(t, 'loadFailedLabel')}: ${cfgLayer.cfgError}`) : null,
        services === null
          ? h('div', { style: PS.empty }, tk(t, 'noData'))
          : services.length === 0 && configOnly.length === 0
            ? h('div', { style: PS.empty }, tk(t, 'cfgNoSvcHint'))
            : h('div', { style: PS.section },
              services.length > 0
                ? h(ListToolbar, {
                  t, query, onQuery: setQuery,
                  filter: filterVal ? { field: 'provider', value: filterVal } : null,
                  onFilter: setFilterVal, filterOptions: svcFilterOptions, page, onPage: setPage,
                })
                : null,
              services.length > 0 && svcTool.visible.length === 0
                ? h('div', { style: PS.empty, 'data-media-list-empty': true }, tk(t, 'noSearchHit'))
                : (services || []).map((svc, i) => {
                  const id = rowId(svc);
                  return h('div', { key: id || i, style: { display: 'flex', flexDirection: 'column', gap: 4 } },
                    recordRow(['id', 'provider', 'running', 'endpoint', 'lanes', 'observationOnly', 'containment', 'mode'], svc, t, (f, v) => {
                      if (f === 'running' || f === 'observationOnly') return presentBool(v, t);
                      return present(v, t);
                    }),
                    rowActions(svc, id));
                }),
              configOnly.map((p) => {
                const synth = { id: p.name, provider: p.name, running: null, endpoint: (p.opts && p.opts.baseUrl) || null, lanes: null, observationOnly: false, containment: 'unverified' };
                return h('div', { key: `cfg-only:${p.name}`, style: { display: 'flex', flexDirection: 'column', gap: 4 }, 'data-media-svc-config-only': p.name },
                  recordRow(['id', 'provider', 'running', 'endpoint', 'lanes', 'observationOnly', 'containment'], synth, t, (f, v) => {
                    if (f === 'running' || f === 'observationOnly') return presentBool(v, t);
                    return present(v, t);
                  }),
                  rowActions(synth, p.name));
              }),
              h(ListPager, { t, page: svcTool.page, pageCount: svcTool.pageCount, onPage: setPage })),
        // 凭据 subsection（2026-12-11）：键与服务同页——设置不再割去 DSH 全局设置。
        // 密钥只进宿主凭据库，域里只记键名（CredentialRow 同款纪律，永不回显）。
        cfgLayer.cfgAvailable
          ? h('div', { style: PS.section, 'data-media-svc-credentials': true },
            h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', justifyContent: 'space-between' } },
              h('div', { style: PS.sectionTitle }, tk(t, 'cfgCredentials')),
              cfgActionBtn(t, tk(t, 'cfgAddCredential'), () => setShowCredentialForm((v) => !v))),
            showCredentialForm
              ? h(CredentialForm, { t, onSubmit: (v) => cfgLayer.mutate('setCredential', v).then(() => setShowCredentialForm(false)), onCancel: () => setShowCredentialForm(false) })
              : null,
            cfgCredentials.length === 0
              ? h('div', { style: PS.empty }, tk(t, 'cfgSecretNote'))
              : cfgCredentials.map((cred) => h(CredentialRow, {
                t, cred,
                onSet: (ref, value) => cfgLayer.mutate('setCredential', { ref, value }),
                onUnset: (ref) => cfgLayer.mutate('unsetCredential', { ref }),
                refresh: cfgLayer.reload,
              })))
          : null);
    }

    // ── Models 页签（media_service{action:"models"}，:404-408）──────────────
    // 记录字段：model / sha256 / present / bytes / lastSeenAt（逐字）。
    // 消息位：cached（Host 恒 false，有值才渲染）、note（空表说明，有值才渲染）。
    function ModelsPanel(props) {
      const t = props && props.t;
      const payload = props && props.data;
      const models = payload && Array.isArray(payload.models) ? payload.models : null;
      // 批次 A（2026-12-08）：列表工具状态（搜索/按名称排序/分页）。
      const [query, setQuery] = useState('');
      const [sort, setSort] = useState('');
      const [page, setPage] = useState(1);
      // 2026-12-11：面板内配置层——登记模型的入口就在本页（查询列表与设置同一面）。
      const cfgLayer = useConfigLayer(props);
      const cfg = cfgLayer.cfg;
      const registeredModels = cfg && Array.isArray(cfg.models) ? cfg.models : [];
      const [showModelForm, setShowModelForm] = useState(false);
      const removeModelRow = (m) => {
        if (!m) return;
        if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(tk(t, 'removeConfirm'))) return;
        cfgLayer.mutate('removeModel', { model: m.model, sha256: m.sha256 })
          .catch(() => { /* 写失败不弹窗：cfgError 位与下一轮重拉如实呈现 */ });
      };
      const modelTool = applyListTools(models, { query, sort, page });
      // 2026-12-09 UX 施工（lead 裁决②：资产面板同款嵌套跟进）：内层自渲「模型」标题＋刷新删除——
      // 外层（页签 chip/分区头）已渲 modelsTitle；head 内无独特控件（纯标题＋刷新），整块删。
      // 2026-12-11 双源同页：上方＝服务侧观测（service{models}，在库/最近可见），下方＝
      // 部署侧登记（config.models，persist 闸门对账真值）——两源各表各的，不互相冒充。
      return h('div', { style: PS.root, 'data-media-panel': 'models' },
        cfgLayer.cfgAvailable
          ? h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', marginBottom: 6 }, 'data-media-models-toolbar': true },
            cfgActionBtn(t, tk(t, 'cfgAddModel'), () => setShowModelForm((v) => !v)))
          : null,
        showModelForm
          ? h(ModelForm, {
            t, catalog: cfg,
            onSubmit: (v) => cfgLayer.mutate('saveModel', v).then(() => setShowModelForm(false)),
            onCancel: () => setShowModelForm(false),
          })
          : null,
        cfgLayer.cfgError ? h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-status-error, #e55)' }, 'data-media-models-cfg-error': true }, `${tk(t, 'loadFailedLabel')}: ${cfgLayer.cfgError}`) : null,
        models === null
          ? h('div', { style: PS.empty }, tk(t, 'noData'))
          : models.length === 0
            ? h('div', { style: PS.empty }, tk(t, 'cfgNoObservedHint'))
            : h('div', { style: PS.section },
              h(ListToolbar, { t, query, onQuery: setQuery, sort, onSort: setSort, page, onPage: setPage }),
              modelTool.visible.length === 0
                ? h('div', { style: PS.empty, 'data-media-list-empty': true }, tk(t, 'noSearchHit'))
                : modelTool.visible.map((m, i) => h('div', { key: (m && m.model) || i, style: { display: 'flex', flexDirection: 'column', gap: 4 } },
                  recordRow(['model', 'sha256', 'present', 'bytes', 'lastSeenAt'], m, t, (f, v) => {
                    if (f === 'present') return presentBool(v, t);
                    return fmtField(f, v, t);
                  }))),
              h(ListPager, { t, page: modelTool.page, pageCount: modelTool.pageCount, onPage: setPage })),
        // 已登记模型（部署侧）：登记是 persist 闸门的对账真值（media_models 表），
        // 与服务侧观测（present/lastSeenAt）是两本账。删除走 removeModel（登记摘除）。
        cfgLayer.cfgAvailable
          ? h('div', { style: PS.section, 'data-media-models-registered': true },
            h('div', { style: PS.sectionTitle }, tk(t, 'cfgRegisteredSection')),
            h('div', { style: { fontSize: 11, opacity: 0.75, marginBottom: 4 } }, tk(t, 'cfgRegisteredNote')),
            registeredModels.length === 0
              ? h('div', { style: PS.empty }, tk(t, 'cfgNoModelHint'))
              : registeredModels.map((m, i) => {
                const key = (m && (m.sha256 || m.model)) || i;
                return h('div', { key, style: { display: 'flex', flexDirection: 'column', gap: 4 }, 'data-media-model-registered': (m && m.model) || '' },
                  recordRow(['model', 'sha256', 'bytes', 'licenseUsage'], m, t, (f, v) => fmtField(f, v, t)),
                  h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
                    cfgActionBtn(t, tk(t, 'cfgRemove'), () => removeModelRow(m), { danger: true })));
              }))
          : null,
        messageLine(payload && payload.cached, t, (v) => tk(t, 'cachedLabel').replace('{v}', String(v))),
        messageLine(payload && payload.note, t));
    }

    // ── 创作页签（P0，2026-12-06）：面板内一键生成 ─────────────────────────
    // 表单 → 构建 media_generate 指令文本 → conversation.send() 喂给当前会话
    // agent → agent 调 media_generate → 确认票（出网/费用）→ 生成。
    // 确认票机制原样保留（合规底线，不绕过）。
    // 字段与 src/tools/definitions.mjs SPEC_SCHEMA 对齐。
    // 类型清单不再写死（2026-12-07）：kind/provider 下拉从注册表能力实况派生
    // （config capabilities 动作 → kernel.providerCapabilities()）。CREATE_KINDS
    // 只在能力查询句柄缺席/失败时作兜底候选（MediaKind 契约词表），且面板会
    // 如实标注"能力未接通"——注册表可达时它是唯一真值源，GUI 保存 provider 即时生效。
    const CREATE_KINDS_FALLBACK = ['image', 'music', 'video', 'voice', 'train', 'svg'];
    // 批次 C（2026-12-08）：CREATE_QUALITIES/CREATE_ASPECTS 已删——quality/aspect
    // 是无消费方的死控件（无任何 provider 读 render.quality / composition.aspect；
    // 判据实证 2026-12-08），诚实移除优于留着装样子。shots 同理（compileShots
    // 在 video-gen 存在但从未被调用）。真正接线（provider 消费 aspect/shots/quality）
    // 是触及并行会话文件的更大工程，另立专项批次（台账已记）。
    // 批次 B（2026-12-08）：ComfyUI 分辨率档位镜像（recipe.mjs 的 presets 键；
    // 客户端零依赖不能 import 宿主 ESM，持一份并注释钉死同源——配方改这里必须跟改。
    // 配方没有的档位会被 provider 响亮拒 BAD_SPEC"配方没有档位"，不静默）。
    const CREATE_COMFY_PRESETS = ['512-fast', '1024-quality'];
    // 分辨率参数键：这些键从通用 providerParams 网格**摘出**，进专用分辨率区块
    // （用户点名的"最基础选择"不再埋没在通用网格里）。provider 未声明 ⇒ 不渲染。
    const CREATE_RES_KEYS = new Set(['width', 'height', 'preset']);
    // 批次 D（2026-12-08）：提交前预估的 kind 缺省节拍（镜像 tools/index.mjs
    // estimateOf 的 kindDefault——同源注释钉死；cap.vramProfile.wallMs 在场优先）。
    const ESTIMATE_KIND_DEFAULT_MS = { music: 60_000, video: 120_000, train: 600_000 };
    const ESTIMATE_DEFAULT_WALL_MS = 15_000;
    // providerParams 数值白名单：declaredParams 只下发键名（无类型），UI 无法凭空知道
    // 某键是数值还是字符串。只对**确定是整数**的键渲染 number 输入并转 int（错配会被
    // normalizeSpec 的 num() 响亮拒，不静默）；其余键一律按字符串下发。'model' 不走这里
    // （已有专用模型下拉，避免重复入口）。
    // 批次 F（2026-12-08）：fps/length 是确定整数键（video-gen provider.mjs 帧数换算
    // numParam(pp.fps, 24)；length 直接进帧网格 n%17==5 / step 8）——补进 int 白名单。
    const CREATE_NUMERIC_PARAMS = new Set(['steps', 'seed', 'batch', 'batch_size', 'inference_steps', 'width', 'height', 'duration_s', 'audioFrames', 'fps', 'length', 'maxTokens']);
    // 批次 F：浮点参数表（**实锤 bug 修复**——原 parseInt 把 cfg 1.5 截成 1，或以
    // 字符串下发被 provider finite() 判否静默回落默认）。这些键服务端按浮点消费：
    // comfyui cfg/denoise（provider.mjs:327-344 pyfloat）、music guidance_scale/key_scale
    // （music/provider.mjs:259/262）、video videoCfg/audioCfg/frameRate/audioFrameRate/
    // loraStrength（video-gen recipe.mjs:162-163 浮点回填）、voice speed（>0 才进）。
    // 走 Number() 保小数；非有限数不下发（不猜纪律不变）。与 int 表无交集（判据钉死）。
    const CREATE_FLOAT_PARAMS = new Set(['cfg', 'denoise', 'guidance_scale', 'key_scale', 'videoCfg', 'audioCfg', 'frameRate', 'audioFrameRate', 'loraStrength', 'speed', 'temperature']);
    // 批次 F1：providerParams 网格标签人性化（原标签＝裸英文键名，用户看不懂）。
    // 覆盖全部 provider declaredParams 并集（判据 import 真服务端模块交叉核对 ⊇）；
    // 查不到回落原键名（诚实，不装懂）。
    const PPARAM_LABEL_KEYS = {
      steps: 'ppSteps', cfg: 'ppCfg', sampler: 'ppSampler', scheduler: 'ppScheduler',
      denoise: 'ppDenoise', seed: 'ppSeed', batch: 'ppBatch', filenamePrefix: 'ppFilenamePrefix',
      recipeId: 'ppRecipeId', preset: 'ppPreset', engine: 'ppEngine',
      length: 'ppLength', fps: 'ppFps', frameRate: 'ppFrameRate', negative: 'ppNegative',
      audioFrames: 'ppAudioFrames', audioFrameRate: 'ppAudioFrameRate', loraStrength: 'ppLoraStrength',
      vaeVideo: 'ppVaeVideo', videoCfg: 'ppVideoCfg', audioCfg: 'ppAudioCfg', sigmas: 'ppSigmas',
      // 2026-12-09 r2v：参考图尺寸档（match|max，providerParams 逃生舱；r2v 配方专用键，
      // t2v/i2v 给了会被 provider 响亮拒——网格是 declaredParams 全并集，标签在册保机判完整）。
      refImageSize: 'ppRefImageSize',
      lyrics: 'ppLyrics', duration_s: 'ppDurationS', bpm: 'ppBpm',
      inference_steps: 'ppInferenceSteps', thinking: 'ppThinking', guidance_scale: 'ppGuidanceScale',
      key_scale: 'ppKeyScale', time_signature: 'ppTimeSignature', vocal_language: 'ppVocalLanguage',
      batch_size: 'ppBatchSize', audio_format: 'ppAudioFormat',
      reference_audio_path: 'ppReferenceAudioPath', src_audio_path: 'ppSrcAudioPath',
      quality: 'ppQuality', size: 'ppSize', style: 'ppStyle',
      voice: 'ppVoice', speed: 'ppSpeed', rawPrompt: 'ppRawPrompt', prompt: 'ppPrompt',
      // 2026-12-11 SVG：temperature（浮点）/ maxTokens（整数）——svg-gen declaredParams。
      temperature: 'ppTemperature', maxTokens: 'ppMaxTokens',
      // 'model' 不进网格（已有专用模型下拉），但在册保标签表 ⊇ declaredParams 并集的机判完整。
      model: 'fldModel',
    };
    /** 参数标签呈现：在册走 DICT，未在册回落原键名（同 fieldLabel 纪律）。 */
    function ppLabel(k, t) {
      const key = PPARAM_LABEL_KEYS[k];
      if (!key) return String(k);
      return typeof t === 'function' ? String(t(key)) : DICT.zh[key];
    }
    // 批次 F2：默认值表——**同源钉死**（镜像服务端真值，配方/默认改这里必须跟改；
    // 判据 import 真 recipe 交叉核对 presets 键与默认分辨率）：
    // · comfyui：recipe.mjs:543-546 presets + provider.mjs:321-323 缺省（512×512/steps 8/cfg 1.0）；
    // · video：recipe.mjs:155/261/370 DEFAULT_RESOLUTION（h3 832×480 / ltx 512×512）、
    //   recipe.mjs:274/340 采样缺省（h3 steps 4 / ltx steps 9）、fps 缺省 24（provider.mjs:284-285）；
    // · music：music/provider.mjs:258-265 缺省（inference_steps 8 / guidance_scale 7.0 /
    //   vocal_language 'en' / batch_size 1）；
    // · cloud：cloud-provider.mjs:169-170 缺省（size '1024x576' / quality 'high'）。
    // 预填值＝服务端默认值（显式化，不改变实际生效结果）；空着＝后端缺省语义不变。
    // 批次 F 修订：键＝**模块家族名**非注册名——注册名用户可改（index.mjs:1034
    // entry.name），改名后精确匹配失效 ⇒ 默认值/档位全部消失（用户截图实证）。
    const CREATE_DEFAULTS = {
      comfyui: { width: '512', height: '512', steps: '8', cfg: '1.0' },
      video: { fps: '24' }, // 分辨率/步数随引擎（见 CREATE_VIDEO_ENGINE_DEFAULTS）
      music: { inference_steps: '8', guidance_scale: '7.0', vocal_language: 'en', batch_size: '1' },
      cloud: { size: '1024x576', quality: 'high' },
      // 2026-12-11 SVG：镜像服务端缺省（svg-gen/provider.mjs:137-138 temperature 0.0 / maxTokens 30000）——同源钉死。
      svg: { temperature: '0.0', maxTokens: '30000' },
    };
    /** 注册名 → 模块家族（comfyui/video/music/cloud；认不出 ⇒ ''，诚实回落不装懂）。
     *  家族匹配口径：comfyui/video 前缀（PROVIDER_NAME 即 'comfyui'/'video'，改名常带
     *  后缀如 'comfyui-dgx'）；music/cloud 含子串（注册名 'dsh-media-provider-*'）。 */
    function createProviderFamily(prov) {
      if (!prov) return '';
      const p = String(prov).toLowerCase();
      if (p.startsWith('comfyui')) return 'comfyui';
      if (p.startsWith('video')) return 'video';
      if (p.includes('music')) return 'music';
      if (p.includes('cloud')) return 'cloud';
      if (p.includes('svg')) return 'svg'; // 2026-12-11 SVG：'dsh-media-provider-svg' ⇒ svg 家族（CREATE_DEFAULTS temperature/maxTokens）
      return '';
    }
    // video 引擎默认（model 前缀映射；provider.mjs:44-45 模型名）。引擎不明（auto 多
    // 候选）⇒ 不预填，占位符如实写两引擎缺省（videoResAutoHint）。
    const CREATE_VIDEO_ENGINE_DEFAULTS = [
      { prefix: 'minimax-h3', engine: 'h3', width: '832', height: '480', steps: '4', length: '39' },   // recipe.mjs:155/274 + defaultLength（2026-12-08 裁决修订）
      { prefix: 'ltx', engine: 'ltx', width: '512', height: '512', steps: '9', length: '49' },          // recipe.mjs:261/340 + defaultLength（t2v 档）
    ];
    // 配方级时长默认（同源镜像 recipe.mjs defaultLength，2026-12-08 修订决策②）：
    // i2v 档 121 ≠ 引擎档 49 ⇒ 配方优先于引擎前缀。配方 id 改这里必须跟改。
    const CREATE_VIDEO_RECIPE_LENGTH = {
      'minimax.h3.fl2va.t2v': '39',
      'ltx25.distilled.nvfp4.t2v': '49',
      'ltx25.distilled.nvfp4.i2v': '121',
    };
    // 批次 F3：快捷档位词表——**只写 provider 真消费键**（未声明键 BAD_SPEC 硬拒，
    // schema.mjs:173-183；死路径纪律：video preset 服务端形状错配 ⇒ 不提供档位）。
    // 批次 F 修订（2026-12-08 用户批评"分辨率样本没经过大脑"）：旧词表是模型网格
    // 产物（VRAM 校准尺寸），不对应任何用户意图。改为**比例语义档**——用户想的是
    // "方图/横图/竖图/宽幅/竖屏"，不是像素猜谜。像素值＝1024 长边按比例缩放
    // （t2i 常用比例带；全为 32 的倍数 ⇒ video 网格 grid.mjs:28 也合法）；
    // comfyui 无分辨率网格约束，VRAM 峰值参考 recipe.mjs VRAM_CALIBER（1024² ≈7.9GiB
    // shared 口径），更小档位只会更省。preset 档（512-fast/1024-quality）仍由下拉承载。
    const CREATE_RES_CHIPS = [
      { dict: 'chip1to1', width: '1024', height: '1024' },
      { dict: 'chip4to3', width: '1024', height: '768' },
      { dict: 'chip3to4', width: '768', height: '1024' },
      { dict: 'chip16to9', width: '1024', height: '576' },
      { dict: 'chip9to16', width: '576', height: '1024' },
    ];
    const CREATE_DUR_CHIPS_VIDEO = ['2', '4', '6', '8']; // 秒 → composition.durationS（契约 2026-12-08 改秒，直写不换算）
    // 2026-12-08 用户要求：标清/高清档选择（分辨率设置值右侧），默认标清。档表全取同源真数据：
    // · comfyui：presets 512-fast / 1024-quality（recipe.mjs:543-546；VRAM 峰值两档实测）；
    // · h3：标清=配方 defaultResolution 832×480；高清=H3_ADAPT_CANVAS 上限 1344×768（grid.mjs:31，round-32）；
    // · ltx：标清=512×512；高清=1024×1024（step-32 网格合法；1024² wallMs 未观测 ⇒ 票面仍 512² 实测锚，诚实）。
    const RES_TIER_TABLE = {
      comfyui: { sd: [512, 512], hd: [1024, 1024] },
      video: { h3: { sd: [832, 480], hd: [1344, 768] }, ltx: { sd: [512, 512], hd: [1024, 1024] } },
    };
    const CREATE_FPS_CHIPS = ['16', '24', '30'];
    const CREATE_MUSIC_DUR_CHIPS = ['30', '60', '120']; // 秒 → pp.duration_s
    const CREATE_VOCAL_CHIPS = ['zh', 'en'];
    const CHIP_STYLE = { border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 12, background: 'var(--dsw-alias-bg-layer-1)', color: 'var(--dsw-alias-label-secondary)', padding: '2px 10px', fontSize: 11, cursor: 'pointer' };
    const CHIP_STYLE_ON = { ...CHIP_STYLE, color: 'var(--dsw-alias-state-business-primary)', borderColor: 'var(--dsw-alias-state-business-primary)' }; // 宿主 theme 无 accent token；business-primary＝brand 蓝（token 纪律：不留字面 hex 兜底）
    /** 默认值表查找：注册名 → 家族（改名/':direct'/':queue' 后缀都认）。 */
    function createDefaultsFor(prov) {
      const fam = createProviderFamily(prov);
      return fam ? CREATE_DEFAULTS[fam] : null;
    }

    // ══ W5/W6/W7/W8（2026-12-09）：场景创作 SceneStudio ═════════════════════
    // 数据缝：remote.media.scene（Host 真相＝src/core/scene-engine.mjs ＋
    // src/tools/scene-surface.mjs）：registry/list/get/create/advance/charge/
    // add-asset/set-data/stall-check。spec：docs/spec-scene-ui.md §3。
    // 纪律：
    //   · 缝缺席 ⇒ 空态明说原因（sceneSeamAbsent＋reason），不编数据不白屏；
    //   · steps 空/planned 的注册项＝P2 徽章＋禁用按钮＋note（不假实现；theater 已于
    //     2026-12-09 Q7 拍板转 live 五步链，不再命中此分支——分支保留给未来 planned 类型）；
    //   · 场景面不出网：生成步＝构建 media_generate 指令文本经 props.send 喂会话，
    //     文本格式与标准创作 buildInstruction 逐字同（回归锚点）；
    //   · 拍板权在人：user gate 推进唯一入口＝拍板通过（decision=approved）；
    //   · 步骤/闸门语义以 registry 数据为准（scene-engine.mjs 是真相），UI 不镜像词表。
    const SCENE_PHONE_MAX_WIDTH = 720;   // W8：容器宽 < 720px ⇒ 手机规则

    /** W8 形态判定（纯函数，判据直测）：宽<720 或 pointer:coarse ⇒ phone；否则 pc。 */
    function sceneFormFactor(width, coarse) {
      if (Number.isFinite(width) && width > 0 && width < SCENE_PHONE_MAX_WIDTH) return 'phone';
      if (coarse === true) return 'phone';
      return 'pc';
    }

    /** 注册表归一为数组形：Host 真相是数组（scene-engine.mjs registry()）；
     *  spec §1 描述 keyed object——两形都收，不猜（认不出 ⇒ null，上屏原因）。 */
    function normalizeSceneRegistry(raw) {
      if (Array.isArray(raw)) return raw.filter((r) => r && typeof r === 'object');
      if (raw && typeof raw === 'object') {
        return Object.entries(raw).map(([type, r]) => ({ ...(r && typeof r === 'object' ? r : {}), type: (r && r.type) || type }));
      }
      return null;
    }

    /** 分镜行派生模式（与既有 recipeModes 同口径，不让用户手选错）：
     *  无锚⇒t2v；≥1 锚⇒r2v（**Q5 拍板 2026-12-09T21:4x：cast_method 默认分支＝r2v
     *  主体参考/保脸**，w18 分数表均值 0.48≥SP6 中位 0.39 支持）；i2v 首帧条件化＝
     *  显式选项（融合控件手选），不再自动派生。旧映射 1 锚⇒i2v 被推翻。 */
    function deriveShotMode(anchorCount) {
      const n = Math.max(0, Number(anchorCount) || 0);
      return n === 0 ? 't2v' : 'r2v';
    }

    /** 场景生成指令：与标准创作 buildInstruction 同一文本格式（回归锚点，逐字同）。 */
    function buildSceneInstruction(payload) {
      return `请调用 media_generate 工具，参数：${JSON.stringify(payload, null, 0)}`;
    }

    /** 错误文本提取（Error.message 优先；其余 String，不吞）。 */
    const sceneErrText = (e) => (e && e.message ? String(e.message) : String(e));

    /** 分镜行归一（set-data 往返的本地编辑态形状）：content/durationS/anchors[]。 */
    function sceneNormRow(r) {
      return {
        content: String((r && r.content) ?? ''),
        durationS: String((r && r.durationS) ?? ''),
        anchors: Array.isArray(r && r.anchors) ? r.anchors.slice() : [],
      };
    }

    /**
     * 场景创作三视图（home/list/wizard）。props 消费：t/send/loadRemote/loadRefs/back；
     * 测试缝：formFactorOverride（'pc'|'phone' 直接指定形态，Node 判据无 DOM 可测）。
     * 状态机语义全部来自 Host（scene-engine.mjs）；本组件只做呈现与拍板/挂账转发。
     */
    function SceneStudio(props) {
      const t = props && props.t;
      const send = props && typeof props.send === 'function' ? props.send : null;
      const loadRemote = props && typeof props.loadRemote === 'function' ? props.loadRemote : null;
      const loadRefs = props && typeof props.loadRefs === 'function' ? props.loadRefs : null;
      const back = props && typeof props.back === 'function' ? props.back : null;

      const [view, setView] = useState('home');        // home | list | wizard
      const [registry, setRegistry] = useState(null);  // 归一数组；null=未取到
      const [scenes, setScenes] = useState(null);      // 场景列表；null=未取到
      const [current, setCurrent] = useState(null);    // 续做场景全记录（get 返回）
      const [images, setImages] = useState(null);      // 图像资产（锚点/首帧选）；null=未取
      const [assets, setAssets] = useState(null);      // 全量资产（take 挂账/frame 宫格）；null=未取
      const [songLib, setSongLib] = useState(null);    // 曲库（mv song 步懒取）；null=未取
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState(null);        // 缝失败原因（明说，不白屏）
      const [seamAbsent, setSeamAbsent] = useState(false); // registry+list 双败 ⇒ 缝缺席口径
      const [rows, setRows] = useState(null);          // 分镜表本地编辑态
      const [formData, setFormData] = useState(null);  // 文本类字段本地编辑态（剧本/定妆/意图/风格/歌词）
      // w17-theater（2026-12-09）：多集链本地编辑态——集迭代不新增引擎原语，
      // data.episodes 顶层键（setData 一层合并）＋episodeBoards 按集键 rows＋集光标。
      // no 位置定（=i+1，非用户填）：episodeBoards 键与 shotLabel E{no} 前缀不漂移。
      const [theaterEps, setTheaterEps] = useState(null);        // [{logline}]；null=未加载
      const [theaterBoards, setTheaterBoards] = useState(null);  // { "<no>": rows[] }
      const [theaterEpIdx, setTheaterEpIdx] = useState(0);       // 当前步的集光标（外层迭代器位置）
      const [note, setNote] = useState(null);          // 动作结果上屏 {ok, text}
      const [consent, setConsent] = useState(false);   // MV 选角真人授权勾选
      const [selFrame, setSelFrame] = useState('');    // 定妆抽帧宫格选定
      const [costMs, setCostMs] = useState('');        // 扣账输入
      const [formFactor, setFormFactor] = useState('pc');
      const rootRef = useRef(null);
      const loadedRef = useRef(false);
      const songRef = useRef(false);

      // W8 形态判定：容器宽测量＋pointer:coarse（matchMedia 缺席 ⇒ 只按宽度，诚实降级）。
      // 测试缝 formFactorOverride 直接指定（Node 判据环境无 DOM）。
      useEffect(() => {
        const override = props && props.formFactorOverride;
        if (override === 'pc' || override === 'phone') { setFormFactor(override); return; }
        try {
          const el = rootRef.current;
          const w = el && typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect().width : 0;
          const coarse = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
            ? window.matchMedia('(pointer:coarse)').matches === true : false;
          setFormFactor(sceneFormFactor(w, coarse));
        } catch { setFormFactor('pc'); }
      }, [props && props.formFactorOverride]);

      // 挂载并发取数：registry＋场景列表＋全量资产（take 挂账/frame 宫格）＋图像（loadRefs）。
      // 任一失败 ⇒ error 明说哪条缝断了；成功部分照常渲染（不白屏、不编数据）。
      // registry+list 双败 ⇒ seamAbsent（"场景数据缝未接通"口径，spec §0.3）。
      useEffect(() => {
        if (!loadRemote || loadedRef.current) return;
        loadedRef.current = true;
        (async () => {
          const errs = [];
          const [regRes, listRes, assetRes] = await Promise.allSettled([
            loadRemote('scene', { action: 'registry' }),
            loadRemote('scene', { action: 'list' }),
            loadRemote('asset', { action: 'list' }),
          ]);
          if (regRes.status === 'fulfilled') {
            const reg = normalizeSceneRegistry(regRes.value && regRes.value.registry);
            setRegistry(reg || []);
            if (!reg) errs.push('registry：返回形状不认识');
          } else errs.push(`registry：${sceneErrText(regRes.reason)}`);
          if (listRes.status === 'fulfilled') {
            setScenes(listRes.value && Array.isArray(listRes.value.scenes) ? listRes.value.scenes : []);
          } else errs.push(`list：${sceneErrText(listRes.reason)}`);
          if (assetRes.status === 'fulfilled') {
            setAssets(assetRes.value && Array.isArray(assetRes.value.items) ? assetRes.value.items : []);
          } else errs.push(`asset list：${sceneErrText(assetRes.reason)}`);
          if (regRes.status === 'rejected' && listRes.status === 'rejected') setSeamAbsent(true);
          if (errs.length) setError(errs.join('；'));
        })();
        if (loadRefs) {
          // 图像缝（与标准创作同一 loadRefs 缝）：缺席/失败 ⇒ 空清单（选择器空态，不挡向导）。
          Promise.resolve(loadRefs())
            .then((out) => {
              const items = out && Array.isArray(out.items) ? out.items.filter((it) => it && /^image\//.test(String(it.mime || ''))) : [];
              setImages(items);
            })
            .catch(() => setImages([]));
        }
      }, [loadRemote, loadRefs]);

      // mv song 步：曲库懒取 loadRemote('asset',{kind:'audio'})（spec §3.4）；
      // 缝缺席/空 ⇒ 诚实空态明说，不编数据。
      useEffect(() => {
        if (!current || current.type !== 'mv' || songRef.current || !loadRemote) return;
        const steps = (registry || []);
        const reg = steps.find((r) => r && r.type === 'mv');
        const stepId = reg && Array.isArray(reg.steps) && reg.steps[Number(current.stepIndex) || 0] ? reg.steps[Number(current.stepIndex) || 0].id : null;
        if (stepId !== 'song') return;
        songRef.current = true;
        Promise.resolve(loadRemote('asset', { action: 'list', kind: 'audio' }))
          .then((out) => {
            const items = out && Array.isArray(out.items) ? out.items
              : (out && Array.isArray(out.assetIds) ? out.assetIds.map((id) => ({ assetId: id })) : []);
            setSongLib(items);
          })
          .catch(() => setSongLib([]));
      }, [current && current.sceneId, current && current.stepIndex, registry, loadRemote]);

      const ff = formFactor;
      const phone = ff === 'phone';
      // W8 手机规则：主按钮全宽、触控目标 ≥34px；步骤条纵排、宫格 2 列在各 body 内落实。
      const btnStyle = (primary) => ({
        ...PS.btn,
        minHeight: phone ? 34 : undefined,
        width: phone && primary ? '100%' : undefined,
        background: primary ? 'var(--dsw-alias-state-business-primary)' : undefined,
        color: primary ? 'var(--dsw-alias-bg-layer-0)' : undefined,
        fontWeight: primary ? 600 : 400,
        opacity: busy ? 0.6 : 1,
        cursor: busy ? 'not-allowed' : 'pointer',
      });
      const selectStyle = { ...FORM_INPUT_STYLE, cursor: 'pointer' };
      const textareaStyle = { ...FORM_INPUT_STYLE, minHeight: 80, resize: 'vertical', fontFamily: 'inherit' };
      const labelStyle = { fontSize: 11, color: 'var(--dsw-alias-label-secondary)' };

      const regOf = (type) => (registry || []).find((r) => r && r.type === type) || null;
      const curReg = current ? regOf(current.type) : null;
      const curSteps = curReg && Array.isArray(curReg.steps) ? curReg.steps : [];
      const stepIndex = current ? (Number(current.stepIndex) || 0) : 0;
      const curStep = curSteps[stepIndex] || null;
      const rowsList = Array.isArray(rows) ? rows : [];
      const completed = !!(current && current.status === 'completed');

      // ── 动作转发（全部走同一条 loadRemote 缝；结果如实上屏，不装成功）──────
      const runAction = async (fn, okText) => {
        if (!loadRemote) return null;
        setBusy(true); setNote(null);
        try {
          const out = await fn();
          setNote({ ok: true, text: okText });
          return out;
        } catch (e) {
          setNote({ ok: false, text: `${tk(t, 'sceneActionFailed')}: ${sceneErrText(e)}` });
          return null;
        } finally { setBusy(false); }
      };
      const openScene = async (sceneId) => {
        setBusy(true); setNote(null);
        try {
          const out = await loadRemote('scene', { action: 'get', sceneId });
          const sc = out && out.scene;
          if (!sc) throw new Error('get 返回缺 scene');
          setCurrent(sc);
          setRows(sc.data && Array.isArray(sc.data.rows) ? sc.data.rows.map(sceneNormRow) : []);
          const d = sc.data && typeof sc.data === 'object' ? sc.data : {};
          setFormData({
            script: String(d.script ?? ''), portraitPrompt: String(d.portraitPrompt ?? ''),
            intent: String(d.intent ?? ''), styleNote: String(d.styleNote ?? ''), lyrics: String(d.lyrics ?? ''),
          });
          setConsent(!!d.castConsent);
          setSelFrame('');
          // w17-theater：集大纲/集分镜编辑态从 Host 记录恢复（G4 续做——杀 App 反正面）。
          setTheaterEps(Array.isArray(d.episodes) ? d.episodes.map((e) => ({ logline: String((e && e.logline) ?? '') })) : []);
          setTheaterBoards(d.episodeBoards && typeof d.episodeBoards === 'object' && !Array.isArray(d.episodeBoards)
            ? Object.fromEntries(Object.entries(d.episodeBoards).map(([k, v]) => [k, Array.isArray(v) ? v.map(sceneNormRow) : []]))
            : {});
          setTheaterEpIdx(0);
          setView('wizard');
        } catch (e) { setNote({ ok: false, text: `${tk(t, 'sceneActionFailed')}: ${sceneErrText(e)}` }); }
        finally { setBusy(false); }
      };
      const doCreate = async (type) => {
        setBusy(true); setNote(null);
        try {
          const out = await loadRemote('scene', { action: 'create', type, title: '' });
          const sc = out && out.scene;
          if (!sc || !sc.sceneId) throw new Error('create 返回缺 scene');
          setNote({ ok: true, text: tk(t, 'sceneCreated') });
          await openScene(sc.sceneId);
        } catch (e) { setNote({ ok: false, text: `${tk(t, 'sceneActionFailed')}: ${sceneErrText(e)}` }); }
        finally { setBusy(false); }
      };
      // 推进后的记录同步：data.rows 在场则重置编辑态（set-data 一层合并，rows 持久）。
      const syncAfterAdvance = (sc) => {
        if (!sc) return;
        setCurrent(sc);
        if (sc.data && Array.isArray(sc.data.rows)) setRows(sc.data.rows.map(sceneNormRow));
      };
      const doAdvance = (decision) => runAction(async () => {
        const out = await loadRemote('scene', { action: 'advance', sceneId: current.sceneId, decision });
        syncAfterAdvance(out && out.scene);
        return out;
      }, tk(t, 'sceneAdvanced'));
      const doSetData = (data) => runAction(async () => {
        const out = await loadRemote('scene', { action: 'set-data', sceneId: current.sceneId, data });
        if (out && out.scene) setCurrent(out.scene);
        return out;
      }, tk(t, 'sceneSaveOk'));
      const doCharge = () => {
        const n = Number(costMs);
        // G-2（2026-12-09）：非法输入提示改用户话（旧文案直接回显 gpuMs 标签）。
        if (!Number.isFinite(n) || n <= 0) { setNote({ ok: false, text: tk(t, 'sceneCostInvalid') }); return; }
        runAction(async () => {
          const out = await loadRemote('scene', { action: 'charge', sceneId: current.sceneId, costMs: n });
          if (out && out.scene) setCurrent(out.scene);
          return out;
        }, tk(t, 'sceneSaveOk'));
      };
      const doAddAsset = (assetId, role, shotLabel) => runAction(async () => {
        const out = await loadRemote('scene', { action: 'add-asset', sceneId: current.sceneId, assetId, role, shotLabel: shotLabel || undefined });
        if (out && out.scene) setCurrent(out.scene);
        return out;
      }, tk(t, 'sceneSaveOk'));
      const fdSet = (k, v) => setFormData((prev) => ({ ...(prev || {}), [k]: v }));
      const fdSave = (keys) => {
        const data = {};
        for (const k of keys) data[k] = (formData && formData[k]) || '';
        return doSetData(data);
      };
      // 列表刷新（进 list 视图前现取）：挂载期取的是旧快照，新建/推进后的
      // 场景要在这里追上。失败 ⇒ 保留旧列表（下轮进入再试，与 MediaTabBody
      // 轮询同纪律：不装成功、不清空）。
      const refreshScenes = async () => {
        if (!loadRemote) return;
        try {
          const out = await loadRemote('scene', { action: 'list' });
          setScenes(out && Array.isArray(out.scenes) ? out.scenes : []);
        } catch { /* 保留旧列表 */ }
      };
      // 生成指令喂会话：与标准创作同一 send 通道、同一文本格式（回归锚点）。
      const sendInstruction = (payload) => {
        if (!send) { setNote({ ok: false, text: tk(t, 'createNoSession') }); return; }
        setNote(null);
        Promise.resolve().then(() => send(buildSceneInstruction(payload)))
          .then((r) => setNote({ ok: true, text: r && r.created ? tk(t, 'createSentCreated') : tk(t, 'createSent') }))
          .catch((e) => setNote({ ok: false, text: `${tk(t, 'createSendFailed')}: ${sceneErrText(e)}` }));
      };
      // 分镜行 → media_generate payload（模式由锚点数派生，与 recipeModes 同口径）。
      // 注：r2v 配方的显式 recipeId 是工具线/agent 侧的事（h3 r2v 必须显式），
      // 场景面只保证 refAssets 与 prompt 的 <Picture i> 约定不缺位。
      const shotPayload = (row) => {
        const spec = { kind: 'video', prompt: String(row.content || '').trim() };
        const anchors = Array.isArray(row.anchors) ? row.anchors : [];
        if (anchors.length === 1) spec.refAssets = [{ assetId: anchors[0], role: 'img2img' }];
        else if (anchors.length >= 2) spec.refAssets = anchors.map((id) => ({ assetId: id, role: 'img2img' }));
        const d = Number(row.durationS);
        if (Number.isFinite(d) && d > 0 && d <= 600) spec.composition = { durationS: d };
        return { spec };
      };

      // ── home：四类型卡＋我的场景入口 ─────────────────────────────────────
      const homeBody = () => h('div', { style: PS.section, 'data-media-scene-home': true },
        registry === null
          ? h('div', { style: PS.empty }, tk(t, 'sceneLoading'))
          : h('div', { style: { display: 'grid', gridTemplateColumns: phone ? '1fr' : 'repeat(2, minmax(0, 1fr))', gap: 8 }, 'data-media-scene-cards': true },
            registry.map((r) => {
              const steps = Array.isArray(r.steps) ? r.steps : [];
              // steps 空或 planned 的注册项＝P2 规划中：徽章＋禁用按钮＋note，不假实现。
              // （theater 已于 2026-12-09 Q7 拍板转 live 五步链，不再命中；分支保留给未来 planned 类型。）
              const planned = r.status === 'planned' || steps.length === 0;
              // G-3（2026-12-09）：四卡一句话适用说明（词表外 type 不渲染，不造词）。
              const descKey = { 'video-free': 'sceneCardDescVideoFree', mv: 'sceneCardDescMv', music: 'sceneCardDescMusic', theater: 'sceneCardDescTheater' }[r.type] || null;
              return h('div', { key: r.type, style: PS.row, 'data-media-scene-card': r.type },
                h('span', { style: PS.title }, String(r.title || r.type)),
                h('span', { style: PS.meta }, `${steps.length} ${tk(t, 'sceneStepsUnit')}`),
                // 状态徽章：G-2（2026-12-09）live ⇒ 人话「可用/ready」（data 锚点值＝枚举原值不动）；
                // 其余枚举原值呈现（词表之家在 Host，UI 不造词）；planned 走 P2 专徽。
                planned
                  ? h('span', { style: { ...PS.meta, color: 'var(--dsw-alias-state-warn-primary)' }, 'data-media-scene-p2': r.type }, tk(t, 'sceneP2Planned'))
                  : h('span', { style: PS.meta, 'data-media-scene-card-status': r.status }, r.status === 'live' ? tk(t, 'sceneStatusLive') : String(r.status)),
                descKey ? h('div', { style: PS.meta, 'data-media-scene-card-desc': r.type }, tk(t, descKey)) : null,
                planned ? h('div', { style: PS.meta, 'data-media-scene-p2-note': r.type }, tk(t, 'scenePlannedNote')) : null,
                h('div', { style: { display: 'flex', gap: 6 } },
                  h('button', {
                    type: 'button', style: btnStyle(!planned), disabled: busy || planned,
                    title: planned ? tk(t, 'sceneP2Planned') : undefined,
                    onClick: () => doCreate(r.type), 'data-media-scene-create': r.type,
                  }, tk(t, 'sceneCreate'))));
            })),
        h('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
          h('button', {
            type: 'button', style: PS.btn, onClick: () => { setView('list'); refreshScenes(); }, 'data-media-scene-my': true,
          }, tk(t, 'sceneMyScenes').replace('{n}', scenes === null ? '?' : String(scenes.length)))));

      // ── list：场景列表（type 徽章＋title＋status＋进度＋预算条＋续做）──────
      const listBody = () => h('div', { style: PS.section, 'data-media-scene-list': true },
        h('div', { style: { display: 'flex', gap: 6 } },
          h('button', { type: 'button', style: PS.btn, onClick: () => setView('home'), 'data-media-scene-to-home': true }, tk(t, 'sceneBack'))),
        scenes === null
          ? h('div', { style: PS.empty }, tk(t, 'sceneLoading'))
          : scenes.length === 0
            ? h('div', { style: PS.empty, 'data-media-scene-list-empty': true }, tk(t, 'sceneEmptyList'))
            : scenes.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).map((sc) => {
              const stalled = sc.status === 'stalled';   // G1 停摆上屏：红色明说
              const pct = Number.isFinite(sc.budgetCap) && sc.budgetCap > 0 && Number.isFinite(sc.budgetUsed)
                ? Math.min(100, Math.round((sc.budgetUsed / sc.budgetCap) * 100)) : null;
              return h('div', { key: sc.sceneId, style: PS.row, 'data-media-scene-row': sc.sceneId },
                h('span', { style: { ...PS.meta, border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 10, padding: '0 6px', width: 'fit-content' }, 'data-media-scene-row-type': sc.type }, String(sc.type)),
                h('span', { style: { ...PS.title, minWidth: 0, overflowWrap: 'anywhere' } }, String(sc.title || sc.sceneId)),
                h('span', {
                  style: { ...PS.meta, color: stalled ? 'var(--dsw-alias-state-error-primary)' : (sc.status === 'paused' ? 'var(--dsw-alias-state-warn-primary)' : undefined) },
                  'data-media-scene-row-status': sc.status,
                }, stalled ? tk(t, 'sceneStalled') : String(sc.status)),
                h('span', { style: PS.meta, 'data-media-scene-row-progress': true },
                  `${Number.isFinite(sc.stepIndex) ? sc.stepIndex : '?'}/${Number.isFinite(sc.stepCount) ? sc.stepCount : '?'}`),
                pct === null ? null : h('div', {
                  style: { gridColumn: '1 / -1', height: 6, background: 'var(--dsw-alias-bg-layer-1)', borderRadius: 4, overflow: 'hidden' },
                  'data-media-scene-row-budget': true,
                }, h('i', { style: { display: 'block', height: '100%', width: `${pct}%`, background: 'var(--dsw-alias-state-business-primary)' } })),
                h('button', {
                  type: 'button', style: PS.btn, disabled: busy, onClick: () => openScene(sc.sceneId),
                  'data-media-scene-continue': sc.sceneId,
                }, sc.status === 'completed' ? tk(t, 'sceneView') : tk(t, 'sceneContinue')));
            }));

      // ── 分镜表编辑器（video-free board / mv board 共用；spec §3.4）─────────
      const setRow = (i, patch) => setRows((prev) => {
        const base = Array.isArray(prev) ? prev : [];
        const next = base.slice();
        next[i] = { ...sceneNormRow(next[i]), ...patch };
        return next;
      });
      const boardBody = () => h('div', { style: PS.section, 'data-media-scene-step': 'board' },
        // G-1（2026-12-09 lead 差距清单）：分镜步空态指向动作（＋加镜引导）——
        // 旧文案"先回分镜步填写"在 board 步自指不通；shoot 步仍用 sceneNoRows。
        rowsList.length === 0
          ? h('div', { style: PS.meta }, tk(t, 'sceneNoRowsBoard'))
          : rowsList.map((row, i) => {
            const mode = deriveShotMode(row.anchors.length);   // 派生模式徽章（t2v/i2v/r2v 自动标）
            return h('div', { key: i, style: PS.row, 'data-media-scene-board-row': i },
              h('span', { style: PS.meta }, `#${i + 1}`),
              h('input', {
                type: 'text', style: FORM_INPUT_STYLE, value: row.content, placeholder: tk(t, 'sceneShotPlaceholder'),
                onChange: (e) => setRow(i, { content: e.target.value }), 'data-media-scene-board-content': i,
              }),
              h('input', {
                type: 'number', min: 0, style: FORM_INPUT_STYLE, value: row.durationS, placeholder: tk(t, 'createDuration'),
                onChange: (e) => setRow(i, { durationS: e.target.value }), 'data-media-scene-board-duration': i,
              }),
              // 锚点图 select（images）：选中即加入该行锚点列表（支持 ≥2 ⇒ r2v 派生）。
              h('select', {
                style: selectStyle, value: '',
                onChange: (e) => {
                  const v = e.target.value;
                  if (!v) return;
                  setRow(i, { anchors: [...(row.anchors || []).filter((x) => x !== v), v] });
                },
                'data-media-scene-board-anchor': i,
              },
                h('option', { value: '' }, images === null ? tk(t, 'loadingLabel') : (images.length ? `+ ${tk(t, 'sceneAnchorAdd')}` : tk(t, 'sceneNoImages'))),
                (images || []).map((it) => h('option', { key: it.assetId, value: it.assetId }, shortHash(it.assetId)))),
              h('span', { style: PS.meta, 'data-media-scene-board-mode': mode }, mode),
              (row.anchors || []).map((aid) => h('button', {
                key: aid, type: 'button', style: { ...PS.btn, fontSize: 10 },
                onClick: () => setRow(i, { anchors: row.anchors.filter((x) => x !== aid) }),
                'data-media-scene-board-anchor-remove': `${i}:${aid}`,
              }, `× ${shortHash(aid)}`)),
              h('button', {
                type: 'button', style: PS.btn,
                onClick: () => setRows((prev) => (Array.isArray(prev) ? prev : []).filter((_, j) => j !== i)),
                'data-media-scene-board-remove': i,
              }, tk(t, 'sceneBoardRemove')));
          }),
        h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
          h('button', {
            type: 'button', style: PS.btn, disabled: busy,
            onClick: () => setRows((prev) => [...(Array.isArray(prev) ? prev : []), { content: '', durationS: '', anchors: [] }]),
            'data-media-scene-board-add': true,
          }, tk(t, 'sceneBoardAddRow')),
          h('button', {
            type: 'button', style: btnStyle(false), disabled: busy, onClick: () => doSetData({ rows: rowsList }),
            'data-media-scene-board-save': true,
          }, tk(t, 'sceneBoardSave')),
          // 提交分镜：user gate ⇒ 拍板按钮（approved）；shot/auto gate ⇒ 直接推进。
          curStep && curStep.gate && curStep.gate.kind === 'user'
            ? h('button', {
              type: 'button', style: btnStyle(true), disabled: busy,
              onClick: () => doAdvance('approved'), 'data-media-scene-board-submit': true,
            }, tk(t, 'sceneBoardSubmit'))
            : h('button', {
              type: 'button', style: btnStyle(false), disabled: busy,
              onClick: () => doAdvance(), 'data-media-scene-board-submit': true,
            }, tk(t, 'sceneBoardSubmit'))));

      // ── 开机/逐镜（video-free shoot / mv shoot 共用）──────────────────────
      const shootBody = () => h('div', { style: PS.section, 'data-media-scene-step': 'shoot' },
        rowsList.length === 0
          ? h('div', { style: PS.empty }, tk(t, 'sceneNoRows'))
          : rowsList.map((row, i) => h('div', { key: i, style: PS.row, 'data-media-scene-shot-row': i },
            h('span', { style: PS.meta }, `镜${i + 1}`),
            h('span', { style: { ...PS.meta, minWidth: 0, overflowWrap: 'anywhere' } }, row.content || '—'),
            h('span', { style: PS.meta, 'data-media-scene-shot-mode': deriveShotMode(row.anchors.length) }, deriveShotMode(row.anchors.length)),
            // [生成指令]：构建 media_generate 文本经 send（场景面不出网，票在 media_generate 那边出）。
            h('button', {
              type: 'button', style: PS.btn, disabled: busy || !String(row.content || '').trim(),
              onClick: () => sendInstruction(shotPayload(row)), 'data-media-scene-shot-generate': i,
            }, tk(t, 'sceneShotGenerate')),
            // [挂账 take]：add-asset role=take shotLabel=镜号（重拍计数由 Host 记）。
            h('select', {
              style: selectStyle, value: '',
              onChange: (e) => { if (e.target.value) doAddAsset(e.target.value, 'take', `镜${i + 1}`); },
              'data-media-scene-shot-take': i,
            },
              h('option', { value: '' }, assets === null ? tk(t, 'loadingLabel') : (assets.length ? `+ ${tk(t, 'sceneShotAttach')}` : tk(t, 'sceneAssetsEmpty'))),
              (assets || []).map((a) => h('option', { key: a.assetId, value: a.assetId }, `${a.kind && KIND_TITLE_KEYS[a.kind] ? tk(t, KIND_TITLE_KEYS[a.kind]) : (a.kind || '?')} · ${shortHash(a.assetId)}`))),
            // [评审通过]：gate 拍板（user gate 只认 approved；shot gate 记录拍板痕迹）。
            h('button', {
              type: 'button', style: PS.btn, disabled: busy,
              onClick: () => doAdvance('approved'), 'data-media-scene-shot-review': i,
            }, tk(t, 'sceneShotReview')))));

      // ── 评审收片（video-free review / music verify 共用：take 清单＋拍板）──
      const reviewBody = () => {
        const sceneAssets = current && Array.isArray(current.assets) ? current.assets : [];
        return h('div', { style: PS.section, 'data-media-scene-step': 'review' },
          h('div', { style: PS.meta }, tk(t, 'sceneGateShotHint')),
          sceneAssets.length === 0
            ? h('div', { style: PS.empty, 'data-media-scene-takes-empty': true }, tk(t, 'sceneAssetsEmpty'))
            : sceneAssets.map((a, i) => h('div', {
              key: i, style: { display: 'flex', gap: 6, alignItems: 'center' }, 'data-media-scene-take': true,
            // G-2（2026-12-09）：role 原值（take/frame/…）走 role 词表人话显示；
            // 词表外回落原值（不造词）。shotLabel/短哈希照旧。
            }, h('span', { style: PS.meta }, `${ASSET_ROLE_VALUES.includes(a.role) ? tk(t, `role_${a.role}`) : (a.role || '?')}${a.shotLabel ? ` · ${a.shotLabel}` : ''} · ${shortHash(a.assetId)}`))),
          h('button', {
            type: 'button', style: btnStyle(true), disabled: busy,
            onClick: () => doAdvance('approved'), 'data-media-scene-review-pass': true,
          }, tk(t, 'sceneShotReview')));
      };

      // ── mv song：曲库 select（懒取已在上）；选定 ⇒ set-data songAssetId ────
      const songBody = () => h('div', { style: PS.section, 'data-media-scene-step': 'song' },
        songLib === null
          ? h('div', { style: PS.empty }, tk(t, 'loadingLabel'))
          : songLib.length === 0
            ? h('div', { style: PS.empty, 'data-media-scene-song-empty': true }, tk(t, 'sceneSongEmpty'))
            : h('select', {
              style: selectStyle, value: (current.data && current.data.songAssetId) || '',
              onChange: (e) => doSetData({ songAssetId: e.target.value }), 'data-media-scene-song-select': true,
            },
              h('option', { value: '' }, '—'),
              songLib.map((a) => h('option', { key: a.assetId, value: a.assetId }, shortHash(a.assetId)))));

      // ── mv cast：图像 select＋consent 勾选（note 明说授权语义）────────────
      const castBody = () => h('div', { style: PS.section, 'data-media-scene-step': 'cast' },
        h('label', { style: labelStyle }, tk(t, 'sceneCastLabel')),
        images === null
          ? h('div', { style: PS.empty }, tk(t, 'loadingLabel'))
          : images.length === 0
            ? h('div', { style: PS.empty, 'data-media-scene-cast-empty': true }, tk(t, 'sceneNoImages'))
            : h('select', {
              style: selectStyle, value: (current.data && current.data.castAssetId) || '',
              onChange: (e) => doSetData({ castAssetId: e.target.value }), 'data-media-scene-cast-select': true,
            },
              h('option', { value: '' }, '—'),
              images.map((it) => h('option', { key: it.assetId, value: it.assetId }, shortHash(it.assetId)))),
        h('label', { style: { display: 'flex', gap: 6, alignItems: 'flex-start', marginTop: 6 } },
          h('input', {
            type: 'checkbox', style: { marginTop: 2 }, checked: consent,
            onChange: (e) => { const v = e.target.checked === true; setConsent(v); doSetData({ castConsent: v }); },
            'data-media-scene-cast-consent': true,
          }),
          h('span', { style: PS.meta }, tk(t, 'sceneConsentNote'))));

      // ── mv portrait：定妆（i2v 指令＋role=frame 首帧宫格＋固化锚点）────────
      const portraitBody = () => {
        const frameAssets = (assets || []).filter((a) => a && a.role === 'frame');
        const castAssetId = current.data && current.data.castAssetId;
        const gridCols = phone ? 2 : 4;   // W8：宫格 4 列→2 列（手机）
        return h('div', { style: PS.section, 'data-media-scene-step': 'portrait' },
          h('label', { style: labelStyle }, tk(t, 'scenePortraitGenerate')),
          h('textarea', {
            style: textareaStyle, value: (formData && formData.portraitPrompt) || '',
            onChange: (e) => fdSet('portraitPrompt', e.target.value), 'data-media-scene-portrait-prompt': true,
          }),
          h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
            h('button', {
              type: 'button', style: btnStyle(true), disabled: busy || !castAssetId,
              title: castAssetId ? undefined : tk(t, 'scenePortraitNoCast'),
              // i2v 定妆指令：角色原图当首帧（一条生成内自洽，脸不漂——SP6 实证口径）。
              onClick: () => sendInstruction({
                spec: {
                  kind: 'video',
                  prompt: String((formData && formData.portraitPrompt) || '').trim(),
                  refAssets: castAssetId ? [{ assetId: castAssetId, role: 'img2img' }] : undefined,
                },
              }),
              'data-media-scene-portrait-generate': true,
            }, tk(t, 'scenePortraitGenerate')),
            h('button', {
              type: 'button', style: PS.btn, disabled: busy,
              onClick: () => fdSave(['portraitPrompt']), 'data-media-scene-portrait-save': true,
            }, tk(t, 'sceneFormSave'))),
          frameAssets.length === 0
            ? h('div', { style: PS.empty, 'data-media-scene-frames-empty': true }, tk(t, 'sceneFramesEmpty'))
            : h('div', {
              style: { display: 'grid', gridTemplateColumns: `repeat(${gridCols}, minmax(0, 1fr))`, gap: 8 },
              'data-media-scene-framegrid': true, 'data-media-scene-framegrid-cols': gridCols,
            }, frameAssets.map((a) => h('div', {
              key: a.assetId, role: 'button', tabIndex: 0,
              onClick: () => setSelFrame(a.assetId === selFrame ? '' : a.assetId),
              style: {
                border: `1px solid ${a.assetId === selFrame ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-border-l1)'}`,
                borderRadius: 8, aspectRatio: '3 / 4', cursor: 'pointer', minHeight: phone ? 34 : undefined,
                background: 'var(--dsw-alias-bg-layer-1)', display: 'flex', alignItems: 'flex-end', overflow: 'hidden',
              },
              'data-media-scene-frame': a.assetId,
              'data-media-scene-frame-sel': a.assetId === selFrame ? 'true' : 'false',
            }, a.objectUrl
              ? h('img', { src: a.objectUrl, alt: shortHash(a.assetId), loading: 'lazy', style: { width: '100%', height: '100%', objectFit: 'cover' } })
              : h('span', { style: PS.meta }, shortHash(a.assetId))))),
          h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
            // 选定 ⇒ 固化为锚点（add-asset role=anchor；内容寻址资产，可被后续镜头引用）。
            h('button', {
              type: 'button', style: btnStyle(true), disabled: busy || !selFrame,
              onClick: () => doAddAsset(selFrame, 'anchor'), 'data-media-scene-portrait-anchor': true,
            }, tk(t, 'scenePortraitAnchor')),
            h('span', { style: PS.meta }, tk(t, 'sceneGateUserHint'))));
      };

      // ── 文本类步骤（mv script / music intent·style·lyrics）：表单＋set-data ─
      const textStep = (fieldKey, stepId, labelKey) => h('div', { style: PS.section, 'data-media-scene-step': stepId },
        h('label', { style: labelStyle }, labelKey ? tk(t, labelKey) : fieldKey),
        h('textarea', {
          style: textareaStyle, value: (formData && formData[fieldKey]) || '',
          onChange: (e) => fdSet(fieldKey, e.target.value), 'data-media-scene-form': fieldKey,
        }),
        h('div', { style: { display: 'flex', gap: 6 } },
          h('button', {
            type: 'button', style: PS.btn, disabled: busy,
            onClick: () => fdSave([fieldKey]), 'data-media-scene-form-save': fieldKey,
          }, tk(t, 'sceneFormSave'))));

      // ── music generate：生成步＝send 指令（场景面不出网）──────────────────
      const musicGenerateBody = () => h('div', { style: PS.section, 'data-media-scene-step': 'generate' },
        h('div', { style: PS.meta }, tk(t, 'createHint')),
        h('button', {
          type: 'button', style: btnStyle(true), disabled: busy,
          onClick: () => sendInstruction({
            spec: { kind: 'music', prompt: String((formData && (formData.lyrics || formData.intent)) || '').trim() },
          }),
          'data-media-scene-music-generate': true,
        }, tk(t, 'sceneShotGenerate')));

      // ── 成片（mv film / music master）：criteria 清单展示＋gate 拍板 ───────
      const filmBody = () => h('div', { style: PS.section, 'data-media-scene-step': 'film' },
        h('div', { style: PS.sectionTitle }, tk(t, 'sceneCriteriaTitle')),
        ['sceneCriterionLength', 'sceneCriterionFace', 'sceneCriterionCompliance', 'sceneCriterionLedger']
          .map((k) => h('div', { key: k, style: PS.meta, 'data-media-scene-criterion': k }, tk(t, k))),
        h('button', {
          type: 'button', style: btnStyle(true), disabled: busy,
          onClick: () => doAdvance('approved'), 'data-media-scene-film-approve': true,
        }, tk(t, 'sceneGateApprove')));

      // ── w17-theater（2026-12-09）：剧场 · 短剧多集链五步体（Q7 拍板 ⇒ P2 占位推翻）。
      // 建模披露（lead 硬约束：不新造引擎原语优先）：
      //   · 集迭代＝客户端外层迭代器（集光标 theaterEpIdx）＋数据建模：data.episodes 顶层键
      //     （setData 一层合并合法）＋episodeBoards 按集键 rows＋shotLabel 按集分组（E{no}-镜{k}，
      //     Host reshoots 按 shotLabel 键控 ⇒ 重拍计数天然按集分组）；引擎状态机保持扁平五步。
      //   · 锚点跨集继承＝role=anchor 挂账记录（shotLabel=E{no} 标记所属集）：第 N 集评审固化的
      //     锚点进后续集分镜的锚点选择器与生成 payload refAssets（viewRefs 语义的设计落地＝
      //     adopted 锚点资产被后续集引用；identity-gate L2 链以同锚点为比较基准）。
      //   · DOM 锚点新登记 data-media-theater-* 前缀族（旧锚点逐字不动——分镜/评审复用是
      //     原语级复用：sceneNormRow/deriveShotMode/shotPayload/sendInstruction/doSetData/
      //     doAddAsset/doAdvance 同一条缝，不另抄第二份语义）。
      const theaterEpsList = Array.isArray(theaterEps) ? theaterEps : [];
      const theaterEpClamp = (i) => Math.max(0, Math.min(Number(i) || 0, Math.max(0, theaterEpsList.length - 1)));
      const theaterRowsOf = (epNo) => {
        const v = theaterBoards && theaterBoards[String(epNo)];
        return Array.isArray(v) ? v.map(sceneNormRow) : [];
      };
      // 已固化锚点（跨集继承载体）：场景自身 role=anchor 挂账记录（shotLabel=E{no} 属集标记）。
      const theaterAdoptedAnchors = () => (current && Array.isArray(current.assets) ? current.assets : [])
        .filter((a) => a && a.role === 'anchor');
      // 集光标条（board/shoot/review 共用的外层迭代器）：点击换集，选中态高亮。
      const theaterEpBar = () => h('div', {
        style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }, 'data-media-theater-epbar': true,
      }, theaterEpsList.map((e, i) => h('button', {
        key: i, type: 'button',
        style: { ...PS.btn, borderColor: i === theaterEpClamp(theaterEpIdx) ? 'var(--dsw-alias-state-business-primary)' : undefined },
        onClick: () => setTheaterEpIdx(i), 'data-media-theater-episode-chip': i,
        'data-media-theater-episode-sel': i === theaterEpClamp(theaterEpIdx) ? 'true' : 'false',
      }, tk(t, 'sceneTheaterEpisode').replace('{n}', String(i + 1)))));
      // 分集大纲（step 1，gate user）：rows＝[{no, logline}]（no 位置定）；空大纲拍板键禁用（诚实）。
      const theaterSetOutlineRow = (i, patch) => setTheaterEps((prev) => {
        const base = Array.isArray(prev) ? prev : [];
        const next = base.slice();
        next[i] = { ...(next[i] || {}), ...patch };
        return next;
      });
      const theaterOutlineBody = () => {
        const eps = theaterEpsList;
        const normalized = eps.map((e, i) => ({ no: i + 1, logline: String(e.logline || '') }));
        return h('div', { style: PS.section, 'data-media-theater-outline': true },
          eps.length === 0
            ? h('div', { style: PS.meta, 'data-media-theater-outline-empty': true }, tk(t, 'sceneTheaterOutlineEmpty'))
            : eps.map((e, i) => h('div', { key: i, style: PS.row, 'data-media-theater-outline-row': i },
              h('span', { style: PS.meta }, `#${i + 1}`),
              h('input', {
                type: 'text', style: FORM_INPUT_STYLE, value: e.logline || '', placeholder: tk(t, 'sceneTheaterLoglinePlaceholder'),
                onChange: (ev) => theaterSetOutlineRow(i, { logline: ev.target.value }), 'data-media-theater-outline-logline': i,
              }),
              h('button', {
                type: 'button', style: PS.btn,
                onClick: () => setTheaterEps((prev) => (Array.isArray(prev) ? prev : []).filter((_, j) => j !== i)),
                'data-media-theater-outline-remove': i,
              }, tk(t, 'sceneBoardRemove')))),
          h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
            h('button', {
              type: 'button', style: PS.btn, disabled: busy,
              onClick: () => setTheaterEps((prev) => [...(Array.isArray(prev) ? prev : []), { logline: '' }]),
              'data-media-theater-outline-add': true,
            }, tk(t, 'sceneTheaterEpAdd')),
            h('button', {
              type: 'button', style: btnStyle(false), disabled: busy,
              onClick: () => doSetData({ episodes: normalized }), 'data-media-theater-outline-save': true,
            }, tk(t, 'sceneTheaterOutlineSave')),
            // 拍板权在人：user gate ⇒ 拍板按钮；空大纲 ⇒ 禁用＋明说（不拿空链冒充拍板过）。
            h('button', {
              type: 'button', style: btnStyle(true), disabled: busy || eps.length === 0,
              title: eps.length === 0 ? tk(t, 'sceneTheaterOutlineEmpty') : tk(t, 'sceneGateUserHint'),
              onClick: () => doAdvance('approved'), 'data-media-theater-outline-approve': true,
            }, tk(t, 'sceneTheaterOutlineApprove'))));
      };
      // 集分镜行编辑（按集键写本地编辑态；一层合并保存时整 map 上 Host）。
      const theaterSetBoardRow = (epNo, i, patch) => setTheaterBoards((prev) => {
        const base = prev && typeof prev === 'object' ? { ...prev } : {};
        const rowsArr = Array.isArray(base[String(epNo)]) ? base[String(epNo)].map(sceneNormRow) : [];
        rowsArr[i] = { ...sceneNormRow(rowsArr[i]), ...patch };
        base[String(epNo)] = rowsArr;
        return base;
      });
      // 分集分镜（step 2，gate user）：集为外层迭代器；行编辑器与 video-free board 同构
      // （content/duration/锚点 select/派生模式徽章），锚点 select 增列前集已固化锚点（继承）。
      const theaterBoardBody = () => {
        if (theaterEpsList.length === 0) {
          return h('div', { style: PS.section, 'data-media-theater-board': true },
            h('div', { style: PS.empty, 'data-media-theater-no-eps': true }, tk(t, 'sceneTheaterOutlineEmpty')));
        }
        const epNo = theaterEpClamp(theaterEpIdx) + 1;
        const rows = theaterRowsOf(epNo);
        const adopted = theaterAdoptedAnchors();
        const saveAll = () => {
          const boards = theaterBoards && typeof theaterBoards === 'object' ? { ...theaterBoards } : {};
          boards[String(epNo)] = rows;
          return doSetData({ episodeBoards: boards });
        };
        return h('div', { style: PS.section, 'data-media-theater-board': true },
          theaterEpBar(),
          h('div', { style: PS.meta, 'data-media-theater-board-ep': epNo }, tk(t, 'sceneTheaterEpisode').replace('{n}', String(epNo))),
          rows.length === 0
            ? h('div', { style: PS.meta }, tk(t, 'sceneTheaterBoardEpEmpty'))
            : rows.map((row, i) => {
              const mode = deriveShotMode(row.anchors.length);
              return h('div', { key: i, style: PS.row, 'data-media-theater-board-row': i },
                h('span', { style: PS.meta }, `E${epNo}-镜${i + 1}`),
                h('input', {
                  type: 'text', style: FORM_INPUT_STYLE, value: row.content, placeholder: tk(t, 'sceneShotPlaceholder'),
                  onChange: (ev) => theaterSetBoardRow(epNo, i, { content: ev.target.value }), 'data-media-theater-board-content': i,
                }),
                h('input', {
                  type: 'number', min: 0, style: FORM_INPUT_STYLE, value: row.durationS, placeholder: tk(t, 'createDuration'),
                  onChange: (ev) => theaterSetBoardRow(epNo, i, { durationS: ev.target.value }), 'data-media-theater-board-duration': i,
                }),
                // 锚点 select：库图像＋前集已固化锚点（跨集保脸继承；属集标记照登）。
                h('select', {
                  style: selectStyle, value: '',
                  onChange: (ev) => {
                    const v = ev.target.value;
                    if (!v) return;
                    theaterSetBoardRow(epNo, i, { anchors: [...(row.anchors || []).filter((x) => x !== v), v] });
                  },
                  'data-media-theater-board-anchor': i,
                },
                  h('option', { value: '' }, images === null ? tk(t, 'loadingLabel') : (images.length || adopted.length ? `+ ${tk(t, 'sceneAnchorAdd')}` : tk(t, 'sceneNoImages'))),
                  (images || []).map((it) => h('option', { key: it.assetId, value: it.assetId }, shortHash(it.assetId))),
                  adopted.map((a, ai) => h('option', { key: `adopted-${ai}-${a.assetId}`, value: a.assetId }, `${shortHash(a.assetId)}${a.shotLabel ? ` · ${a.shotLabel}` : ''}`))),
                h('span', { style: PS.meta, 'data-media-theater-board-mode': mode }, mode),
                (row.anchors || []).map((aid) => h('button', {
                  key: aid, type: 'button', style: { ...PS.btn, fontSize: 10 },
                  onClick: () => theaterSetBoardRow(epNo, i, { anchors: row.anchors.filter((x) => x !== aid) }),
                  'data-media-theater-board-anchor-remove': `${i}:${aid}`,
                }, `× ${shortHash(aid)}`)),
                h('button', {
                  type: 'button', style: PS.btn,
                  onClick: () => setTheaterBoards((prev) => {
                    const b = prev && typeof prev === 'object' ? { ...prev } : {};
                    b[String(epNo)] = (Array.isArray(b[String(epNo)]) ? b[String(epNo)] : []).filter((_, j) => j !== i);
                    return b;
                  }),
                  'data-media-theater-board-remove': i,
                }, tk(t, 'sceneBoardRemove')));
            }),
          h('div', { style: PS.meta, 'data-media-theater-board-inherit-hint': true }, tk(t, 'sceneTheaterAnchorInheritHint')),
          h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
            h('button', {
              type: 'button', style: PS.btn, disabled: busy,
              onClick: () => theaterSetBoardRow(epNo, rows.length, { content: '', durationS: '', anchors: [] }),
              'data-media-theater-board-add': true,
            }, tk(t, 'sceneBoardAddRow')),
            h('button', {
              type: 'button', style: btnStyle(false), disabled: busy, onClick: saveAll,
              'data-media-theater-board-save': true,
            }, tk(t, 'sceneTheaterBoardSave')),
            // 提交集链分镜：user gate ⇒ 拍板按钮（approved）；其余 gate ⇒ 直接推进。
            curStep && curStep.gate && curStep.gate.kind === 'user'
              ? h('button', {
                type: 'button', style: btnStyle(true), disabled: busy,
                onClick: () => doAdvance('approved'), 'data-media-theater-board-submit': true,
              }, tk(t, 'sceneTheaterBoardSubmit'))
              : h('button', {
                type: 'button', style: btnStyle(false), disabled: busy,
                onClick: () => doAdvance(), 'data-media-theater-board-submit': true,
              }, tk(t, 'sceneTheaterBoardSubmit'))));
      };
      // 单集循环（step 3，gate shot）：逐集 rows 复用 shotPayload/sendInstruction 同一条生成缝；
      // take 挂账 shotLabel=E{no}-镜{k}（重拍计数按集分组——Host reshoots 键控原语，披露选择）。
      // 步级推进走底部按钮区（gate shot）——不在行内放推进键（逐集循环中推进会跳过其余集）。
      const theaterShootBody = () => {
        if (theaterEpsList.length === 0) {
          return h('div', { style: PS.section, 'data-media-theater-shoot': true },
            h('div', { style: PS.empty, 'data-media-theater-no-eps': true }, tk(t, 'sceneTheaterOutlineEmpty')));
        }
        const epNo = theaterEpClamp(theaterEpIdx) + 1;
        const rows = theaterRowsOf(epNo);
        return h('div', { style: PS.section, 'data-media-theater-shoot': true },
          theaterEpBar(),
          rows.length === 0
            ? h('div', { style: PS.empty }, tk(t, 'sceneNoRows'))
            : rows.map((row, i) => h('div', { key: i, style: PS.row, 'data-media-theater-shot-row': i },
              h('span', { style: PS.meta }, `E${epNo}-镜${i + 1}`),
              h('span', { style: { ...PS.meta, minWidth: 0, overflowWrap: 'anywhere' } }, row.content || '—'),
              h('span', { style: PS.meta, 'data-media-theater-shot-mode': deriveShotMode(row.anchors.length) }, deriveShotMode(row.anchors.length)),
              // [生成指令]：与 video-free/mv shoot 同一条 buildSceneInstruction 缝（回归锚点格式）。
              h('button', {
                type: 'button', style: PS.btn, disabled: busy || !String(row.content || '').trim(),
                onClick: () => sendInstruction(shotPayload(row)), 'data-media-theater-shot-generate': i,
              }, tk(t, 'sceneShotGenerate')),
              // [挂账 take]：shotLabel 按集分组（E{no}-镜{k}）。
              h('select', {
                style: selectStyle, value: '',
                onChange: (ev) => { if (ev.target.value) doAddAsset(ev.target.value, 'take', `E${epNo}-镜${i + 1}`); },
                'data-media-theater-shot-take': i,
              },
                h('option', { value: '' }, assets === null ? tk(t, 'loadingLabel') : (assets.length ? `+ ${tk(t, 'sceneShotAttach')}` : tk(t, 'sceneAssetsEmpty'))),
                (assets || []).map((a) => h('option', { key: a.assetId, value: a.assetId }, `${a.kind && KIND_TITLE_KEYS[a.kind] ? tk(t, KIND_TITLE_KEYS[a.kind]) : (a.kind || '?')} · ${shortHash(a.assetId)}`))))),
          h('div', { style: PS.meta }, tk(t, 'sceneGateShotHint')));
      };
      // 分集评审（step 4，gate user）：逐集 take 清单＋[固化为锚点]（role=anchor shotLabel=E{no}）
      // ＋跨集锚点（viewRefs 基线）展示＋L2 保脸评分链成本注记（identity-gate 同口径：不免费）。
      const theaterReviewBody = () => {
        if (theaterEpsList.length === 0) {
          return h('div', { style: PS.section, 'data-media-theater-review': true },
            h('div', { style: PS.empty, 'data-media-theater-no-eps': true }, tk(t, 'sceneTheaterOutlineEmpty')));
        }
        const epNo = theaterEpClamp(theaterEpIdx) + 1;
        const allAssets = current && Array.isArray(current.assets) ? current.assets : [];
        const takes = allAssets.filter((a) => a && a.role === 'take' && String(a.shotLabel || '').startsWith(`E${epNo}-`));
        const adopted = theaterAdoptedAnchors();
        return h('div', { style: PS.section, 'data-media-theater-review': true },
          theaterEpBar(),
          h('div', { style: PS.meta, 'data-media-theater-review-ep': epNo }, tk(t, 'sceneTheaterEpisode').replace('{n}', String(epNo))),
          h('div', { style: PS.meta, 'data-media-theater-review-l2-hint': true }, tk(t, 'sceneTheaterL2Hint')),
          takes.length === 0
            ? h('div', { style: PS.empty, 'data-media-theater-review-takes-empty': true }, tk(t, 'sceneAssetsEmpty'))
            : takes.map((a, i) => h('div', {
              key: i, style: { display: 'flex', gap: 6, alignItems: 'center' }, 'data-media-theater-review-take': true,
            },
              h('span', { style: PS.meta }, `${a.shotLabel || ''} · ${shortHash(a.assetId)}`),
              // 固化为锚点：后续集分镜锚点 select/生成 payload 可引用（保脸跨集核心）。
              h('button', {
                type: 'button', style: PS.btn, disabled: busy,
                onClick: () => doAddAsset(a.assetId, 'anchor', `E${epNo}`), 'data-media-theater-review-adopt': i,
              }, tk(t, 'sceneTheaterAdoptAnchor')))),
          h('div', { style: PS.meta, 'data-media-theater-review-inherited': true },
            `${tk(t, 'sceneTheaterInheritedAnchors')}：${adopted.length ? adopted.map((a) => `${shortHash(a.assetId)}${a.shotLabel ? `(${a.shotLabel})` : ''}`).join('、') : '—'}`),
          h('button', {
            type: 'button', style: btnStyle(true), disabled: busy,
            onClick: () => doAdvance('approved'), 'data-media-theater-review-pass': true,
          }, tk(t, 'sceneShotReview')));
      };
      // 集链收片（step 5，gate user）：各集 film 挂账（role=film shotLabel=E{no}）＋集链总览上屏
      // （每集：logline＋分镜/take/锚点/成片计数——Host 记录是真相，本地编辑态不冒充）。
      const theaterFilmBody = () => {
        const eps = theaterEpsList;
        const allAssets = current && Array.isArray(current.assets) ? current.assets : [];
        const videoAssets = (assets || []).filter((a) => a && a.kind === 'video');
        const hostBoards = current && current.data && current.data.episodeBoards && typeof current.data.episodeBoards === 'object' && !Array.isArray(current.data.episodeBoards)
          ? current.data.episodeBoards : {};
        const statOf = (epNo) => ({
          b: Array.isArray(hostBoards[String(epNo)]) ? hostBoards[String(epNo)].length : 0,
          t: allAssets.filter((a) => a && a.role === 'take' && String(a.shotLabel || '').startsWith(`E${epNo}-`)).length,
          a: allAssets.filter((a) => a && a.role === 'anchor' && a.shotLabel === `E${epNo}`).length,
          f: allAssets.filter((a) => a && a.role === 'film' && a.shotLabel === `E${epNo}`).length,
        });
        return h('div', { style: PS.section, 'data-media-theater-film': true },
          h('div', { style: PS.sectionTitle }, tk(t, 'sceneTheaterChainOverview')),
          eps.length === 0
            ? h('div', { style: PS.empty, 'data-media-theater-no-eps': true }, tk(t, 'sceneTheaterOutlineEmpty'))
            : h('div', { 'data-media-theater-chain-overview': true },
              eps.map((e, i) => {
                const epNo = i + 1;
                const st = statOf(epNo);
                const films = allAssets.filter((a) => a && a.role === 'film' && a.shotLabel === `E${epNo}`);
                return h('div', { key: i, style: PS.row, 'data-media-theater-film-episode': epNo },
                  h('span', { style: PS.title }, tk(t, 'sceneTheaterEpisode').replace('{n}', String(epNo))),
                  h('span', { style: { ...PS.meta, minWidth: 0, overflowWrap: 'anywhere' } }, String(e.logline || '—')),
                  h('span', { style: PS.meta, 'data-media-theater-chain-stats': epNo },
                    tk(t, 'sceneTheaterChainStats')
                      .replace('{b}', String(st.b)).replace('{t}', String(st.t))
                      .replace('{a}', String(st.a)).replace('{f}', String(st.f))),
                  films.length === 0
                    ? h('span', { style: PS.meta, 'data-media-theater-film-none': epNo }, tk(t, 'sceneTheaterChainNoFilm'))
                    : films.map((a, j) => h('span', { key: j, style: PS.meta, 'data-media-theater-film': `${epNo}:${a.assetId}` }, shortHash(a.assetId))),
                  // 本集成片挂账：select 视频资产 ⇒ role=film＋shotLabel=E{no}（集链聚合）。
                  h('select', {
                    style: selectStyle, value: '', disabled: busy || videoAssets.length === 0,
                    onChange: (ev) => { if (ev.target.value) doAddAsset(ev.target.value, 'film', `E${epNo}`); },
                    'data-media-theater-film-select': epNo,
                  },
                    h('option', { value: '' }, videoAssets.length ? `+ ${tk(t, 'sceneTheaterFilmAttach')}` : tk(t, 'sceneAssetsEmpty')),
                    videoAssets.map((a) => h('option', { key: a.assetId, value: a.assetId }, shortHash(a.assetId)))));
              })),
          h('button', {
            type: 'button', style: btnStyle(true), disabled: busy,
            onClick: () => doAdvance('approved'), 'data-media-theater-film-approve': true,
          }, tk(t, 'sceneTheaterFilmApprove')));
      };
      // theater 步路由（stepId ⇒ 五步体；词表外 ⇒ 未知占位，与 mv/music 路由同构）。
      const theaterStepBody = (stepId) => {
        if (stepId === 'outline') return theaterOutlineBody();
        if (stepId === 'board') return theaterBoardBody();
        if (stepId === 'shoot') return theaterShootBody();
        if (stepId === 'review') return theaterReviewBody();
        if (stepId === 'film') return theaterFilmBody();
        return h('div', { style: PS.empty }, unknownLabel(t));
      };

      // ── 按 (type, stepId) 路由步骤体（registry 是真相；词表外 ⇒ 未知占位）──
      const mvStepBody = (stepId) => {
        if (stepId === 'song') return songBody();
        if (stepId === 'cast') return castBody();
        if (stepId === 'portrait') return portraitBody();
        if (stepId === 'script') return textStep('script', 'script', 'sceneScriptLabel');
        if (stepId === 'board') return boardBody();
        if (stepId === 'shoot') return shootBody();
        if (stepId === 'film') return filmBody();
        return h('div', { style: PS.empty }, unknownLabel(t));
      };
      const musicStepBody = (stepId) => {
        if (stepId === 'intent') return textStep('intent', 'intent', 'sceneMusicIntent');
        if (stepId === 'style') return textStep('styleNote', 'style', 'sceneMusicStyle');
        if (stepId === 'lyrics') return textStep('lyrics', 'lyrics', 'sceneMusicLyrics');
        if (stepId === 'generate') return musicGenerateBody();
        if (stepId === 'verify') return reviewBody();
        if (stepId === 'master') return filmBody();
        return h('div', { style: PS.empty }, unknownLabel(t));
      };

      // ── wizard：步骤条（当前高亮、已过打勾）＋步骤体＋底部按钮区 ───────────
      const stepBar = () => h('div', {
        // W8：步骤条横排→纵排（手机）。
        style: { display: 'flex', flexDirection: phone ? 'column' : 'row', gap: 6, flexWrap: phone ? 'nowrap' : 'wrap' },
        'data-media-scene-steps': true,
      }, curSteps.map((s, i) => {
        const done = completed || i < stepIndex;
        const on = !completed && i === stepIndex;
        return h('button', {
          key: s.id, type: 'button', disabled: true,
          style: {
            ...PS.btn, flex: phone ? undefined : 1, minWidth: 60, textAlign: 'center',
            borderColor: on ? 'var(--dsw-alias-state-business-primary)' : (done ? 'var(--dsw-alias-state-success-primary)' : undefined),
            color: done ? 'var(--dsw-alias-state-success-primary)' : (on ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)'),
          },
          'data-media-scene-step-chip': s.id,
          'data-media-scene-step-state': done ? 'done' : (on ? 'on' : 'todo'),
        }, `${i + 1} ${s.title}${done ? ' ✓' : ''}`);
      }));
      const wizardFoot = () => {
        if (!current) return null;
        const gateKind = curStep && curStep.gate ? curStep.gate.kind : null;
        return h('div', {
          style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', borderTop: '1px solid var(--dsw-alias-border-l1)', paddingTop: 6 },
          'data-media-scene-wizard-foot': true,
        },
          h('button', {
            type: 'button', style: PS.btn,
            onClick: () => { setView('list'); setCurrent(null); setRows(null); setFormData(null); refreshScenes(); },
            'data-media-scene-back': true,
          }, tk(t, 'sceneBack')),
          completed
            ? h('span', { style: PS.meta, 'data-media-scene-completed': true }, tk(t, 'sceneCompletedNote'))
            : h('span', { style: PS.meta, 'data-media-scene-step-meta': true },
              // G-2（2026-12-09）：gate 口径人话化——user ⇒ 需你拍板（shot/auto 同改）；
              // 词表外回落原值 gate:<kind>（不造词）。data 锚点不动。
              `${stepIndex + 1}/${curSteps.length} · ${curStep ? curStep.title : '—'} · ${gateKind === 'user' ? tk(t, 'sceneGateNeedYou') : (gateKind === 'shot' ? tk(t, 'sceneGateShotShort') : (gateKind === 'auto' ? tk(t, 'sceneGateAutoShort') : `gate:${gateKind || '?'}`))}`),
          !completed && gateKind === 'user'
            ? h('button', {
              type: 'button', style: btnStyle(true), disabled: busy,
              onClick: () => doAdvance('approved'), 'data-media-scene-approve': true,
            }, tk(t, 'sceneGateApprove'))
            : !completed
              ? h('button', {
                type: 'button', style: btnStyle(false), disabled: busy,
                onClick: () => doAdvance(), 'data-media-scene-advance': true,
              }, tk(t, 'sceneAdvance'))
              : null,
          !completed ? h('span', { style: { display: 'inline-flex', gap: 4, alignItems: 'center' } },
            h('input', {
              type: 'number', min: 0, style: { ...FORM_INPUT_STYLE, width: 90 }, value: costMs,
              // G-2（2026-12-09）：占位改"生成耗 GPU（ms）"人话（旧"开销（gpuMs）"内部口径）。
              placeholder: tk(t, 'sceneCostPlaceholder'), onChange: (e) => setCostMs(e.target.value),
              'data-media-scene-cost': true,
            }),
            h('button', {
              type: 'button', style: PS.btn, disabled: busy, onClick: doCharge, 'data-media-scene-charge': true,
            }, tk(t, 'sceneChargeBtn'))) : null);
      };
      const wizardBody = () => {
        if (!current) return null;
        // steps 空的注册项 ⇒ 整块 P2 note，不渲染假步骤（spec §3.4）。
        // theater 已于 2026-12-09 Q7 拍板转 live 五步链，不再命中此分支；分支保留给未来 planned 类型。
        if (!curReg || curSteps.length === 0) {
          return h('div', { style: PS.section, 'data-media-scene-wizard': true },
            h('div', { style: PS.empty, 'data-media-scene-p2-wizard': current.type }, tk(t, 'scenePlannedNote')));
        }
        const stepId = curStep ? curStep.id : null;
        let body = null;
        if (current.type === 'video-free') {
          if (stepId === 'board') body = boardBody();
          else if (stepId === 'shoot') body = shootBody();
          else body = reviewBody();
        } else if (current.type === 'mv') {
          body = mvStepBody(stepId);
        } else if (current.type === 'music') {
          body = musicStepBody(stepId);
        } else if (current.type === 'theater') {
          // w17-theater（2026-12-09 Q7 拍板 ⇒ live）：五步链体路由（集迭代在体内外层）。
          body = theaterStepBody(stepId);
        } else {
          body = h('div', { style: PS.empty }, tk(t, 'scenePlannedNote'));
        }
        return h('div', { style: PS.section, 'data-media-scene-wizard': true },
          h('div', { style: PS.head },
            h('span', { style: PS.title }, `${curReg.title} · ${String(current.title || '')}`)),
          stepBar(),
          body,
          note ? h('div', {
            style: { fontSize: 11, color: note.ok ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-state-error-primary)' },
            'data-media-scene-note': note.ok ? 'ok' : 'err',
          }, note.text) : null,
          wizardFoot());
      };

      // 返回标准创作按钮（back 由 CreatePanel 注入；任何视图都在场——不留死路）。
      const backBtn = () => (back ? h('button', {
        type: 'button', style: PS.btn, onClick: back, 'data-media-scene-back-std': true,
      }, tk(t, 'createModeStd')) : null);

      // 缝缺席（prop 缺席或 registry+list 双败）⇒ 空态明说原因，不编数据不白屏。
      if (!loadRemote || seamAbsent) {
        return h('div', { style: PS.root, ref: rootRef, 'data-media-scene-studio': true, 'data-media-form-factor': ff },
          h('div', { style: PS.head }, h('span', { style: PS.title }, tk(t, 'sceneStudioTitle')), backBtn()),
          h('div', { style: PS.empty, 'data-media-scene-seam-absent': true },
            tk(t, 'sceneSeamAbsent'),
            error ? `——${error}` : (loadRemote ? '' : `——${tk(t, 'noData')}`)));
      }
      let viewBody = null;
      if (view === 'list') viewBody = listBody();
      else if (view === 'wizard' && current) viewBody = wizardBody();
      else viewBody = homeBody();
      return h('div', { style: PS.root, ref: rootRef, 'data-media-scene-studio': true, 'data-media-form-factor': ff },
        h('div', { style: PS.head }, h('span', { style: PS.title }, tk(t, 'sceneStudioTitle')), backBtn()),
        error ? h('div', {
          style: { fontSize: 11, color: 'var(--dsw-alias-state-error-primary)' }, 'data-media-scene-error': true,
        }, `${tk(t, 'loadFailedLabel')}: ${error}`) : null,
        viewBody);
    }

    function CreatePanel(props) {
      const t = props && props.t;
      const send = props && typeof props.send === 'function' ? props.send : null;
      const loadCaps = props && typeof props.loadCaps === 'function' ? props.loadCaps : null;
      const [kind, setKind] = useState('image');
      const [provider, setProvider] = useState(''); // '' = 自动（按 kind 选注册 provider）
      const [model, setModel] = useState(''); // '' = provider 登记默认；选定 ⇒ providerParams.model（仅声明 'model' 的 provider 显示）
      const [caps, setCaps] = useState(null); // null=未接通 | {capabilities,kinds,providers}
      const [capsError, setCapsError] = useState(null);
      const [prompt, setPrompt] = useState('');
      const [negative, setNegative] = useState('');
      const [variants, setVariants] = useState(1);
      // 批次 C（2026-12-08）：quality/aspect/shots 状态已删（死控件，见上方注释）。
      // P1-1（2026-12-08）：扩字段——构图（durationMs 有消费方，保留）+ seed + providerParams。
      const [durationS, setDurationS] = useState(''); // 构图时长：秒（契约 2026-12-08 改秒）
      const [seed, setSeed] = useState('');
      const [pparams, setPparams] = useState({}); // providerParams 逃生舱（按 declaredParams 动态渲染）
      const [showMorePp, setShowMorePp] = useState(false); // 无默认·不常用参数折叠（2026-12-08 用户要求）
      const [resQuality, setResQuality] = useState('sd'); // 标清/高清档（默认标清=当前推荐值）
      // i2v 参考图（2026-12-08 用户要求纳入 UI）：选图 ⇒ spec.refAssets；
      // 不给分辨率 ⇒ 工具线按参考图实测 dims 原图比例派生（provider resolveAspectDims）。
      const [refAssetId, setRefAssetId] = useState('');
      // 2026-12-10 人性化：video 自定义宽高收进开关（默认藏裸框，用户点「自定义」才出）。
      const [customRes, setCustomRes] = useState(false);
      // r2v 多选（2026-12-09）：i2v/i2i 保持单选（refAssetId），r2v 用本数组（1..maxRefsByMode.r2v，
      // 上限读能力组不手写镜像）。两状态互相独立：切模式保留各自选择、不混带（buildSpec 按模式路由）。
      const [refAssetIds, setRefAssetIds] = useState([]);
      const [refItems, setRefItems] = useState(null); // null=未取/未接通（不装已有清单）
      const [refError, setRefError] = useState(null);
      // 2026-12-09 用户要求"上传后是否成功不知道"：入库成功态显式上屏（绿条＋尺寸＋来源），
      // 与失败红条、入库中灰条三态分明；手动改选后自动让位（条件带 id 比对）。
      const [refIngestOk, setRefIngestOk] = useState(null);
      const [refReload, setRefReload] = useState(0); // 重载键：刷新/入库后 +1（effect 去重靠它）
      const [refIngesting, setRefIngesting] = useState(false);
      const fileRefInputRef = useRef(null);
      const camRefInputRef = useRef(null);
      const refFetchKey = useRef('');
      const [status, setStatus] = useState(null); // null | 'sending' | 'sent' | 'error'
      const [sentCreated, setSentCreated] = useState(false); // sent 是否落入新建的创作会话
      const [error, setError] = useState(null);
      // W5（2026-12-09）：创作 TAB 内子页签——标准创作 | 场景创作（Q3 默认 A：
      // 不加第六页签，五页签回归锚点不动）。scene ⇒ 整块让位给 SceneStudio。
      const [mode, setMode] = useState('std');
      // 测试缝：Node 判据环境 useState 降级为常量（本文件头部 hooks 回退），
      // props.modeOverride 直接指定形态 ⇒ 判据可达 SceneStudio 分支。
      const effMode = (props && (props.modeOverride === 'std' || props.modeOverride === 'scene')) ? props.modeOverride : mode;

      // 挂载即拉能力清单；kind 若不在实况清单里 ⇒ 归到首个可用 kind（不猜、不编）。
      useEffect(() => {
        if (!loadCaps) return;
        Promise.resolve(loadCaps())
          .then((out) => {
            setCaps(out && typeof out === 'object' ? out : null);
            setCapsError(null);
            const ks = out && Array.isArray(out.kinds) ? out.kinds : [];
            if (ks.length) setKind((prev) => (ks.includes(prev) ? prev : ks[0]));
          })
          .catch((e) => {
            setCapsError(e && e.message ? String(e.message) : String(e));
            console.warn('[media-panel] 能力清单获取失败:', e);
          });
      }, [loadCaps]);

      // 参考图清单（i2v/i2i）：挂载拉一次图像资产；重载键 +1（刷新/入库）再拉。
      // 三态诚实：null=加载中；error=上屏原因；空数组=仓库无图像资产（提示上传/拍照）。
      useEffect(() => {
        const loadRefs = props && typeof props.loadRefs === 'function' ? props.loadRefs : null;
        const key = String(refReload);
        if (!loadRefs || refFetchKey.current === key) return;
        refFetchKey.current = key;
        Promise.resolve(loadRefs())
          .then((out) => {
            const items = out && Array.isArray(out.items) ? out.items.filter((it) => it && /^image\//.test(String(it.mime || ''))) : [];
            setRefItems(items);
            setRefError(null);
          })
          .catch((e) => { setRefError(e && e.message ? String(e.message) : String(e)); });
      }, [props && props.loadRefs, refReload]);

      const onRefChange = (v) => {
        // 2026-12-09 r2v：清图＝两侧清空；r2v＝多选切换（上限读能力组 maxRefsByMode.r2v，
        // 满时响亮给原因不静默丢）；其余参考模式＝单选（现语义）。
        if (v === '') { setRefAssetId(''); setRefAssetIds([]); return; }
        if (selMode === 'r2v') {
          setRefAssetIds((prev) => {
            if (prev.includes(v)) return prev.filter((x) => x !== v);
            if (prev.length >= r2vMaxRefs) { setRefError(tk(t, 'createRefMaxHit').replace('{max}', String(r2vMaxRefs))); return prev; }
            return [...prev, v];
          });
          setRefAssetId(''); // r2v 模式下单选残留不留（宫格选中态不跨模式混带）
          return;
        }
        setRefAssetId(v);
        // 选图 ⇒ 切到支持参考图的配方（同源能力组 recipeModes 派生，不手写镜像）；
        // 清图 ⇒ 配方不动（用户可自改）。t 配方带 ref 会被 provider 响亮拒。
        // 2026-12-09 r2v 修：当前模式已需参考图（i2v/i2i/r2v）就不切——否则 r2v 模式下
        // 选图会被自动切回 i2v（refMode 只指 i2v/i2i）。
        if (v && refMode && !['i2v', 'i2i', 'r2v'].includes(selMode)) {
          const hit = kindCaps.find((c) => c && c.recipeModes && Object.values(c.recipeModes).includes(refMode));
          const rid = hit ? Object.keys(hit.recipeModes).find((r) => hit.recipeModes[r] === refMode) : null;
          const cur = typeof pparams.recipeId === 'string' ? pparams.recipeId.trim() : '';
          if (hit && rid && cur !== rid) setPparams({ ...pparams, recipeId: rid });
        }
      };

      // 上传/拍照入库（2026-12-08 用户要求）：FileReader ⇒ base64 ⇒ media_asset{ingest}
      // ⇒ 新资产进仓库清单并选中；入库失败如实上屏，不静默换路。
      // 2026-12-09 拆分：ingestFile(f, source) 直接收 File——APK 照片桥的 drop 路径
      // 与桌面 file input 路径共用同一入库体（桥那边没有 e.target，只有 File）。
      const ingestFile = (f, source) => {
        const mime = /^image\//.test(f.type || '') ? f.type : null;
        if (!mime) { setRefError(tk(t, 'createRefImageOnly').replace('{got}', f.type || '?')); return; }
        const ingest = props && typeof props.ingestRef === 'function' ? props.ingestRef : null;
        if (!ingest) { setRefError(tk(t, 'createRefNoSeam')); return; }
        setRefIngesting(true); setRefError(null);
        const rd = new FileReader();
        rd.onerror = () => { setRefIngesting(false); setRefError(String((rd.error && rd.error.message) || rd.error || 'FileReader 失败')); };
        rd.onload = () => {
          const b64 = String(rd.result || '').split(',')[1] || '';
          Promise.resolve(ingest({ action: 'ingest', bytesBase64: b64, mime, source }))
            .then((out) => {
              setRefIngesting(false);
              const id = out && out.assetId;
              if (!id) { setRefError(String((out && (out.error || out.code)) || 'ingest 没回 assetId')); return; }
              // 2026-12-09 r2v：r2v 模式入库 ⇒ 进多选集合（遵守上限，满时不静默丢）；
              // 其余模式保持单选语义。
              if (selMode === 'r2v') {
                setRefAssetIds((prev) => (prev.includes(id) ? prev : (prev.length >= r2vMaxRefs ? prev : [...prev, id])));
              } else {
                setRefAssetId(id);
              }
              setRefIngestOk({ id, source });
              // 自动切配方（2026-12-09 r2v 修）：当前模式已需参考图（i2v/i2i/r2v）就不切。
              if (refMode && !['i2v', 'i2i', 'r2v'].includes(selMode)) {
                const hit = kindCaps.find((c) => c && c.recipeModes && Object.values(c.recipeModes).includes(refMode));
                const rid = hit ? Object.keys(hit.recipeModes).find((r) => hit.recipeModes[r] === refMode) : null;
                if (rid) setPparams((prev) => ({ ...prev, recipeId: rid }));
              }
              setRefReload((k) => k + 1);
            })
            .catch((err) => { setRefIngesting(false); setRefError(String((err && err.message) || err)); });
        };
        rd.readAsDataURL(f);
      };
      const onRefFile = (e, source) => {
        const f = e.target.files && e.target.files[0];
        e.target.value = '';
        if (!f) return;
        ingestFile(f, source);
      };
      // 2026-12-09 用户要求：APK 内上传/拍照接 DSH-Phone 已有图片桥（与下载劫持同纪律——
      // 页面侧只标记与接收，App 侧负责选图与注入）。App 的 photoBridgeJs（webview_bridges.dart）
      // 把选好的图以合成 drop 事件派发到 document；WebView 无 onShowFileChooser，面板自有
      // file input 是死路（用户实证"上传失败"的根因）。接法：等待期注册 capture 阶段 drop
      // 监听截住这次 drop（preventDefault+stopPropagation ⇒ 图不进输入框附件槽），直接进
      // ingestFile ⇒ 资产库。3 分钟等待上限，超时自动解除防挂死。
      const inAppBridge = typeof window !== 'undefined' && !!(window.__dshPhotoBridge);
      const [armedRef, setArmedRef] = useState(null); // {source} | null
      useEffect(() => {
        if (!armedRef) return undefined;
        const onDrop = (ev) => {
          const files = ev && ev.dataTransfer && ev.dataTransfer.files;
          if (!files || !files.length) return;
          ev.preventDefault();
          ev.stopPropagation();
          const src = armedRef.source;
          setArmedRef(null);
          ingestFile(files[0], src);
        };
        // 2026-12-09 修正：挂 window capture 而非 document——桥的 drop 派发到 document（at-target），
        // document 上的监听按注册序跑（composer 先于本面板注册 ⇒ document capture 截不住它）；
        // window 在传播路径最上游，window capture 先于一切 document 监听 ⇒ stopPropagation 真截得住。
        window.addEventListener('drop', onDrop, true);
        const timer = setTimeout(() => setArmedRef(null), 180000);
        return () => { window.removeEventListener('drop', onDrop, true); clearTimeout(timer); };
      }, [armedRef]);

      const capList = caps && Array.isArray(caps.capabilities) ? caps.capabilities : [];
      const kindOptions = caps && Array.isArray(caps.kinds) && caps.kinds.length ? caps.kinds : CREATE_KINDS_FALLBACK;
      const providerOptions = [...new Set(capList.filter((c) => !kind || c.kind === kind).map((c) => c.provider))];
      const effectiveProvider = providerOptions.includes(provider) ? provider : '';
      // 模型下拉（2026-12-07）：只在生效 provider 声明了 'model' 参数时出现（comfyui
      // 固定配方不声明 ⇒ 不显示，不装样子）；选项＝media_models 登记实况。
      // 能力组（2026-12-08 整体重组）：当前 kind+provider 的**全部**能力（video-gen
      // 跨引擎×模式有多条：h3-t2v/ltx-t2v/ltx-i2v）——模式/配方/参考图可用性全从
      // 这组派生：同源注册表，不手写镜像。
      // auto-provider（''）⇒ 按 kind 取并集（服务端 auto 也按 kind 选；客户端
      // 单 provider 精确匹配在 auto 下会空组 ⇒ i2v 被误显"未落地"，2026-12-08 修）。
      const kindCaps = capList.filter((c) => c && (!kind || c.kind === kind) && (!effectiveProvider || c.provider === effectiveProvider));
      // auto 下的族判定基准：并集首条的 provider（服务端 auto 亦按 kind 选首条同源）。
      const effProv = effectiveProvider || (kindCaps[0] ? kindCaps[0].provider : '');
      const effCap = kindCaps[0] || null;
      const modelSupported = kindCaps.some((c) => Array.isArray(c.declaredParams) && c.declaredParams.includes('model'));
      const modelFeed = caps && Array.isArray(caps.models) ? caps.models : [];
      // 模型下拉按 kind+provider 过滤（用户点名"生图模型下面挂着生视频模型"）：
      // 选项＝能力组声明的 model 标签 ∩ media_models 登记实况；组空 ⇒ 不下拉。
      const capModels = [...new Set(kindCaps.map((c) => c && c.model).filter(Boolean))];
      const modelOptions = [...new Set(modelFeed.map((m) => m && m.model).filter((m) => capModels.includes(m)))];
      // 配方下拉选项＝能力组 recipes 并集（同源注册表；旧服务端无 recipes 字段
      // 才回落单数 recipeId——兼容不猜数）。
      const recipeOptions = [...new Set(kindCaps.flatMap((c) => (
        Array.isArray(c && c.recipes) ? c.recipes : (c && c.recipeId ? [c.recipeId] : [])
      )))].filter(Boolean);
      // 参考图模式可用性：能力组 modes 声明 i2v/i2i 才开放；r2v 自 2026-12-09 起 h3 能力组
      // 有声明（attest m7），ltx 无引擎声明 ⇒ 禁用芯片如实给原因，不装样子。
      const capModes = [...new Set(kindCaps.flatMap((c) => (Array.isArray(c && c.modes) ? c.modes : [])))];
      const refMode = capModes.includes('i2v') ? 'i2v' : (capModes.includes('i2i') ? 'i2i' : null);
      const r2vSupported = capModes.includes('r2v');
      const curCap = kindCaps.find((c) => c && (
        Array.isArray(c.recipes) ? c.recipes.includes(pparams.recipeId) : c.recipeId === pparams.recipeId
      )) || null;
      // r2v 参考图上限（2026-12-09）：读能力组 maxRefsByMode.r2v（单一真相源＝注册表 ⇒ 节点
      // autogrow max），不手写镜像。旧服务端无 maxRefsByMode ⇒ r2vSupported 亦 false（modes 无
      // r2v），本值不会被读到；兜底 1＝退化单选（不编 9）。
      const r2vMaxRefs = (curCap && curCap.maxRefsByMode && curCap.maxRefsByMode.r2v) || 1;
      // 2026-12-09 用户要求：配方 ID 选择与"模式与参考图"本是同一根轴的两个入口
      // （配方＝引擎×模式；有无参考图决定 i 系模式）⇒ 融合为单一两级控件：
      // 一级模式段（能力组 recipeModes 并集派生）→ 二级模式内引擎/配方芯片
      // （标签＝引擎昵称，title＝完整配方 ID）；参考图宫格仅模式需要参考图时显示。
      // 单一真源＝pparams.recipeId：模式段由它派生、点段反选配方，不设第二状态。
      const modeRecipeGroups = {};
      for (const c of kindCaps) {
        if (c && c.recipeModes && typeof c.recipeModes === 'object') {
          for (const [rid, m] of Object.entries(c.recipeModes)) {
            if (!modeRecipeGroups[m]) modeRecipeGroups[m] = [];
            if (!modeRecipeGroups[m].includes(rid)) modeRecipeGroups[m].push(rid);
          }
        } else if (c && Array.isArray(c.recipes) && c.recipes.length) {
          // 旧服务端无 recipeModes：整组配方挂到首个 t 模式下（兼容，不猜数）
          const m0 = (Array.isArray(c.modes) && c.modes[0]) || (kind === 'video' ? 't2v' : 't2i');
          if (!modeRecipeGroups[m0]) modeRecipeGroups[m0] = [];
          for (const rid of c.recipes) if (!modeRecipeGroups[m0].includes(rid)) modeRecipeGroups[m0].push(rid);
        }
      }
      const modeOrder = Object.keys(modeRecipeGroups).sort((a, b) => ((a[0] === 't' ? 0 : 1) - (b[0] === 't' ? 0 : 1)) || a.localeCompare(b));
      const engineOfRecipe = (rid) => {
        if (/minimax/i.test(rid)) return 'MiniMax H3';
        if (/ltx/i.test(rid)) return 'LTX 2.5';
        if (/qwen/i.test(rid)) return 'Qwen-Image';
        const seg = String(rid).split('.').filter((s) => s && !/^(fl2va|distilled|nvfp4|turbo|i2v|t2v|i2i|t2i|r2v)$/i.test(s));
        return seg[1] || seg[0] || String(rid);
      };
      const curRecipe = typeof pparams.recipeId === 'string' ? pparams.recipeId.trim() : '';
      const selMode = (() => {
        if (kind === 'svg') return 'i2svg'; // 2026-12-11 SVG：无配方、单 i2svg 模式（源图＝重绘对象），不走视频配方驱动路
        for (const m of modeOrder) if ((modeRecipeGroups[m] || []).includes(curRecipe)) return m;
        return modeOrder[0] || (kind === 'video' ? 't2v' : 't2i');
      })();
      const modeNeedsRef = kind === 'svg' ? true : ['i2v', 'i2i', 'r2v'].includes(selMode); // 2026-12-11 SVG：源图恒需（i2svg）
      // 宫格选中态按模式读（2026-12-09 r2v）：r2v＝多选集合、其余＝单选。空态判定两侧都盖。
      const tileSel = (id) => (selMode === 'r2v' ? refAssetIds.includes(id) : refAssetId === id);
      const tileNoneSel = refAssetId === '' && refAssetIds.length === 0;
      const pickMode = (m) => {
        const rids = modeRecipeGroups[m] || [];
        if (!rids.length) return;
        let next = '';
        if (rids.includes(curRecipe)) next = curRecipe;
        else {
          const curEng = curRecipe ? engineOfRecipe(curRecipe) : '';
          next = rids.find((r) => engineOfRecipe(r) === curEng) || rids[0];
        }
        setPparams((prev) => ({ ...prev, recipeId: next }));
      };
      // P1-1：providerParams 动态参数键（剔除 'model'——已有专用模型下拉，避免重复入口）。
      // 批次 B（2026-12-08）：分辨率键（width/height/preset）也摘出通用网格——
      // 进专用分辨率区块（用户点名的"最基础选择"不再埋没）。
      const allParamKeys = [...new Set(kindCaps.flatMap((c) => (Array.isArray(c.declaredParams) ? c.declaredParams : [])))].filter((k) => k !== 'model');
      // 2026-12-08 用户实证：prompt/negative 已有专用控件（主提示词框/负面提示框），
      // 网格再暴露＝"两个提示词"重复入口 ⇒ 剔除。
      const pparamKeys = allParamKeys.filter((k) => !CREATE_RES_KEYS.has(k) && k !== 'prompt' && k !== 'negative');
      const resKeys = allParamKeys.filter((k) => CREATE_RES_KEYS.has(k));
      // 批次 B：预设档位下拉只在 provider 声明 'preset' 且是 comfyui（镜像档位
      // CREATE_COMFY_PRESETS 的唯一合法来源）时出现；其他 provider 声明 preset
      // 也不猜档位词表（只出 width/height 显式输入）。
      const resPresetSupported = resKeys.includes('preset') && effProv === 'comfyui';
      // 批次 F2：video 引擎默认（model 前缀映射 minimax-h3→h3 / ltx→ltx；provider.mjs:44-45
      // 模型名）。引擎不明（auto 多候选/未选 model）⇒ 不预填，占位符如实显两引擎缺省。
      const videoEngineDefaults = kind === 'video'
        ? (CREATE_VIDEO_ENGINE_DEFAULTS.find((e) => model && String(model).toLowerCase().startsWith(e.prefix)) || null)
        : null;
      // video 默认值直读服务端 capability（配方同源，含 seed 从图读；2026-12-08 用户要求：
      // 不要留空，默认是多少就呈现多少）。解析序：recipeId > 引擎前缀 > 服务端回落引擎（h3，
      // resolveRecipe 兜底）。服务端缺席（旧版本）⇒ undefined，回落下方镜像。
      const vidCaps = capList.filter((c) => c && (c.kind === 'video' || (Array.isArray(c.kind) && c.kind.includes('video'))));
      const videoDefaultsFor = (k) => {
        const rid = typeof pparams.recipeId === 'string' ? pparams.recipeId.trim() : '';
        if (rid) {
          const hit = vidCaps.find((c) => c.recipeDefaults && c.recipeDefaults[rid] && c.recipeDefaults[rid][k] != null);
          if (hit) return String(hit.recipeDefaults[rid][k]);
        }
        const eng = videoEngineDefaults && videoEngineDefaults.engine;
        const cap = vidCaps.find((c) => c.engine === (eng || 'h3')) || vidCaps.find((c) => c.engine === 'h3') || vidCaps[0];
        if (!cap || !cap.defaults || cap.defaults[k] == null) return undefined;
        return String(cap.defaults[k]);
      };
      // 批次 F 修订（2026-12-08 用户截图实证）：默认值改**渲染期直读**，不用 useEffect
      // 预填——浏览器 React 的 effect 在 paint 之后才跑，首屏渲染看到的是空框（Node
      // 判据环境 setPparams 是 no-op 降级 client.js:52，把这个时序差完全掩盖了——
      // 判据绿≠浏览器首屏对，如实承认）。渲染期直读无时序问题：
      // pparams[k] 空 ⇒ 显示默认值；用户改动优先；用户清空（''）⇒ 显空＝后端缺省
      // （提交侧 buildProviderParams 空值不下发 ⇒ 服务端缺省＝所显默认，所见即所得）。
      const ppDefault = (k) => {
        if (effProv === 'comfyui' && kind === 'image' && k === 'preset') return CREATE_COMFY_PRESETS[0];
        // video 默认值直读服务端 capability（配方同源，含 seed 从图读）：解析序
        // recipeId > 引擎前缀 > 服务端回落引擎（h3，resolveRecipe 的兜底）。服务端缺席（旧）才回落镜像。
        if (createProviderFamily(effProv) === 'video') {
          const v = videoDefaultsFor(k);
          if (v != null) return v;
        }
        if (k === 'length') {
          const rid = typeof pparams.recipeId === 'string' ? pparams.recipeId.trim() : '';
          if (rid && CREATE_VIDEO_RECIPE_LENGTH[rid] != null) return CREATE_VIDEO_RECIPE_LENGTH[rid];
          if (videoEngineDefaults && videoEngineDefaults.length != null) return videoEngineDefaults.length;
          return undefined; // 引擎/配方都不明 ⇒ 不预填（与 steps/宽高同纪律）
        }
        if (videoEngineDefaults && (k === 'width' || k === 'height' || k === 'steps')) return videoEngineDefaults[k];
        const d = createDefaultsFor(effProv);
        return d && d[k] != null ? String(d[k]) : undefined;
      };
      // 2026-12-08 用户要求：空着没默认又不常用的折叠进"更多参数"；选择项（引擎/配方 ID/
      // preset）虽无默认值但是必需入口 ⇒ 常显。
      const PP_ALWAYS_KEYS = new Set(['engine', 'recipeId', 'preset']);
      // 2026-12-09 融合：recipeId 不再进通用参数网格（上移"模式与配方"段控件），此处过滤。
      const ppPrimaryKeys = pparamKeys.filter((k) => k !== 'recipeId' && (PP_ALWAYS_KEYS.has(k) || ppDefault(k) != null));
      const ppMoreKeys = pparamKeys.filter((k) => k !== 'recipeId' && !ppPrimaryKeys.includes(k));
      // 清晰度档解析：家族 + 引擎（video 引擎不明回落 h3，与 resolveRecipe 兜底同序）。
      const resFamily = createProviderFamily(effProv);
      const resEngine = resFamily === 'video' ? ((videoEngineDefaults && videoEngineDefaults.engine) || 'h3') : null;
      const resTiers = resFamily === 'comfyui'
        ? RES_TIER_TABLE.comfyui
        : resFamily === 'video' ? (RES_TIER_TABLE.video[resEngine] || RES_TIER_TABLE.video.ltx) : null;
      const applyResTier = (q) => {
        setResQuality(q);
        if (!resTiers || !resTiers[q]) return;
        setPparams((prev) => ({ ...prev, width: String(resTiers[q][0]), height: String(resTiers[q][1]) }));
      };
      // 生效档位（comfyui 图像默认 512-fast）：档位在场时宽高显"跟随预设档位"，
      // 不显可能矛盾的默认像素（档位真消费宽高——recipe.mjs presets）。
      const effResPreset = resPresetSupported ? (pparams.preset ?? ppDefault('preset') ?? '') : '';

      const fieldStyle = { display: 'flex', flexDirection: 'column', gap: 4 };
      const labelStyle = { fontSize: 11, color: 'var(--dsw-alias-label-secondary)' };
      const inputStyle = FORM_INPUT_STYLE;   // 批次 E：去重
      const selectStyle = { ...inputStyle, cursor: 'pointer' };
      const textareaStyle = { ...inputStyle, minHeight: 60, resize: 'vertical', fontFamily: 'inherit' };
      // pp 旋钮单字段渲染（常显/折叠两组共用；2026-12-08 折叠改造从内联 map 抽出）。
      const ppField = (k) => h('div', { key: k, style: fieldStyle },
        h('label', { style: labelStyle }, ppLabel(k, t)),
        // 配方 ID 改下拉（2026-12-08 整体重组）：选项＝当前 kind+provider 能力组的
        // recipeId（同源注册表），选项标签带 modes——不再让用户手打配方字符串。
        k === 'recipeId' && recipeOptions.length
          ? h('select', {
            style: selectStyle, value: pparams.recipeId ?? ppDefault(k) ?? '',
            onChange: (e) => setPparams((prev) => ({ ...prev, recipeId: e.target.value })),
            'data-media-create-pparam': k,
          },
            h('option', { value: '' }, tk(t, 'createAuto')),
            recipeOptions.map((r) => {
              const c = kindCaps.find((x) => x && x.recipeModes && x.recipeModes[r]);
              return h('option', { key: r, value: r }, `${r} [${(c && c.recipeModes[r]) || '?'}]`);
            }))
          : h('input', {
          type: CREATE_NUMERIC_PARAMS.has(k) || CREATE_FLOAT_PARAMS.has(k) ? 'number' : 'text',
          // 批次 F 修订：value 渲染期直读默认（ppDefault），不再依赖 effect 预填
          style: inputStyle, value: pparams[k] ?? ppDefault(k) ?? '',
          // 占位符＝用户清空后的回落语义（"默认 8"比裸空框诚实）
          placeholder: ppDefault(k) != null ? tk(t, 'defaultPlaceholder').replace('{v}', String(ppDefault(k))) : '',
          onChange: (e) => setPparams((prev) => ({ ...prev, [k]: e.target.value })),
          'data-media-create-pparam': k,
        }),
        // 批次 E：路径类参数注明"需填路径"
        String(k).includes('path') ? h('span', { style: PS.meta }, tk(t, 'createPathHint')) : null);

      // P1-1（2026-12-08）：构图块——只放当前 kind 真正有意义的键。
      // 批次 C（2026-12-08）：aspect/shots 已移除（无消费方的死控件）；durationMs
      // 保留（video-gen 真消费：provider.mjs 缺省时长未定档 ⇒ 必须显式给）。
      // 值域与 normalizeSpec 对齐（durationMs 0..600000 整数）。
      const buildComposition = () => {
        if (kind !== 'video') return null;
        const c = {};
        const d = Number(durationS);
        if (Number.isFinite(d) && d >= 0 && d <= 600) c.durationS = d; // 秒、可小数（与 normalizeSpec 值域对齐）
        return Object.keys(c).length ? c : null;
      };

      // providerParams：模型下拉的 model + 动态参数 + 分辨率键（数值白名单转 int，
      // 其余按字符串；空值一律不下发）。未声明的键到不了这里（UI 只渲染 declaredParams），
      // 但即便误填也会被 normalizeSpec 响亮拒——不静默。
      const buildProviderParams = () => {
        const pp = {};
        if (modelSupported && model) pp.model = model;
        for (const k of allParamKeys) {
          const raw = pparams[k];
          if (raw === undefined || raw === null || String(raw).trim() === '') continue;
          if (CREATE_NUMERIC_PARAMS.has(k)) {
            const n = parseInt(raw, 10);
            if (Number.isInteger(n)) pp[k] = n; // 非整数输入 ⇒ 不下发（不猜）
          } else if (CREATE_FLOAT_PARAMS.has(k)) {
            // 批次 F：浮点参数走 Number() 保小数（原 parseInt 截断 bug 修复；
            // 非有限数不下发——不猜纪律不变）。
            const f = Number(raw);
            if (Number.isFinite(f)) pp[k] = f;
          } else {
            pp[k] = String(raw);
          }
        }
        return Object.keys(pp).length ? pp : null;
      };

      const buildSpec = () => {
        const spec = { kind, prompt: prompt.trim() };
        // 选定模型/动态参数 ⇒ providerParams 逃生舱（仅声明的键；工具线对账 declaredParams）。
        const pp = buildProviderParams();
        if (pp) spec.providerParams = pp;
        if (negative.trim()) spec.negative = negative.trim();
        // 参考图挂接（2026-12-08 i2v / 2026-12-09 r2v）：r2v＝多选集合（1..上限，主体参考，
        // <Picture i> 约定在提示文案）；i2v/i2i＝单选（现语义，判据 m1_ui 钉死本行字面形态）。
        // t 系模式不挂参考图（旧选择残留不偷带进 spec）。
        if (modeNeedsRef) {
          if (selMode === 'r2v') {
            if (refAssetIds.length) spec.refAssets = refAssetIds.map((id) => ({ assetId: id, role: 'img2img' }));
          } else if (refAssetId) {
            spec.refAssets = [{ assetId: refAssetId, role: 'img2img' }];
          }
        }
        const comp = buildComposition();
        if (comp) spec.composition = comp;
        const render = {};
        const v = parseInt(variants, 10);
        if (v >= 1 && v <= 8) render.variants = v;
        // 批次 C（2026-12-08）：render.quality 不再下发（死控件：无 provider 消费）。
        // seed：重试保真的锁定字段（0 是合法值，空串才跳过）。
        const sd = parseInt(seed, 10);
        if (seed !== '' && Number.isInteger(sd) && sd >= 0) render.seed = sd;
        if (Object.keys(render).length) spec.render = render;
        // 同参重试幂等键（clientRequestId）：内容哈希派生，同参重发不重复扣配额。
        // 留空即可——工具线缺省时按内容哈希兜底（idemKeyOf）。
        return spec;
      };

      // 批次 D（2026-12-08）：提交前预估（镜像 tools/index.mjs estimateOf 语义）——
      // wallMs：cap.vramProfile.wallMs 在场优先，否则 kind 缺省节拍 × 变体数；
      // peakMiB：cap.vramProfile.peakMiB，缺席 ⇒ null（面板显"未观测"，不猜数）。
      const estimateInfo = (() => {
        const prof = effCap && effCap.vramProfile && typeof effCap.vramProfile === 'object' ? effCap.vramProfile : null;
        const wallBase = prof && Number.isFinite(prof.wallMs) && prof.wallMs > 0
          ? prof.wallMs
          : (Object.prototype.hasOwnProperty.call(ESTIMATE_KIND_DEFAULT_MS, kind) ? ESTIMATE_KIND_DEFAULT_MS[kind] : ESTIMATE_DEFAULT_WALL_MS);
        const vn = Math.max(1, Math.min(8, parseInt(variants, 10) || 1));
        const peak = prof && Number.isFinite(prof.peakMiB) && prof.peakMiB > 0 ? prof.peakMiB : null;
        return { wallMs: wallBase * vn, peakMiB: peak };
      })();

      // P1-1：provider 是 media_generate 的**顶层**参数（definitions.mjs:219），不是 spec 的键
      // （SPEC_KEYS 不含 provider，塞进 spec 会被 normalizeSpec 判 BAD_SPEC"未知字段"——
      // 2026-12-08 修复的存量 bug：旧版把 provider 写进 spec.provider，面板选具体后端必炸）。
      const buildPayload = () => {
        const spec = buildSpec();
        const payload = { spec };
        if (effectiveProvider) payload.provider = effectiveProvider;
        return payload;
      };

      const buildInstruction = () => {
        const payload = buildPayload();
        // 构建明确的 media_generate 调用指令，让 agent 直接解析执行。
        // 格式：工具名 + JSON 参数（agent 能可靠识别）。provider 在顶层、与 spec 平级。
        return `请调用 media_generate 工具，参数：${JSON.stringify(payload, null, 0)}`;
      };

      const handleSubmit = () => {
        const trimmed = prompt.trim();
        // 批次 E（2026-12-08）：i18n 泄漏修复——硬编码中文进 DICT（en/zh 对称）。
        // 2026-12-11 SVG：prompt 可选（留空＝纯矢量化触发词 "SVG:"，schema 填默认）⇒ 跳过空 prompt 校验；
        // 但源图恒需（i2svg 语义，svg-gen compile 对 refAssets[0] 硬要求）。
        if (!trimmed && kind !== 'svg') { setError(tk(t, 'createPromptEmpty')); setStatus('error'); return; }
        if (kind === 'svg' && !refAssetId) { setError(tk(t, 'createSvgNeedSource')); setStatus('error'); return; }
        if (!send) { setError(tk(t, 'createNoSession')); setStatus('error'); return; }
        setStatus('sending');
        setError(null);
        const text = buildInstruction();
        // send 可能同步抛（主区域惰性解析失败 ⇒ 如实原因上屏），先入 promise 链再调。
        // 主区域 send 返回 {sessionId, created}（近期会话全被占 ⇒ 新建专属会话）
        // ⇒ sent 提示如实区分"本会话"与"新创作会话"。
        Promise.resolve().then(() => send(text))
          .then((r) => { setSentCreated(!!(r && r.created)); setStatus('sent'); })
          .catch((e) => {
            const reason = e && e.message ? String(e.message) : String(e);
            console.warn('[media-panel] 创作发送失败:', e);
            setError(reason);
            setStatus('error');
          });
      };

      // 场景创作形态：标准表单整块让位（spec §2/§3.2）。back ⇒ 切回标准创作。
      if (effMode === 'scene') return h(SceneStudio, { ...props, back: () => setMode('std') });
      // 分段控件（锚点 data-media-create-mode="std|scene"；表单内既有
      // data-media-create-mode=m 是模式段控件，值域不冲突、共存不撞锚）。
      const segBtn = (m, labelKey) => h('button', {
        type: 'button',
        style: {
          ...PS.btn, borderRadius: 0, border: 'none', padding: '6px 14px',
          background: effMode === m ? 'var(--dsw-alias-state-business-primary)' : 'var(--dsw-alias-bg-layer-1)',
          color: effMode === m ? 'var(--dsw-alias-bg-layer-0)' : 'var(--dsw-alias-label-secondary)',
          fontWeight: effMode === m ? 600 : 400,
        },
        onClick: () => setMode(m), 'data-media-create-mode': m,
      }, tk(t, labelKey));
      return h('div', { style: PS.root, 'data-media-panel': 'create' },
        h('div', { style: PS.head }, h('span', { style: PS.title }, tk(t, 'createTitle'))),
        h('div', { style: { display: 'inline-flex', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 8, overflow: 'hidden', width: 'fit-content' }, 'data-media-create-submode': true },
          segBtn('std', 'createModeStd'), segBtn('scene', 'createModeScene')),
        // G-3（2026-12-09 lead 差距清单）：表单顶部示例提示一行（提交/确认卡/队列跟踪
        // 语义已有下方 createHint 说明行——不重复，只补"怎么填"的示例）。
        h('div', { style: PS.meta, 'data-media-create-example-hint': true }, tk(t, 'createExampleHint')),
        h('div', { style: PS.meta }, tk(t, 'createHint')),
        // 类型（注册表驱动：kinds 来自已注册 provider 的能力实况）
        h('div', { style: fieldStyle },
          h('label', { style: labelStyle }, tk(t, 'createKind')),
          h('select', {
            style: selectStyle, value: kind, 'data-media-create-kind': true,
            // 换类型 ⇒ 清空 kind 专属构图值与 providerParams（declaredParams 随 kind/provider 变，
            // 旧值对新后端可能是未声明键 ⇒ 会被 BAD_SPEC 拒；清掉比留着撞墙干净）。
            onChange: (e) => { setKind(e.target.value); setDurationS(''); setPparams({}); setResQuality('sd'); },
          },
            kindOptions.map((k) => h('option', { key: k, value: k }, k)))),
        // Provider（按 kind 过滤；'' = 自动按 kind 选，不写死后端）
        h('div', { style: fieldStyle },
          h('label', { style: labelStyle }, tk(t, 'createProvider')),
          h('select', {
            style: selectStyle, value: effectiveProvider, 'data-media-create-provider': true,
            // 换后端 ⇒ 清空模型与动态参数（declaredParams 不同后端不同，防未声明键）。
            onChange: (e) => { setProvider(e.target.value); setModel(''); setPparams({}); setResQuality('sd'); },
          },
            h('option', { value: '' }, tk(t, 'createAuto')),
            providerOptions.map((p) => h('option', { key: p, value: p, ...labelAttrs(PROVIDER_LABEL, p) }, PROVIDER_LABEL[p] || p)))),
        // 模型（仅 provider 声明 'model' 参数时出现；选项＝media_models 登记实况）
        modelSupported
          ? h('div', { style: fieldStyle },
            h('label', { style: labelStyle }, tk(t, 'createModel')),
            h('select', { style: selectStyle, value: model, onChange: (e) => setModel(e.target.value), 'data-media-create-model': true },
              h('option', { value: '' }, tk(t, 'createModelAuto')),
              modelOptions.map((m) => h('option', { key: m, value: m, ...labelAttrs(MODEL_LABEL, m) }, MODEL_LABEL[m] || m))))
          : null,
        // P1-1：providerParams 动态参数（按生效 provider 的 declaredParams 渲染；数值白名单
        // → number 输入并转 int，其余按字符串。空值不下发；未声明键到不了这里）。
        pparamKeys.length
          ? h('div', { style: PS.section },
            h('div', { style: PS.sectionTitle }, tk(t, 'createParamsTitle')),
            h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 8 } },
              ppPrimaryKeys.map((k) => ppField(k)),
              showMorePp ? ppMoreKeys.map((k) => ppField(k)) : null),
            ppMoreKeys.length
              ? h('div', { style: { marginTop: 6 } },
                h('button', {
                  type: 'button',
                  style: { ...CHIP_STYLE, background: 'transparent' },
                  onClick: () => setShowMorePp((v) => !v),
                  'data-media-create-pparam-more': true,
                  // G-2（2026-12-09）：计数并入 DICT 文案（{n} 占位）；收起态走词表
                  // （旧版硬编码中文"收起"＝批次 E i18n 泄漏同款，一并收编）。
                }, (showMorePp ? `▾ ${tk(t, 'ppLessToggle')}` : `▸ ${tk(t, 'ppMoreToggle').replace('{n}', String(ppMoreKeys.length))}`)))
              : null)
          : null,
        // 2026-12-11 SVG：温度分档提示（插画 temp 0 循环是真坑，紧跟参数网格）。
        kind === 'svg' && pparamKeys.includes('temperature')
          ? h('div', { style: { ...PS.meta, marginTop: -4 }, 'data-media-create-svg-temp-hint': true }, tk(t, 'createSvgTempHint'))
          : null,
        // 批次 B（2026-12-08）：分辨率专用区块（用户点名的"最基础选择"）。
        // 数据源＝生效 provider 的 declaredParams 里的 width/height/preset（不猜）：
        // · preset 下拉只在 comfyui 声明 'preset' 时出现（档位词表镜像 recipe.mjs）；
        // · width/height 显式输入优先于档位（provider 编译序 pp > render > preset）；
        // · 生效后端一个分辨率键都没声明 ⇒ 如实说"未开放"，不装样子。
        // 值仍走 providerParams 逃生舱（buildProviderParams 对账 allParamKeys）。
        // 2026-12-10 用户反馈「怎么选择分辨率，并没有」：video 在 provider=auto（引擎未选）时
        // effProv=null ⇒ 旧门控整块隐藏分辨率 ⇒ 改为 video 恒显（引擎不明显 auto-hint＋两引擎默认占位）。
        resKeys.length || kind === 'image' || kind === 'video'
          ? h('div', { style: PS.section, 'data-media-create-resolution': effProv || 'auto' },
            h('div', { style: PS.sectionTitle }, tk(t, 'createResTitle')),
            // 2026-12-10 人性化（用户「把分辨率和配方结合好来」）：video 分辨率跟配方/模式走——
            // 配方行明示 t2v/i2v/r2v；比例行首键＝跟随参考图（有图默认）；比例芯片＝精确比例档；
            // 裸宽高框收进「自定义」开关；r2v 给 match/max 尺寸档；冲突显式警告。image 路径不动。
            kind === 'video' ? (() => {
              const selId = selMode === 'r2v' ? (refAssetIds[0] || '') : refAssetId;
              const it = selId ? (refItems || []).find((x) => x.assetId === selId) : null;
              const w = pparams.width, hgt = pparams.height;
              const explicit = w != null && w !== '' && hgt != null && hgt !== '';
              const ew = explicit ? Number(w) : 0, eh = explicit ? Number(hgt) : 0;
              const mode = selMode === 'r2v' ? 'r2v' : (it ? 'i2v' : 't2v');
              const eng = videoEngineDefaults && videoEngineDefaults.engine;
              const chipOn = (c) => explicit && String(w) === c.width && String(hgt) === c.height;
              const refRatio = it && it.width && it.height ? (it.width / it.height) : 0;
              const conflict = explicit && it && refRatio > 0 && eh > 0 && (Math.abs((ew / eh) - refRatio) / refRatio) > 0.02;
              return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
                h('div', { style: PS.meta, 'data-media-create-res-recipe': true },
                  eng ? tk(t, 'resRecipeLine').replace('{e}', String(eng)).replace('{m}', mode) : tk(t, 'resRecipeAuto')),
                h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
                  h('span', { style: PS.meta }, tk(t, 'resRatioLabel')),
                  it ? h('button', {
                    type: 'button', style: !explicit ? CHIP_STYLE_ON : CHIP_STYLE,
                    'data-media-create-res-follow': true,
                    onClick: () => setPparams((prev) => { const { width, height, ...rest } = prev; return rest; }),
                  }, tk(t, 'resFollowChip').replace('{w}', String(it.width)).replace('{h}', String(it.height))) : null,
                  CREATE_RES_CHIPS.map((c) => h('button', {
                    key: c.dict, type: 'button', style: chipOn(c) ? CHIP_STYLE_ON : CHIP_STYLE,
                    'data-media-create-res-chip': c.dict,
                    onClick: () => setPparams((prev) => ({ ...prev, width: c.width, height: c.height })),
                  }, tk(t, c.dict))),
                  h('button', {
                    type: 'button', style: customRes ? CHIP_STYLE_ON : CHIP_STYLE,
                    'data-media-create-res-custom': true,
                    onClick: () => setCustomRes(!customRes),
                  }, tk(t, 'resCustomChip'))),
                customRes ? h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
                  h('input', { type: 'number', min: 1, style: inputStyle, value: String(w ?? ''), placeholder: '512',
                    onChange: (e) => setPparams((prev) => ({ ...prev, width: e.target.value })), 'data-media-create-res-width': true }),
                  h('span', { style: PS.meta }, '×'),
                  h('input', { type: 'number', min: 1, style: inputStyle, value: String(hgt ?? ''), placeholder: '512',
                    onChange: (e) => setPparams((prev) => ({ ...prev, height: e.target.value })), 'data-media-create-res-height': true }),
                  h('span', { style: PS.meta }, tk(t, 'resStep32Hint'))) : null,
                mode === 'i2v' && !explicit
                  ? h('div', { style: PS.meta, 'data-media-create-res-derived': true }, tk(t, 'resI2vFollow'))
                  : null,
                mode === 'i2v' && explicit && conflict
                  ? h('div', { style: { ...PS.meta, color: 'var(--dsw-alias-state-warn-primary)' }, 'data-media-create-res-conflict': true }, tk(t, 'resConflictWarn'))
                  : null,
                mode === 'r2v' ? h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
                  h('button', { type: 'button', style: (pparams.refImageSize ?? 'match') === 'match' ? CHIP_STYLE_ON : CHIP_STYLE,
                    'data-media-create-res-refsize': 'match',
                    onClick: () => setPparams((prev) => ({ ...prev, refImageSize: 'match' })) }, tk(t, 'resR2vMatch')),
                  h('button', { type: 'button', style: pparams.refImageSize === 'max' ? CHIP_STYLE_ON : CHIP_STYLE,
                    'data-media-create-res-refsize': 'max',
                    onClick: () => setPparams((prev) => ({ ...prev, refImageSize: 'max' })) }, tk(t, 'resR2vMax'))) : null,
                mode === 't2v' && videoEngineDefaults && !explicit
                  ? h('div', { style: PS.meta },
                      tk(t, 'resT2vDefault').replace('{w}', String(videoEngineDefaults.width)).replace('{h}', String(videoEngineDefaults.height)))
                  : null,
                !explicit && !it
                  ? h('div', { style: PS.meta, 'data-media-create-res-auto-hint': true }, tk(t, 'videoResAutoHint'))
                  : null);
            })() : null,
            kind !== 'video' ? h('div', { style: { display: 'contents' } },
            // 参考图在场 ⇒ 分辨率默认走原图比例派生（提交时服务端算）；显式宽×高最优先。
            // 2026-12-09 r2v：派生源按模式读——r2v＝首张（provider resolveAspectDims 取
            // refs[0]，同口径），其余＝refAssetId。
            (() => {
              const selId = selMode === 'r2v' ? (refAssetIds[0] || '') : refAssetId;
              const it = selId ? (refItems || []).find((x) => x.assetId === selId) : null;
              if (!it) return null;
              // 2026-12-10 人性化（用户问「选过分辨率再选图会是什么结果」）：赢家恒显式——
              // 无显式 ⇒ 显「跟随参考图比例」；有显式 ⇒ 显「你的分辨率优先」；比例冲突 ⇒
              // 警告＋一键「跟随参考图比例」（清 width/height 回派生路）。旧版恒显参考图
              // 尺寸暗示派生、显式在场却不变提示＝所显≠所生效，不人性。
              const w = pparams.width, hgt = pparams.height;
              const explicit = w != null && w !== '' && hgt != null && hgt !== '';
              const ew = explicit ? Number(w) : 0, eh = explicit ? Number(hgt) : 0;
              const conflict = explicit && eh > 0 && (Math.abs((ew / eh) - (it.width / it.height)) / (it.width / it.height)) > 0.02;
              return h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }, 'data-media-create-res-derived': true },
                explicit
                  ? h('span', { style: conflict ? { ...PS.meta, color: 'var(--dsw-alias-state-warn-primary)' } : PS.meta },
                      tk(t, 'resDerivedExplicit').replace('{w}', String(ew)).replace('{h}', String(eh)))
                  : h('span', { style: PS.meta },
                      tk(t, 'resDerivedFollow').replace('{w}', String(it.width)).replace('{h}', String(it.height))),
                conflict
                  ? h('span', { style: { ...PS.meta, color: 'var(--dsw-alias-state-warn-primary)' } }, tk(t, 'resConflictWarn'))
                  : null,
                conflict
                  ? h('button', {
                      type: 'button', style: PS.btn,
                      'data-media-create-res-follow-ref': true,
                      onClick: () => setPparams((prev) => { const { width, height, ...rest } = prev; return rest; }),
                    }, tk(t, 'resFollowRef'))
                  : null);
            })(),
            (resKeys.length || kind === 'video')
              ? h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 8 } },
                resPresetSupported
                  ? h('div', { style: fieldStyle },
                    h('label', { style: labelStyle }, tk(t, 'createResPreset')),
                    h('select', {
                      // 批次 F 修订：comfyui 图像默认预选 512-fast（渲染期直读）
                      style: selectStyle, value: pparams.preset ?? ppDefault('preset') ?? '',
                      onChange: (e) => setPparams((prev) => ({ ...prev, preset: e.target.value })),
                      'data-media-create-res-preset': true,
                    },
                      h('option', { value: '' }, tk(t, 'createResCustom')),
                      CREATE_COMFY_PRESETS.map((p) => h('option', { key: p, value: p }, p))))
                  : null,
                (resKeys.includes('width') || kind === 'video')
                  ? h('div', { style: fieldStyle },
                    h('label', { style: labelStyle }, tk(t, 'createWidth')),
                    h('input', {
                      // 批次 F 修订：value 渲染期直读默认；**显式宽×高最优先**（2026-12-08
                      // 标清/高清档写入显式值；其次档位选中时显"跟随预设档位"——显默认 512
                      // 会"所显≠所生效"）。
                      type: 'number', min: 1, style: inputStyle,
                      value: pparams.width != null && pparams.width !== '' ? String(pparams.width) : (effResPreset && resPresetSupported ? '' : (ppDefault('width') ?? '')),
                      placeholder: pparams.width != null && pparams.width !== '' ? '' : (effResPreset && resPresetSupported ? tk(t, 'resFollowPreset') : (ppDefault('width') != null ? String(ppDefault('width')) : '512')),
                      onChange: (e) => setPparams((prev) => ({ ...prev, width: e.target.value })),
                      'data-media-create-res-width': true,
                    }))
                  : null,
                (resKeys.includes('height') || kind === 'video')
                  ? h('div', { style: fieldStyle },
                    h('label', { style: labelStyle }, tk(t, 'createHeight')),
                    h('input', {
                      type: 'number', min: 1, style: inputStyle,
                      value: pparams.height != null && pparams.height !== '' ? String(pparams.height) : (effResPreset && resPresetSupported ? '' : (ppDefault('height') ?? '')),
                      placeholder: pparams.height != null && pparams.height !== '' ? '' : (effResPreset && resPresetSupported ? tk(t, 'resFollowPreset') : (ppDefault('height') != null ? String(ppDefault('height')) : '512')),
                      onChange: (e) => setPparams((prev) => ({ ...prev, height: e.target.value })),
                      'data-media-create-res-height': true,
                    }))
                  : null,
                // 2026-12-08 用户要求：标清/高清档选择，放在分辨率设置值右侧；默认标清。
                resTiers
                  ? h('div', { style: fieldStyle },
                    h('label', { style: labelStyle }, tk(t, 'resQualityLabel')),
                    h('div', { style: { display: 'flex', gap: 6 } },
                      h('button', { type: 'button', style: resQuality === 'sd' ? CHIP_STYLE_ON : CHIP_STYLE, onClick: () => applyResTier('sd'), 'data-media-create-res-quality': 'sd' }, tk(t, 'resQualitySd')),
                      h('button', { type: 'button', style: resQuality === 'hd' ? CHIP_STYLE_ON : CHIP_STYLE, onClick: () => applyResTier('hd'), 'data-media-create-res-quality': 'hd' }, tk(t, 'resQualityHd'))))
                  : null,
                // 批次 F3：常用尺寸 chips——只写 provider 真消费键（pp.width/height；
                // comfyui/video 声明；与 preset 档位并存，编译序 pp > preset 不冲突）。
                // **video 不给 preset 档位**（服务端形状错配 provider.mjs:323-328，如实）。
                // 批次 F 修订：chips 改比例语义档（dict 键），渲染读 c.dict 不读 c.label。
                ((kind === 'image' || kind === 'video') && resKeys.includes('width') && resKeys.includes('height'))
                  || kind === 'video'
                  ? h('div', { style: { gridColumn: '1 / -1', display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
                    h('span', { style: PS.meta }, tk(t, 'resChipsLabel')),
                    CREATE_RES_CHIPS.map((c) => h('button', {
                      key: c.dict, type: 'button',
                      style: String(pparams.width ?? '') === c.width && String(pparams.height ?? '') === c.height ? CHIP_STYLE_ON : CHIP_STYLE,
                      'data-media-create-res-chip': c.dict,
                      onClick: () => setPparams((prev) => ({ ...prev, width: c.width, height: c.height })),
                    }, tk(t, c.dict))))
                  : null,
                // 批次 F5：video 宽高 step-32 提示（grid.mjs:28 分辨率网格）；
                // 引擎不明的 video 如实显两引擎默认（不猜）。
                kind === 'video' ? h('div', { style: { ...PS.meta, gridColumn: '1 / -1' } }, tk(t, 'resStep32Hint')) : null,
                kind === 'video' && !videoEngineDefaults
                  ? h('div', { style: { ...PS.meta, gridColumn: '1 / -1' }, 'data-media-create-res-auto-hint': true }, tk(t, 'videoResAutoHint'))
                  : null,
                h('div', { style: { ...PS.meta, gridColumn: '1 / -1' } }, tk(t, 'createResPresetHint')))
              : h('div', { style: PS.meta },
                // 批次 F3：cloud 家族分辨率走 pp.size（'1024x576' 服务端默认，
                // cloud-provider.mjs:169）——给常用档 chip；width/height 键确实没有。
                allParamKeys.includes('size')
                  ? h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
                    h('span', { style: PS.meta }, tk(t, 'resChipsLabel')),
                    h('button', {
                      type: 'button', style: String(pparams.size ?? '') === '1024x576' ? CHIP_STYLE_ON : CHIP_STYLE,
                      'data-media-create-res-chip': '1024x576',
                      onClick: () => setPparams((prev) => ({ ...prev, size: '1024x576' })),
                    }, '1024×576'))
                  : h('span', { 'data-media-create-res-unsupported': true }, tk(t, 'createResUnsupported'))))
            : null,
            )
          : null,
        // 能力接通状态：未接通/空注册表如实说，不装样子。
        capsError
          ? h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-status-error, #e55)' }, 'data-media-create-caps-error': true }, `${tk(t, 'createCapsFailed')}: ${capsError}`)
          : caps && kindOptions.length && !caps.kinds.length
            ? h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)' }, 'data-media-create-caps-empty': true }, tk(t, 'createNoCaps'))
            : !loadCaps
              ? h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)' }, 'data-media-create-caps-offline': true }, tk(t, 'createCapsOffline'))
              : null,
        // Prompt（批次 E：字数计数——长提示词用户需要 feedback；空时不显计数噪声）
        h('div', { style: fieldStyle },
          h('label', { style: labelStyle }, tk(t, 'createPrompt')),
          h('textarea', { style: textareaStyle, value: prompt, placeholder: kind === 'svg' ? tk(t, 'createSvgPromptHint') : '…', onChange: (e) => setPrompt(e.target.value), 'data-media-create-prompt': true }),
          prompt.length ? h('span', { style: PS.meta, 'data-media-create-prompt-count': true }, tk(t, 'promptCount').replace('{n}', String(prompt.length))) : null),
        // 负面提示（批次 E：注明用途——单行输入用户不知道它是干什么的）
        // 2026-12-11 SVG：Unlimited-SVG 重绘无负面提示通道 ⇒ svg 隐藏（image/video 回归锚点不受影响）。
        kind !== 'svg' ? h('div', { style: fieldStyle },
          h('label', { style: labelStyle }, tk(t, 'createNegative')),
          h('input', { type: 'text', style: inputStyle, value: negative, onChange: (e) => setNegative(e.target.value), 'data-media-create-negative': true }),
          h('span', { style: PS.meta }, tk(t, 'createNegativeHint'))) : null,
        // 模式与参考图（2026-12-08 整体重组）：模式＝f(kind, 参考图, 配方) 派生，
        // 不是独立手选控件；参考图来源＝仓库选择/上传/拍照，可重置可重载；
        // 加载中/错误/空仓三态诚实分显，不拿"加载中"冒充一切。
        h('div', { style: PS.section, 'data-media-create-mode': true },
          h('div', { style: PS.sectionTitle }, tk(t, 'createModeTitle')),
          // 一级：模式段（2026-12-09 融合控件）。真源＝配方：段由配方派生、点段反选配方。
          h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }, 'data-media-create-mode-seg': true },
            modeOrder.map((m) => h('button', { key: m, type: 'button', title: m, style: { ...PS.btn, background: selMode === m ? 'var(--dsw-alias-state-business-primary)' : undefined, color: selMode === m ? 'var(--dsw-alias-bg-layer-0)' : undefined, fontWeight: selMode === m ? 600 : 400 }, onClick: () => pickMode(m), 'data-media-create-mode': m }, t[`mode_${m}`] || m))),
          // 二级：模式内引擎/配方芯片（标签＝引擎昵称，完整 ID 在 title）。
          h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginTop: 6 }, 'data-media-create-recipe-seg': true },
            (modeRecipeGroups[selMode] || []).map((rid) => h('button', { key: rid, type: 'button', title: rid, style: { ...PS.btn, background: curRecipe === rid ? 'var(--dsw-alias-state-business-primary)' : undefined, color: curRecipe === rid ? 'var(--dsw-alias-bg-layer-0)' : undefined, fontWeight: curRecipe === rid ? 600 : 400 }, onClick: () => setPparams((prev) => ({ ...prev, recipeId: rid })), 'data-media-create-recipe': rid }, engineOfRecipe(rid)))),
            refMode ? null : (kind === 'svg' ? null : h('span', { style: PS.meta }, tk(t, 'createRefUnsupported'))), // 2026-12-11 SVG：源图＝重绘对象，"无参考图配方"提示不适用
            r2vSupported ? null : (kind === 'svg' ? null : h('span', { style: PS.meta }, tk(t, 'createR2vUnsupported'))), // 同上：r2v 提示对 svg 不适用
          // 参考图宫格仅"模式需要参考图"时显示（t 系模式隐藏整块，状态行给换模式提示）。
          h('div', { style: { ...fieldStyle, display: modeNeedsRef ? undefined : 'none' }, 'data-media-create-ref': true },
            h('label', { style: labelStyle }, tk(t, 'createRefLabel')),
            h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
              // 2026-12-09 用户要求：参考图选择从下拉框（只有截断哈希文件名，"不知道
              // 选择的是什么"）换成**缩略图宫格**——每格真图预览＋尺寸标签，选中态粗
              // 边框一眼可辨；首格＝"不用参考图"。判据未钉死 select（regression 无引用），
              // 替换安全；objectUrl 缺失的格退化为"无预览"文字格，不编图。
              h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }, 'data-media-create-ref-grid': true },
                h('button', { type: 'button', style: { ...PS.btn, minWidth: 76, height: 76, padding: 4, fontSize: 11, border: tileNoneSel ? '2px solid var(--dsw-alias-state-business-primary)' : '1px solid var(--dsw-alias-border-l1)' }, onClick: () => onRefChange(''), 'data-media-create-ref-none': true },
                  refItems === null ? tk(t, 'loadingLabel') : tk(t, 'createRefNone')),
                ...(refItems || []).map((it) => h('button', { key: it.assetId, type: 'button', title: String(it.assetId), style: { ...PS.btn, padding: 4, width: 88, height: 76, display: 'inline-flex', flexDirection: 'column', gap: 2, alignItems: 'center', justifyContent: 'center', border: tileSel(it.assetId) ? '2px solid var(--dsw-alias-state-business-primary)' : '1px solid var(--dsw-alias-border-l1)' }, onClick: () => onRefChange(it.assetId), 'data-media-create-ref-tile': it.assetId },
                  it.objectUrl
                    ? h('img', { src: it.objectUrl, alt: `${it.width || '?'}×${it.height || '?'}`, loading: 'lazy', style: { width: 72, height: 50, objectFit: 'contain', borderRadius: 4 } })
                    : h('span', { style: { fontSize: 10, opacity: 0.7 } }, tk(t, 'noPreview')),
                  h('span', { style: { fontSize: 10, lineHeight: 1.2 } }, `${it.width || '?'}×${it.height || '?'}`)))),
              // 2026-12-09：双端一键直选——APK（有 flutter 桥）走 onMediaPickRequest 选图桥
              // （App 开系统选图器，图直接入库；旧 APK 无 handler ⇒ 超时落回 armed 等待路径）；
              // PC（无桥）走原 file input。不再"多一步"。
              h('button', { type: 'button', style: PS.btn, disabled: refIngesting, onClick: () => {
                if (inAppBridge) {
                  mediaPickRequest('upload').then(
                    (f) => ingestFile(f, 'upload'),
                    () => setArmedRef({ source: 'upload' }),
                  );
                  return;
                }
                fileRefInputRef.current && fileRefInputRef.current.click();
              }, 'data-media-create-ref-upload': true }, tk(t, 'createRefUpload')),
              h('button', { type: 'button', style: PS.btn, disabled: refIngesting, onClick: () => {
                if (inAppBridge) {
                  mediaPickRequest('camera').then(
                    (f) => ingestFile(f, 'camera'),
                    () => setArmedRef({ source: 'camera' }),
                  );
                  return;
                }
                camRefInputRef.current && camRefInputRef.current.click();
              }, 'data-media-create-ref-camera': true }, tk(t, 'createRefCamera')),
              armedRef ? h('span', { style: { display: 'inline-flex', gap: 6, alignItems: 'center', fontSize: 11, color: 'var(--dsw-alias-state-business-primary)' }, 'data-media-create-ref-armed': true },
                tk(t, 'createRefAppArmed'),
                h('button', { type: 'button', style: PS.btn, onClick: () => setArmedRef(null), 'data-media-create-ref-armed-cancel': true }, tk(t, 'createRefAppCancel'))) : null,
              h('button', { type: 'button', style: PS.btn, disabled: !refAssetId && !refAssetIds.length, onClick: () => { setRefAssetId(''); setRefAssetIds([]); }, 'data-media-create-ref-reset': true }, tk(t, 'createRefReset')),
              h('button', { type: 'button', style: PS.btn, onClick: () => setRefReload((k) => k + 1), 'data-media-create-ref-refresh': true }, tk(t, 'createRefRefresh')),
              h('input', { ref: (el) => { fileRefInputRef.current = el; }, type: 'file', accept: 'image/*', style: { display: 'none' }, onChange: (e) => onRefFile(e, 'upload') }),
              h('input', { ref: (el) => { camRefInputRef.current = el; }, type: 'file', accept: 'image/*', capture: 'environment', style: { display: 'none' }, onChange: (e) => onRefFile(e, 'camera') })),
            refError
              ? h('span', { style: { fontSize: 11, color: 'var(--dsw-alias-state-error-primary)' }, 'data-media-create-ref-error': true }, refError)
              : !modeNeedsRef
                ? h('span', { style: PS.meta }, tk(t, 'createRefModeHint'))
                : refIngesting
                ? h('span', { style: PS.meta }, tk(t, 'createRefIngesting'))
                : (() => {
                    // 2026-12-09 r2v：状态行按模式读"当前选中图"——r2v＝首张（派生源，与 provider
                    // resolveAspectDims 取 refs[0] 同口径）＋计数；i2v/i2i＝现语义。r2v 空选 ⇒
                    // 给多选＋<Picture i> 约定提示（createRefR2vHint），不装样子。
                    const selId = selMode === 'r2v' ? (refAssetIds[0] || '') : refAssetId;
                    const it = selId ? (refItems || []).find((x) => x.assetId === selId) : null;
                    const okIt = refIngestOk ? (refItems || []).find((x) => x.assetId === refIngestOk.id) : null;
                    const okHit = refIngestOk && (selMode === 'r2v' ? refAssetIds.includes(refIngestOk.id) : refIngestOk.id === refAssetId);
                    if (okHit && okIt) return h('span', { style: { fontSize: 11, fontWeight: 600, color: 'var(--dsw-alias-state-success-primary)' }, 'data-media-create-ref-ok': true },
                      tk(t, 'createRefIngested')
                        .replace('{w}', String(okIt.width ?? '?'))
                        .replace('{h}', String(okIt.height ?? '?'))
                        .replace('{src}', tk(t, refIngestOk.source === 'camera' ? 'createRefCamera' : 'createRefUpload')));
                    if (selMode === 'r2v' && refAssetIds.length) return h('span', { style: PS.meta },
                      tk(t, 'createRefMultiSelected').replace('{n}', String(refAssetIds.length)).replace('{max}', String(r2vMaxRefs))
                        + (it ? ' ' + tk(t, 'createRefDerived').replace('{w}', String(it.width)).replace('{h}', String(it.height)) : ''));
                    if (it) return h('span', { style: PS.meta }, tk(t, 'createRefDerived').replace('{w}', String(it.width)).replace('{h}', String(it.height)));
                    return refItems === null
                      ? h('span', { style: PS.meta }, tk(t, 'loadingLabel'))
                      : h('span', { style: PS.meta }, tk(t, selMode === 'r2v' ? 'createRefR2vHint' : (kind === 'svg' ? 'createSvgRefHint' : 'createRefHint')))})())),
        // P1-1：构图（仅 video 出形）。批次 C：aspect/shots 死控件已移除——
        // durationMs 是唯一有 provider 消费的构图键（video-gen 缺省时长未定档 ⇒ 必需）。
        kind === 'video'
          ? h('div', { style: PS.section },
            h('div', { style: PS.sectionTitle }, tk(t, 'createCompositionTitle')),
            h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 8 } },
              h('div', { style: fieldStyle },
                h('label', { style: labelStyle }, tk(t, 'createDuration')),
                h('input', { type: 'number', min: 0, max: 600, step: 'any', style: inputStyle, value: durationS, placeholder: 's', onChange: (e) => setDurationS(e.target.value), 'data-media-create-duration': true }),
                // 批次 F3：时长快捷 chips（秒 → composition.durationMs 毫秒；video-gen
                // 真消费：provider.mjs:282-286 帧数换算——**无默认时长，必给其一**）。
                h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
                  h('span', { style: PS.meta }, tk(t, 'durChipsLabel')),
                  CREATE_DUR_CHIPS_VIDEO.map((s) => h('button', {
                    key: s, type: 'button', style: durationS === String(Number(s)) ? CHIP_STYLE_ON : CHIP_STYLE,
                    'data-media-create-dur-chip': s,
                    onClick: () => setDurationS(String(Number(s))),
                  }, `${s}s`)))),
              // 批次 F3：fps 快捷 chips（写 pp.fps——provider.mjs:284-285 numParam(pp.fps,24)
              // 真消费；缺省 24 已由预填/占位符显式化）。仅引擎声明 fps 时出现。
              allParamKeys.includes('fps')
                ? h('div', { style: fieldStyle },
                  h('label', { style: labelStyle }, tk(t, 'fpsChipsLabel')),
                  h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
                    CREATE_FPS_CHIPS.map((f) => h('button', {
                      key: f, type: 'button', style: String(pparams.fps ?? '24') === f ? CHIP_STYLE_ON : CHIP_STYLE,
                      'data-media-create-fps-chip': f,
                      onClick: () => setPparams((prev) => ({ ...prev, fps: f })),
                    }, f))))
                : null),
            // 批次 F3：帧数当量实时显示（纯展示——服务端按帧网格吸附 h3 n%17+5 / ltx step8，
            // grid.mjs:24-26，注明不猜精确值）。
            h('div', { style: PS.meta, 'data-media-create-frames': true },
              (() => {
                const d = Number(durationS);
                if (!Number.isFinite(d) || d <= 0) return tk(t, 'createDuration');
                const fps = Number(pparams.fps) > 0 ? Number(pparams.fps) : 24;
                const n = Math.round(d * fps); // 秒 × fps = 帧（契约秒化后直接乘）
                return tk(t, 'framesNote').replace('{n}', String(n)).replace('{fps}', String(fps));
              })()))
          : null,
        // 批次 F3：music 快捷档位——时长（pp.duration_s 真消费，music/provider.mjs:260）
        // 与人声语言（:264 缺省 'en'）。仅引擎声明该键时出现（不猜）。
        kind === 'music' && (allParamKeys.includes('duration_s') || allParamKeys.includes('vocal_language'))
          ? h('div', { style: PS.section },
            h('div', { style: PS.sectionTitle }, tk(t, 'musicChipsTitle')),
            h('div', { style: { display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' } },
              allParamKeys.includes('duration_s')
                ? h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
                  h('span', { style: PS.meta }, tk(t, 'durChipsLabel')),
                  CREATE_MUSIC_DUR_CHIPS.map((s) => h('button', {
                    key: s, type: 'button', style: String(pparams.duration_s ?? '') === s ? CHIP_STYLE_ON : CHIP_STYLE,
                    'data-media-create-dur-chip': s,
                    onClick: () => setPparams((prev) => ({ ...prev, duration_s: s })),
                  }, `${s}s`)))
                : null,
              allParamKeys.includes('vocal_language')
                ? h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
                  h('span', { style: PS.meta }, tk(t, 'vocalChipsLabel')),
                  CREATE_VOCAL_CHIPS.map((v) => h('button', {
                    key: v, type: 'button', style: String(pparams.vocal_language ?? 'en') === v ? CHIP_STYLE_ON : CHIP_STYLE,
                    'data-media-create-vocal-chip': v,
                    onClick: () => setPparams((prev) => ({ ...prev, vocal_language: v })),
                  }, v)))
                : null))
          : null,
        // 变体数（批次 C：质量下拉已移除——render.quality 无 provider 消费）
        // 2026-12-11 SVG：maxVariants=1（单图重绘）⇒ svg 隐藏（buildSpec 仍按默认下 render.variants=1）。
        kind !== 'svg' ? h('div', { style: fieldStyle },
          h('label', { style: labelStyle }, tk(t, 'createVariants')),
          h('input', { type: 'number', min: 1, max: 8, style: inputStyle, value: variants, onChange: (e) => setVariants(e.target.value), 'data-media-create-variants': true })) : null,
        // P1-1：seed（重试保真的锁定字段——同 seed 重跑可复现；0 是合法值，空串才跳过）。
        // 批次 E：注明各后端语义差异（用户不知道 seed 留空会发生什么）。
        // 2026-12-11 SVG：Unlimited-SVG 走 /v1/chat/completions（无 seed 消费通道）⇒ svg 隐藏。
        kind !== 'svg' ? h('div', { style: fieldStyle },
          h('label', { style: labelStyle }, tk(t, 'createSeed')),
          // 批次 F3：随机 dice——一键生成随机种子（留空＝内容哈希派生语义不变，seedHint 已注明）。
          h('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
            h('input', { type: 'number', min: 0, style: inputStyle, value: seed, placeholder: '—', onChange: (e) => setSeed(e.target.value), 'data-media-create-seed': true }),
            h('button', {
              type: 'button', style: CHIP_STYLE, 'data-media-create-seed-random': true,
              onClick: () => setSeed(String(Math.floor(Math.random() * 2 ** 31))),
            }, tk(t, 'seedRandom'))),
          h('span', { style: PS.meta }, tk(t, 'seedHint'))) : null,
        // 提交按钮 + 批次 D 预估 + 状态（成功绿/失败红视觉区分）
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
          h('button', {
            type: 'button', style: { ...PS.btn, opacity: status === 'sending' ? 0.6 : 1 },
            disabled: status === 'sending',
            onClick: handleSubmit, 'data-media-create-submit': true,
          }, status === 'sending' ? tk(t, 'createSubmitting') : tk(t, 'createSubmit')),
          h('span', { style: PS.meta, 'data-media-create-estimate': true },
            `${tk(t, 'estLabel')}: ${tk(t, 'estWall').replace('{v}', humanDuration(estimateInfo.wallMs))} · ${tk(t, 'estVram').replace('{v}', estimateInfo.peakMiB != null ? `${estimateInfo.peakMiB} MiB` : tk(t, 'estUnobserved'))}`),
          status === 'sent' ? h('span', { style: { fontSize: 11, color: 'var(--dsw-alias-state-success-primary)' } }, tk(t, sentCreated ? 'createSentCreated' : 'createSent')) : null,
          status === 'error' && error ? h('span', { style: { fontSize: 11, color: 'var(--dsw-alias-state-error-primary)' } }, `${tk(t, 'createSendFailed')}: ${error}`) : null));
    }

    // ── 页签 body 总入口（sidebar.right.pane.tab 的 Component）──────────────
    // props.data 由 inject 工厂闭包提供（取数在 apply 世界；面板组件是纯渲染）。
    // 有状态外壳（2026-12-06 面板数据缝修复）：生产路径 inject 只给 load 句柄，
    // 本层挂载即拉取、数据到达后 setData 触发重渲染；刷新按钮同走 doLoad。
    // 混合初始化：验收判据直接喂 props.data ⇒ 初值用之（不拉取、不改判据语义）；
    // Studio 页（sections 路径）喂 data+refresh ⇒ 初值用之、refresh 让位外层。
    function MediaTabBody(props) {
      const panel = props && props.panel;
      const t = props && props.t;
      const initial = props && props.data != null ? props.data : null;
      const [data, setData] = useState(initial);
      const [error, setError] = useState(null);
      const loadRef = useRef(null);
      const doLoad = useCallback(() => {
        const load = loadRef.current;
        if (typeof load !== 'function') return;
        Promise.resolve(load())
          .then((out) => { setData(out && typeof out === 'object' ? out : null); setError(null); })
          .catch((e) => {
            const reason = e && e.message ? String(e.message) : String(e);
            console.warn(`[media-panel] 页签 ${panel} 取数失败:`, e);
            setError(reason);
          });
      }, []);
      useEffect(() => {
        loadRef.current = props && typeof props.load === 'function' ? props.load : null;
        doLoad();
      }, [panel, doLoad]);
      // P1-4（2026-12-08）：近实时静默轮询——queue/services 页签按服务端下发的
      // poll.panelMs（Host tools/index.mjs job list 随附；读不到兜底 PANEL_MS、
      // 下限 MIN_PANEL_MS）定时重拉 doLoad；页面隐藏（isPageHidden）跳过本轮，
      // 不跟后台标签页抢 Host。静默＝不碰 error 态以外的 UI：刷新失败保留旧数据
      // 与旧错误（下一次 tick 再试），不像首拉那样把面板打成错误页。
      const pollMs = clampMs(data && data.poll && data.poll.panelMs, PANEL_MS, MIN_PANEL_MS);
      const pollable = panel === TAB_QUEUE || panel === TAB_SERVICES;
      useEffect(() => {
        if (!pollable) return undefined;
        const timer = setInterval(() => {
          if (isPageHidden()) return;
          const load = loadRef.current;
          if (typeof load !== 'function') return;
          Promise.resolve(load())
            .then((out) => { setData(out && typeof out === 'object' ? out : null); })
            .catch(() => { /* 静默：轮询失败保留旧数据，下轮再试 */ });
        }, pollMs);
        return () => clearInterval(timer);
      }, [pollable, pollMs]);
      // 失败可见（2026-12-06）：取数抛错且无数据 ⇒ 面板直接渲染原因文本，
      // 用户看一眼面板即可转述，无需 F12。成功路径与判据路径不受影响。
      // 批次 E（2026-12-08）：i18n 泄漏修复——硬编码中文进 DICT（en/zh 对称）。
      const panelTitleKey = panel === TAB_QUEUE ? 'queueTitle' : panel === TAB_ASSETS ? 'assetsTitle' : panel === TAB_SERVICES ? 'servicesTitle' : 'modelsTitle';
      if (data == null && error) {
        return h('div', { style: PS.root, 'data-media-error': panel || '' },
          h('div', { style: PS.title }, tk(t, panelTitleKey)),
          h('div', { style: PS.empty }, `${tk(t, 'loadFailedLabel')}: ${error}`));
      }
      // 批次 E（2026-12-08）：加载态与空态分离——有 load 句柄且数据未到 ⇒ "加载中…"
      // （旧版 noData 兼作加载+空两义，用户分不清"还没到"还是"真没有"）。
      // 判据路径不受影响：直接喂 data 的渲染初值即数据，不进这分支。
      // create 页签除外：它是表单不是数据面板（inject 的 load 只是能力预热）。
      if (panel !== TAB_CREATE && data == null && !error && typeof (props && props.load) === 'function') {
        return h('div', { style: PS.root, 'data-media-loading': panel || '' },
          h('div', { style: PS.title }, tk(t, panelTitleKey)),
          h('div', { style: PS.empty }, tk(t, 'loadingLabel')));
      }
      const refreshFn = props && typeof props.refresh === 'function' ? props.refresh : doLoad;
      const merged = { ...props, data, refresh: refreshFn };
      // 创作页签（P0）：无数据加载，直接渲染表单（send 由 inject 工厂提供）
      if (panel === TAB_CREATE) return h(CreatePanel, merged);
      if (panel === TAB_QUEUE) return h(QueuePanel, merged);
      if (panel === TAB_ASSETS) return h(AssetPanel, merged);
      if (panel === TAB_SERVICES) return h(ServicesPanel, merged);
      if (panel === TAB_MODELS) return h(ModelsPanel, merged);
      // 未知页签：不猜内容，出"未知"占位（不编数据）
      return h('div', { style: PS.root }, h('div', { style: PS.empty }, unknownLabel(t)));
    }

    // ── 页签 title（sidebar.right.pane.tab.title 的 Component，chip 文本）───
    function MediaTabTitle(props) {
      const t = props && props.t;
      const panel = props && props.panel;
      const key = panel === TAB_CREATE ? 'createTitle'
        : panel === TAB_QUEUE ? 'queueTitle'
        : panel === TAB_ASSETS ? 'assetsTitle'
        : panel === TAB_SERVICES ? 'servicesTitle'
        : 'modelsTitle';
      return h('span', { 'data-media-tab-title': panel || '' }, tk(t, key));
    }

    // ── Settings 页（settings.section 的 Component；三页：provider/fleet/quota）
    // provider：功能 B（2026-12-07）升级为**可编辑**——provider/模型/凭据三段 CRUD，
    // 数据走 config remote 方法（media_config 域真值源），保存即写域＋当场重注册（免重启）。
    // 凭据只报"已配置/未配置"，密钥本体永不回显（进 ctx.credentials 宿主密钥库）。
    // fleet：成员清单与可达性（src/fleet/ 的 Host 面）；
    // quota：配额快照（src/core/quota.mjs 的 projection 字段；只用物理量词表
    // gpuMs/vramMs/vramPeakMiB/queueWaitMs 及 quota 快照原字段，无计费语言）。
    // 数据缺失逐字段"未知"，不编数。
    const cfgInputStyle = FORM_INPUT_STYLE;   // 批次 E：去重（原逐字复制收敛到 FORM_INPUT_STYLE）
    const cfgFieldStyle = { display: 'flex', flexDirection: 'column', gap: 3 };
    const cfgLabelStyle = { fontSize: 11, color: 'var(--dsw-alias-label-secondary)' };

    /** 一行 CRUD 动作按钮（保存/删除），带 busy 态。 */
    function cfgActionBtn(t, label, onClick, { danger = false, busy = false } = {}) {
      return h('button', {
        type: 'button',
        style: { ...PS.btn, opacity: busy ? 0.6 : 1, color: danger ? 'var(--dsw-alias-status-error, #e55)' : undefined },
        disabled: busy, onClick, 'data-media-cfg-action': true,
      }, busy ? '…' : label);
    }

    /** provider 表单（新增；编辑＝预填后再保存）。 */
    function ProviderForm({ t, editing, catalog, onSubmit, onCancel }) {
      // 2026-12-11「开箱可配置」：类型目录驱动。内置类型（Host providerTypes）选完即
      // 自动填 spec/baseUrl/model/name——用户不再手抄内部模块路径；「自定义（高级）」
      // 是开发逃出口（手填 spec 接目录外后端）。目录缺席（catalog=null/空）⇒ 直接
      // 落自定义模式，表单形状与旧版一致（降级不装）。
      const CUSTOM = 'custom';
      const types = catalog && Array.isArray(catalog.providerTypes) ? catalog.providerTypes.filter((x) => x && x.id && x.spec) : [];
      const knownModels = catalog && Array.isArray(catalog.knownModels) ? catalog.knownModels.filter((m) => m && m.model && m.sha256) : [];
      const initialType = (() => {
        if (editing) {
          const hit = types.find((x) => x.spec === editing.spec);
          return hit ? hit.id : (editing.spec ? CUSTOM : (types.length ? types[0].id : CUSTOM));
        }
        return types.length ? types[0].id : CUSTOM;
      })();
      const initType = types.find((x) => x.id === initialType) ?? null;
      const [typeId, setTypeId] = useState(initialType);
      const [name, setName] = useState(editing?.name ?? (initType ? String(initType.id ?? '') : ''));
      const [spec, setSpec] = useState(editing?.spec ?? (initType ? String(initType.spec ?? '') : ''));
      const [baseUrl, setBaseUrl] = useState(editing?.opts?.baseUrl ?? (initType ? String(initType.baseUrlDefault ?? '') : ''));
      const [model, setModel] = useState(editing?.opts?.model ?? (initType ? String(initType.modelDefault ?? '') : ''));
      // launch（2026-12-07）：command 在场 ⇒ mode=managed ⇒ supervisor 可起停。
      // readyProbe 的 path/expect 是 fleet 台账的硬形状（path 必须 / 开头、expect
      // 必须 json.<字段路径>），缺席给缺省（fleet READY_PROBE_DEFAULT 同款）。
      const [cmd, setCmd] = useState(editing?.opts?.launch?.command ?? '');
      const [probePath, setProbePath] = useState(editing?.opts?.launch?.readyProbe?.path ?? '/');
      const [probeExpect, setProbeExpect] = useState(editing?.opts?.launch?.readyProbe?.expect ?? 'json.status');
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState(null);
      const custom = typeId === CUSTOM;
      const curType = custom ? null : (types.find((x) => x.id === typeId) ?? null);
      // 切类型：spec 必随类型；baseUrl/model 只在「空 or 还是上一个类型的默认值」时
      //  cascades 到新默认——用户手填过的值不被覆盖（防误改丢输入）。
      const pickType = (id) => {
        const prev = curType;
        setTypeId(id);
        const ty = id === CUSTOM ? null : (types.find((x) => x.id === id) ?? null);
        if (!ty) return;
        setSpec(String(ty.spec ?? ''));
        const curBase = baseUrl.trim();
        if (!curBase || (prev && curBase === String(prev.baseUrlDefault ?? ''))) setBaseUrl(String(ty.baseUrlDefault ?? ''));
        const curModel = model.trim();
        if (!curModel || (prev && curModel === String(prev.modelDefault ?? ''))) setModel(String(ty.modelDefault ?? ''));
        if (!name.trim()) setName(String(ty.id ?? ''));
      };
      // 当前类型的已知权重（chips 数据源）；点 chip ⇒ 填模型名（sha/许可由 Host
      // saveProvider 按目录自动登记，见 index.mjs modelAutoRegistered）。
      const knownForType = curType && Array.isArray(curType.knownModels)
        ? knownModels.filter((m) => curType.knownModels.includes(m.model))
        : [];
      const modelIsKnown = !!(curType && model.trim() && Array.isArray(curType.knownModels) && curType.knownModels.includes(model.trim()));
      const submit = () => {
        setBusy(true); setError(null);
        const opts = {};
        if (baseUrl.trim()) opts.baseUrl = baseUrl.trim();
        if (model.trim()) opts.model = model.trim();
        if (cmd.trim()) {
          opts.launch = {
            command: cmd.trim(),
            readyProbe: { path: probePath.trim() || '/', expect: probeExpect.trim() || 'json.status', timeoutMs: 60_000 },
          };
        }
        Promise.resolve(onSubmit({ name: name.trim(), spec: spec.trim(), opts }))
          .then(() => setBusy(false))
          .catch((e) => { setBusy(false); setError(e && e.message ? String(e.message) : String(e)); });
      };
      return h('div', { style: PS.row, 'data-media-cfg-provider-form': true },
        h('div', { style: cfgFieldStyle }, h('label', { style: cfgLabelStyle }, tk(t, 'cfgType')),
          h('select', { style: { ...cfgInputStyle, cursor: 'pointer' }, value: typeId, onChange: (e) => pickType(e.target.value), 'data-media-cfg-type': true },
            types.map((ty) => h('option', { key: ty.id, value: ty.id }, typeLabel(t, ty.id))),
            h('option', { key: CUSTOM, value: CUSTOM }, tk(t, 'cfgTypeCustom')))),
        h('div', { style: cfgFieldStyle }, h('label', { style: cfgLabelStyle }, tk(t, 'cfgName')),
          h('input', { type: 'text', style: cfgInputStyle, value: name, onChange: (e) => setName(e.target.value), disabled: !!editing, 'data-media-cfg-name': true })),
        h('div', { style: cfgFieldStyle }, h('label', { style: cfgLabelStyle }, tk(t, 'cfgSpec')),
          custom
            ? h('input', { type: 'text', style: cfgInputStyle, value: spec, onChange: (e) => setSpec(e.target.value), placeholder: '@local/dsh-media-core/providers/music/provider', 'data-media-cfg-spec': true })
            : h('div', { style: { ...cfgInputStyle, opacity: 0.75, wordBreak: 'break-all' }, 'data-media-cfg-spec': true }, spec || '(empty)'),
          custom ? null : h('div', { style: { fontSize: 11, opacity: 0.75, marginTop: 2 } }, tk(t, 'cfgTypeHint'))),
        h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 } },
          h('div', { style: cfgFieldStyle }, h('label', { style: cfgLabelStyle }, tk(t, 'cfgBaseUrl')),
            h('input', { type: 'text', style: cfgInputStyle, value: baseUrl, onChange: (e) => setBaseUrl(e.target.value), placeholder: 'http://127.0.0.1:8900', 'data-media-cfg-baseurl': true })),
          h('div', { style: cfgFieldStyle }, h('label', { style: cfgLabelStyle }, tk(t, 'cfgModel')),
            h('input', { type: 'text', style: cfgInputStyle, value: model, onChange: (e) => setModel(e.target.value), 'data-media-cfg-model': true }))),
        knownForType.length
          ? h('div', { style: cfgFieldStyle },
            h('div', { style: { fontSize: 11, opacity: 0.8, marginBottom: 2 } }, tk(t, 'cfgModelKnown')),
            h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
              knownForType.map((m) => cfgActionBtn(t, m.model, () => setModel(m.model)))))
          : null,
        modelIsKnown ? h('div', { style: { fontSize: 11, opacity: 0.75, marginTop: -4 } }, tk(t, 'cfgAutoModelNote')) : null,
        // launch（可起停服务）：command 在场 ⇒ managed；缺席 ⇒ external（只连已有端点）。
        h('div', { style: cfgFieldStyle }, h('label', { style: cfgLabelStyle }, tk(t, 'cfgLaunchCmd')),
          h('input', { type: 'text', style: cfgInputStyle, value: cmd, onChange: (e) => setCmd(e.target.value), placeholder: '/usr/bin/llama-server -m …（留空＝只连已有端点）', 'data-media-cfg-launch-cmd': true })),
        cmd.trim()
          ? h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 } },
            h('div', { style: cfgFieldStyle }, h('label', { style: cfgLabelStyle }, tk(t, 'cfgProbePath')),
              h('input', { type: 'text', style: cfgInputStyle, value: probePath, onChange: (e) => setProbePath(e.target.value), placeholder: '/health', 'data-media-cfg-probe-path': true })),
            h('div', { style: cfgFieldStyle }, h('label', { style: cfgLabelStyle }, tk(t, 'cfgProbeExpect')),
              h('input', { type: 'text', style: cfgInputStyle, value: probeExpect, onChange: (e) => setProbeExpect(e.target.value), placeholder: 'json.status', 'data-media-cfg-probe-expect': true })))
          : null,
        h('div', { style: { display: 'flex', gap: 8, alignItems: 'center' } },
          cfgActionBtn(t, tk(t, 'cfgSave'), submit, { busy }),
          cfgActionBtn(t, tk(t, 'cfgCancel'), onCancel),
          error ? h('span', { style: { fontSize: 11, color: 'var(--dsw-alias-status-error, #e55)' } }, `${tk(t, 'cfgSaveFailed')}: ${error}`) : null));
    }

    /** 模型登记表单。2026-12-11「开箱可配置」：已知权重目录 chips——点一下把
     *  模型名/sha256/bytes/许可一次填入（事实与出处来自目录注记，与部署者手填同源）。 */
    function ModelForm({ t, catalog, onSubmit, onCancel }) {
      const knownModels = catalog && Array.isArray(catalog.knownModels) ? catalog.knownModels.filter((m) => m && m.model && m.sha256) : [];
      const [model, setModel] = useState('');
      const [sha256, setSha256] = useState('');
      const [bytes, setBytes] = useState('');
      const [licenseUsage, setLicenseUsage] = useState('unknown');
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState(null);
      const fillKnown = (m) => {
        setModel(String(m.model)); setSha256(String(m.sha256));
        setBytes(m.bytes == null ? '' : String(m.bytes));
        if (m.licenseUsage) setLicenseUsage(String(m.licenseUsage));
      };
      const submit = () => {
        setBusy(true); setError(null);
        Promise.resolve(onSubmit({ model: model.trim(), sha256: sha256.trim(), bytes: bytes.trim() ? Number(bytes) : null, licenseUsage: licenseUsage === 'unknown' ? null : licenseUsage }))
          .then(() => setBusy(false))
          .catch((e) => { setBusy(false); setError(e && e.message ? String(e.message) : String(e)); });
      };
      return h('div', { style: PS.row, 'data-media-cfg-model-form': true },
        knownModels.length
          ? h('div', { style: cfgFieldStyle },
            h('div', { style: { fontSize: 11, opacity: 0.8, marginBottom: 2 } }, tk(t, 'cfgModelKnown')),
            h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
              knownModels.map((m) => cfgActionBtn(t, m.model, () => fillKnown(m)))))
          : null,
        h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 } },
          h('div', { style: cfgFieldStyle }, h('label', { style: cfgLabelStyle }, tk(t, 'cfgModel')),
            h('input', { type: 'text', style: cfgInputStyle, value: model, onChange: (e) => setModel(e.target.value), 'data-media-cfg-model-name': true })),
          h('div', { style: cfgFieldStyle }, h('label', { style: cfgLabelStyle }, tk(t, 'cfgSha256')),
            h('input', { type: 'text', style: cfgInputStyle, value: sha256, onChange: (e) => setSha256(e.target.value), placeholder: 'sha256:<64hex>', 'data-media-cfg-sha': true }))),
        h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 } },
          h('div', { style: cfgFieldStyle }, h('label', { style: cfgLabelStyle }, 'bytes'),
            h('input', { type: 'number', style: cfgInputStyle, value: bytes, onChange: (e) => setBytes(e.target.value) })),
          h('div', { style: cfgFieldStyle }, h('label', { style: cfgLabelStyle }, tk(t, 'cfgLicense')),
            h('select', { style: { ...cfgInputStyle, cursor: 'pointer' }, value: licenseUsage, onChange: (e) => setLicenseUsage(e.target.value), 'data-media-cfg-license': true },
              ['unknown', 'commercial-ok', 'non-commercial', 'no-redistribution', 'attribution', 'missing'].map((v) => h('option', { key: v, value: v }, v))))),
        h('div', { style: { display: 'flex', gap: 8, alignItems: 'center' } },
          cfgActionBtn(t, tk(t, 'cfgSave'), submit, { busy }),
          cfgActionBtn(t, tk(t, 'cfgCancel'), onCancel),
          error ? h('span', { style: { fontSize: 11, color: 'var(--dsw-alias-status-error, #e55)' } }, `${tk(t, 'cfgSaveFailed')}: ${error}`) : null));
    }

    /** 凭据行：键名 + configured 态 + 设置/清除（密钥输入框只进 credentials，不回显）。 */
    function CredentialRow({ t, cred, onSet, onUnset, refresh }) {
      const [value, setValue] = useState('');
      const [busy, setBusy] = useState(false);
      // 批次 E（2026-12-08）：设置/清除失败如实上屏（旧版 .catch 静默吞错——
      // 用户看不出"没保存上"还是"保存了"）。
      const [error, setError] = useState(null);
      const set = () => {
        if (!value) return;
        setBusy(true);
        setError(null);
        Promise.resolve(onSet(cred.ref, value)).then(() => { setValue(''); setBusy(false); refresh(); })
          .catch((e) => { setBusy(false); setError(e && e.message ? String(e.message) : String(e)); });
      };
      const unset = () => {
        // 批次 E：删除类动作加确认（防误删；宿主 window.confirm 缺席 ⇒ 直接执行不挡路）。
        if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(tk(t, 'removeConfirm'))) return;
        setError(null);
        Promise.resolve(onUnset(cred.ref)).then(refresh)
          .catch((e) => setError(e && e.message ? String(e.message) : String(e)));
      };
      return h('div', { key: cred.ref, style: PS.row, 'data-media-cfg-credential': cred.ref },
        h('span', { style: PS.cell, 'data-media-record-field': 'ref' }, h('span', { style: PS.key }, `${fieldLabel('ref', t)}:`), h('span', { style: PS.val }, cred.ref)),
        h('span', { style: PS.cell, 'data-media-record-field': 'state' }, h('span', { style: PS.key }, `${fieldLabel('state', t)}:`),
          h('span', { style: PS.val }, cred.configured ? tk(t, 'credentialSet') : tk(t, 'credentialUnset'))),
        h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
          h('input', { type: 'password', style: { ...cfgInputStyle, flex: 1 }, value, onChange: (e) => setValue(e.target.value), placeholder: 'secret…', autoComplete: 'off', 'data-media-cfg-secret': cred.ref }),
          cfgActionBtn(t, tk(t, 'cfgSave'), set, { busy: busy || !value }),
          cred.configured ? cfgActionBtn(t, tk(t, 'cfgRemove'), unset, { danger: true }) : null,
          error ? h('span', { style: { fontSize: 11, color: 'var(--dsw-alias-state-error-primary)' }, 'data-media-cfg-credential-error': cred.ref }, `${tk(t, 'svcActionFailed')}: ${error}`) : null));
    }

    /** 凭据新增表单：键名 + 密钥值（值只进 ctx.credentials 宿主密钥库，域里只记键名，永不回显）。 */
    function CredentialForm({ t, onSubmit, onCancel }) {
      const [ref, setRef] = useState('');
      const [value, setValue] = useState('');
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState(null);
      const submit = () => {
        if (!ref.trim() || !value) return;
        setBusy(true); setError(null);
        Promise.resolve(onSubmit({ ref: ref.trim(), value }))
          .then(() => setBusy(false))
          .catch((e) => { setBusy(false); setError(e && e.message ? String(e.message) : String(e)); });
      };
      return h('div', { style: PS.row, 'data-media-cfg-credential-form': true },
        h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 } },
          h('div', { style: cfgFieldStyle }, h('label', { style: cfgLabelStyle }, tk(t, 'cfgRef')),
            h('input', { type: 'text', style: cfgInputStyle, value: ref, onChange: (e) => setRef(e.target.value), placeholder: 'media:API_KEY', 'data-media-cfg-cred-ref': true })),
          h('div', { style: cfgFieldStyle }, h('label', { style: cfgLabelStyle }, 'value'),
            h('input', { type: 'password', style: cfgInputStyle, value, onChange: (e) => setValue(e.target.value), placeholder: 'secret…', autoComplete: 'off', 'data-media-cfg-cred-value': true }))),
        h('div', { style: { display: 'flex', gap: 8, alignItems: 'center' } },
          cfgActionBtn(t, tk(t, 'cfgSave'), submit, { busy: busy || !ref.trim() || !value }),
          cfgActionBtn(t, tk(t, 'cfgCancel'), onCancel),
          error ? h('span', { style: { fontSize: 11, color: 'var(--dsw-alias-status-error, #e55)' } }, `${tk(t, 'cfgSaveFailed')}: ${error}`) : null));
    }

    /** provider 设置页：有状态 CRUD 外壳（挂载即拉 config list，保存/删除后重拉）。 */
    function ProviderSettingsPage(props) {
      const t = props && props.t;
      const initial = props && props.data != null ? props.data : null;
      const [data, setData] = useState(initial);
      const [error, setError] = useState(null);
      const [showProviderForm, setShowProviderForm] = useState(false);
      const [showModelForm, setShowModelForm] = useState(false);
      const [showCredentialForm, setShowCredentialForm] = useState(false);
      // 2026-12-11「开箱可配置」：保存后提示位（已知权重自动登记成功要看得见，
      // 不许用户猜 sha 登没登上）。
      const [notice, setNotice] = useState(null);
      const loadRef = useRef(null);
      const doLoad = useCallback(() => {
        const load = loadRef.current;
        if (typeof load !== 'function') return;
        Promise.resolve(load())
          .then((out) => { setData(out && typeof out === 'object' ? out : null); setError(null); })
          .catch((e) => setError(e && e.message ? String(e.message) : String(e)));
      }, []);
      useEffect(() => {
        loadRef.current = props && typeof props.load === 'function' ? props.load : null;
        doLoad();
      }, [doLoad]);
      const refresh = useCallback(() => doLoad(), [doLoad]);
      // mutate 句柄由 inject 工厂传入：fetchList 定义在 apply 作用域，本组件在 factory
      // 作用域，直接引用会 ReferenceError（判据 fakeReact 不触发变更、测不出，浏览器
      // 必炸）。与创作页签 send 句柄同一模式：闭包在 apply 里建好再喂进来。
      const call = (action, args) => {
        const m = props && typeof props.mutate === 'function' ? props.mutate : null;
        if (!m) return Promise.reject(new Error('config mutate 句柄缺席（inject 未提供 mutate）'));
        // 2026-12-11：resolve 带出 Host 返回值（saveProvider 的 modelAutoRegistered
        // 供保存后提示用），随后照旧 refresh 重拉。
        return Promise.resolve(m(action, args ?? {})).then((out) => { refresh(); return out; });
      };

      const providers = data && Array.isArray(data.providers) ? data.providers : null;
      const models = data && Array.isArray(data.models) ? data.models : null;
      const credentials = data && Array.isArray(data.credentials) ? data.credentials : null;
      const registered = data && Array.isArray(data.registeredProviders) ? data.registeredProviders : null;

      return h('div', { style: PS.section, 'data-media-settings': 'provider' },
        h('div', { style: PS.head },
          h('div', { style: PS.sectionTitle }, tk(t, 'providersSection')),
          h('div', { style: { display: 'flex', gap: 6 } },
            cfgActionBtn(t, tk(t, 'refresh'), refresh),
            cfgActionBtn(t, tk(t, 'cfgAddProvider'), () => setShowProviderForm((v) => !v)))),
        error ? h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-status-error, #e55)' } }, error) : null,
        showProviderForm ? h(ProviderForm, {
          t, editing: null, catalog: data,
          onSubmit: (v) => call('saveProvider', v).then((out) => {
            setShowProviderForm(false);
            // 2026-12-11：已知权重自动登记 ⇒ 保存后提示（sha/许可已按目录落账）。
            const auto = out && out.modelAutoRegistered;
            setNotice(auto ? tk(t, 'cfgAutoModelDone').replace('{m}', String(auto)) : null);
          }),
          onCancel: () => setShowProviderForm(false),
        }) : null,
        notice ? h('div', { style: { fontSize: 11, opacity: 0.85, marginTop: 4 }, 'data-media-cfg-notice': true }, notice) : null,
        // ── provider 段 ──
        h('div', { style: PS.sectionTitle }, tk(t, 'cfgProviders')),
        providers === null
          ? h('div', { style: PS.empty }, tk(t, 'noData'))
          : providers.length === 0
            ? h('div', { style: PS.empty }, tk(t, 'cfgSetupHint'))
            : providers.map((p) => h('div', { key: p.name, style: { display: 'flex', flexDirection: 'column', gap: 4 } },
              recordRow(['name', 'spec', 'endpoint', 'state'], { name: p.name, spec: p.spec, endpoint: p.opts && p.opts.baseUrl, state: registered && registered.includes(p.name) ? tk(t, 'cfgRegistered') : tk(t, 'cfgNotRegistered') }, t),
              h('div', { style: { display: 'flex', gap: 6 } },
                cfgActionBtn(t, tk(t, 'cfgRemove'), () => call('removeProvider', { name: p.name }), { danger: true })))),
        // ── 模型段 ──
        h('div', { style: { ...PS.head, marginTop: 8 } },
          h('div', { style: PS.sectionTitle }, tk(t, 'cfgModels')),
          cfgActionBtn(t, tk(t, 'cfgAddModel'), () => setShowModelForm((v) => !v))),
        showModelForm ? h(ModelForm, {
          t, catalog: data,
          onSubmit: (v) => call('saveModel', v).then(() => setShowModelForm(false)),
          onCancel: () => setShowModelForm(false),
        }) : null,
        models === null
          ? h('div', { style: PS.empty }, tk(t, 'noData'))
          : models.length === 0
            ? h('div', { style: PS.empty }, tk(t, 'cfgNoModelHint'))
            : models.map((m) => h('div', { key: m.sha256 || m.model, style: { display: 'flex', flexDirection: 'column', gap: 4 } },
              recordRow(['model', 'sha256', 'bytes', 'licenseUsage'], m, t),
              h('div', { style: { display: 'flex', gap: 6 } },
                cfgActionBtn(t, tk(t, 'cfgRemove'), () => call('removeModel', { model: m.model, sha256: m.sha256 }), { danger: true })))),
        // ── 凭据段 ──
        h('div', { style: { ...PS.head, marginTop: 8 } },
          h('div', { style: PS.sectionTitle }, tk(t, 'cfgCredentials')),
          cfgActionBtn(t, tk(t, 'cfgAddCredential'), () => setShowCredentialForm((v) => !v))),
        h('div', { style: PS.meta }, tk(t, 'cfgSecretNote')),
        showCredentialForm ? h(CredentialForm, {
          t,
          onSubmit: (v) => call('setCredential', v).then(() => setShowCredentialForm(false)),
          onCancel: () => setShowCredentialForm(false),
        }) : null,
        credentials === null
          ? h('div', { style: PS.empty }, tk(t, 'noData'))
          : credentials.length === 0
            ? h('div', { style: PS.empty }, tk(t, 'emptyList'))
            : credentials.map((c) => h(CredentialRow, {
              key: c.ref, t, cred: c, refresh,
              onSet: (ref, value) => call('setCredential', { ref, value }),
              onUnset: (ref) => call('unsetCredential', { ref }),
            })));
    }

    // credentialCell 已删（P1-8 2026-12-08，C.2 ⑤ 死代码）：定义后零调用——凭据卡的
    //  configured 态渲染由 MediaCredentialCard 自己走（同一词表 credentialSet/Unset）。

    // fleet 页（P1-8 2026-12-08）：从 data:null 摆设升级为有状态外壳——inject 给 load 句柄
    // （config{action:'fleet'} 只读快照），挂载即拉、刷新按钮重拉。行字段对账 Host
    // configApi.fleet() 真实返回（name/type/mode/endpoint/state/enabled/observationOnly/
    // reachableFrom/managerFamily/attested）；缺席字段一律"未知"，不编探测结果。
    function FleetSettingsPage(props) {
      const t = props && props.t;
      const initial = props && props.data != null ? props.data : null;
      const [data, setData] = useState(initial);
      const [error, setError] = useState(null);
      const loadRef = useRef(null);
      const doLoad = useCallback(() => {
        const load = loadRef.current;
        if (typeof load !== 'function') return;
        Promise.resolve(load())
          .then((out) => { setData(out && typeof out === 'object' ? out : null); setError(null); })
          .catch((e) => setError(e && e.message ? String(e.message) : String(e)));
      }, []);
      useEffect(() => {
        loadRef.current = props && typeof props.load === 'function' ? props.load : null;
        doLoad();
      }, [doLoad]);
      const payload = data;
      const members = payload && Array.isArray(payload.members) ? payload.members : null;
      const source = payload && typeof payload.source === 'string' ? payload.source : null;
      return h('div', { style: PS.section, 'data-media-settings': 'fleet' },
        h('div', { style: PS.head },
          h('div', { style: PS.sectionTitle }, tk(t, 'fleetSection')),
          cfgActionBtn(t, tk(t, 'refresh'), () => doLoad())),
        error ? h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-status-error, #e55)' } }, error) : null,
        members === null
          ? h('div', { style: PS.empty }, tk(t, 'noData'))
          : h(FleetMemberList, { t, members, source }));
    }

    /** fleet 成员行清单（纯渲染；外壳负责取数与错误）。 */
    function FleetMemberList({ t, members, source }) {
      if (members.length === 0) return h('div', { style: PS.empty }, tk(t, 'emptyList'));
      return h('div', null,
        members.map((m, i) => h('div', { key: (m && m.name) || i, style: { display: 'flex', flexDirection: 'column', gap: 4 } },
          recordRow(['name', 'type', 'mode', 'endpoint', 'state', 'enabled', 'observationOnly', 'reachableFrom', 'managerFamily', 'attested'], m, t, (f, v) => {
            if (f === 'enabled' || f === 'observationOnly') return presentBool(v, t);
            if (f === 'reachableFrom') return Array.isArray(v) ? v.join(',') : present(v, t);
            return present(v, t);
          }))),
        // 数据源如实带出（fleet 台账 vs services 登记表降级），不装"探测过"。
        messageLine(source, t, (v) => tk(t, 'fleetSource').replace('{s}', String(v))));
    }

    // quota 页（P1-8 2026-12-08）：同 fleet 升级为有状态外壳（config{action:'quota'}）。
    // 渲染 quota 快照原字段（usedGpuMs/projectedGpuMs/ceilingGpuMs/maxGpuMs/paused）；
    // 峰值口径的 peakHonesty 原文进消息位。queueWaitMs 已从快照面砍掉（它是每次提交的
    // 估计输入不是存量——恒 null 的字段就是摆设，P1-8 DoD）。
    function QuotaSettingsPage(props) {
      const t = props && props.t;
      const initial = props && props.data != null ? props.data : null;
      const [data, setData] = useState(initial);
      const [error, setError] = useState(null);
      const loadRef = useRef(null);
      const doLoad = useCallback(() => {
        const load = loadRef.current;
        if (typeof load !== 'function') return;
        Promise.resolve(load())
          .then((out) => { setData(out && typeof out === 'object' ? out : null); setError(null); })
          .catch((e) => setError(e && e.message ? String(e.message) : String(e)));
      }, []);
      useEffect(() => {
        loadRef.current = props && typeof props.load === 'function' ? props.load : null;
        doLoad();
      }, [doLoad]);
      const quota = data && typeof data === 'object' ? data : null;
      return h('div', { style: PS.section, 'data-media-settings': 'quota' },
        h('div', { style: PS.head },
          h('div', { style: PS.sectionTitle }, tk(t, 'quotaSection')),
          cfgActionBtn(t, tk(t, 'refresh'), () => doLoad())),
        error ? h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-status-error, #e55)' } }, error) : null,
        quota === null
          ? h('div', { style: PS.empty }, tk(t, 'noData'))
          : recordRow(['usedGpuMs', 'projectedGpuMs', 'ceilingGpuMs', 'maxGpuMs', 'paused'], quota, t, (f, v) => {
            if (f === 'paused') return presentBool(v, t);
            return present(v, t);
          }),
        messageLine(quota && quota.peakHonesty, t));
    }

    function MediaSettingsPage(props) {
      const page = props && props.page;
      if (page === 'fleet') return h(FleetSettingsPage, props);
      if (page === 'quota') return h(QuotaSettingsPage, props);
      return h(ProviderSettingsPage, props);
    }

    // ── provider 凭据卡（settings.models.provider-card 的 Component）────────
    // keyDomain 是 open：owner 按 settings 命名空间发卡。本卡只报本插件的凭据
    // 登记态（配置与否），不回显内容、不代填密钥。
    // P1-8（2026-12-08）：从 data:null 摆设升级为有状态外壳——inject 给 load 句柄
    // （config{action:'list'} 的 credentials 段，Host 侧逐 ref 报 configured 态、
    // 密钥本体永不回显）。挂载即拉、错误上屏；凭据行与 ProviderSettingsPage 凭据段
    // 同一词表（credentialSet/credentialUnset），不另立第二套文案。
    function MediaCredentialCard(props) {
      const t = props && props.t;
      const initial = props && props.data != null ? props.data : null;
      const [data, setData] = useState(initial);
      const [error, setError] = useState(null);
      const loadRef = useRef(null);
      const doLoad = useCallback(() => {
        const load = loadRef.current;
        if (typeof load !== 'function') return;
        Promise.resolve(load())
          .then((out) => { setData(out && typeof out === 'object' ? out : null); setError(null); })
          .catch((e) => setError(e && e.message ? String(e.message) : String(e)));
      }, []);
      useEffect(() => {
        loadRef.current = props && typeof props.load === 'function' ? props.load : null;
        doLoad();
      }, [doLoad]);
      const creds = data && Array.isArray(data.credentials) ? data.credentials : null;
      return h('div', { style: PS.root, 'data-media-credential-card': CREDENTIAL_CARD_KEY },
        error ? h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-status-error, #e55)' } }, error) : null,
        creds === null
          ? h('div', { style: PS.row },
            h('span', { style: PS.cell },
              h('span', { style: PS.key }, 'media:'),
              h('span', { style: PS.val }, unknownLabel(t))))
          : creds.length === 0
            ? h('div', { style: PS.row },
              h('span', { style: PS.cell },
                h('span', { style: PS.key }, 'media:'),
                h('span', { style: PS.val }, tk(t, 'credentialUnset'))))
            : creds.map((c) => h('div', { key: c.ref, style: PS.row },
              h('span', { style: PS.cell },
                h('span', { style: PS.key }, `${c.ref}:`),
                h('span', { style: PS.val }, c.configured === true ? tk(t, 'credentialSet') : tk(t, 'credentialUnset'))))));
    }

    // ── composer dock 轻控件（conversation.composer.dock 的 Component）──────
    // 一条环境条目：队列里非终态作业数（终态词表 = src/ledgers/vocab.mjs 的
    // TERMINAL_STATES：succeeded/failed/cancelled）。作业数未知 → "未知"，
    // 不是 0 个作业。
    // **紧凑化（2026-12-06 用户裁决）**：原先可见文案"媒体队列：N/未知"在
    // 手机端挤压 composer；现只渲染图标 + 计数，"媒体队列"降为 aria-label
    // （无障碍语义不丢），未知≠0 纪律不变（数据缺失仍显"未知"占位）。
    const TERMINAL_STATES = new Set(['succeeded', 'failed', 'cancelled']);

    /** dock/面板共用的小媒体图标（内联 SVG，零宿主包依赖；颜色走 currentColor 主题）。 */
    function mediaGlyph(size) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 16 16', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true', focusable: 'false',
      },
        h('rect', { x: 1.5, y: 2.5, width: 13, height: 11, rx: 2 }),
        h('path', { d: 'M6 5.5l4 2.5-4 2.5z', fill: 'currentColor', stroke: 'none' }));
    }

    function MediaDockPill(props) {
      const t = props && props.t;
      const payload = props && props.data;
      const jobs = payload && Array.isArray(payload.jobs) ? payload.jobs : null;
      const active = jobs === null ? null : jobs.filter((j) => j && !TERMINAL_STATES.has(j.state)).length;
      // 批次 E（2026-12-08）：药丸可点——open 句柄在场（inject 给 layout.selectPanel）
      // ⇒ 点击打开主区域媒体页；缺席（Node 判据/宿主未注入）⇒ 纯展示，不抛错。
      const open = props && typeof props.open === 'function' ? props.open : null;
      const label = `${tk(t, 'dockQueue')}${active === null ? ` ${unknownLabel(t)}` : ` ${active}`}`;
      return h('span', {
        style: { ...PS.meta, display: 'inline-flex', gap: 3, alignItems: 'center', lineHeight: 1, cursor: open ? 'pointer' : 'default' },
        'data-media-dock': 'queue',
        'aria-label': open ? `${label}（${tk(t, 'openMediaLabel')}）` : label,
        title: label,
        onClick: open || undefined,
      },
        mediaGlyph(13),
        h('span', { style: { fontWeight: 600 } }, active === null ? unknownLabel(t) : String(active)));
    }

    // dock 有状态外壳（P1-8 2026-12-08）：挂载即拉 job{list} + 60s 静默刷新。
    // 与 MediaTabBody 同款降级垫片（fakeReact 无 hooks ⇒ 回退为直喂 data 的纯渲染，
    // 判据直调 dock.Component({data}) 的钉死语义不变）；错误吞掉静默——dock 是
    // 常驻轻控件，取数失败保持"未知"占位即可，不弹错打扰（与页签不同：页签是
    // 用户主动打开的面板，错误必须上屏）。
    function MediaDockShell(props) {
      const initial = props && props.data != null ? props.data : null;
      const [data, setData] = useState(initial);
      const loadRef = useRef(null);
      useEffect(() => {
        loadRef.current = props && typeof props.load === 'function' ? props.load : null;
        const pull = () => {
          const load = loadRef.current;
          if (typeof load !== 'function') return;
          Promise.resolve(load())
            .then((out) => { setData(out && typeof out === 'object' ? out : null); })
            .catch(() => { /* 静默：dock 失败保持"未知"，不弹错 */ });
        };
        pull();
        const timer = setInterval(pull, 60_000);
        return () => clearInterval(timer);
      }, []);
      return h(MediaDockPill, { ...props, data });
    }

    // ── 左侧栏入口图标（sidebar.panellist 的 Component，2026-12-06）──────────
    // ownerProps={size, active}；active 不消费 —— 与官方 PluginsPanelIcon 同范式
    // （选中态由宿主 PanelRow 的行样式呈现，图标只画形）。零宿主包依赖：内联 SVG。
    function MediaNavIcon(props) {
      const size = props && typeof props.size === 'number' ? props.size : 18;
      return h('span', {
        style: { display: 'inline-flex', alignItems: 'center', color: 'currentColor' },
        'data-media-nav-icon': LEFT_PANEL_ID,
      }, mediaGlyph(size));
    }

    // ── 主区域媒体页（main keyed 槽位，key=LEFT_PANEL_ID，2026-12-06）────────
    // 四分区（资产/队列/服务/模型）复用右栏页签的同一批纯渲染组件（QueuePanel
    // 等），数据经 inject 工厂闭包按页签分别取（与右栏页签同一条 Host 通道，
    // 不另起数据源）。头部"返回会话"按钮走 layout.selectPanel(null)（宿主
    // LayoutController；panelInfo.activePanelId=null ⇒ entryKey 回落 conversation）。
    // layout 缺席（Node 判据/宿主未注入）时按钮不渲染，不抛错。
    function MediaPage(props) {
      const t = props && props.t;
      const sections = (props && Array.isArray(props.sections) ? props.sections : []).filter(Boolean);
      const back = props && props.back;
      // 页级刷新＝给每个 MediaTabBody 换 key 强制重挂载 ⇒ 其 useEffect 重跑 doLoad
      // 重取数。MediaTabBody 的数据是内部 state，页级按钮无法直接改它；remount 是
      // 唯一干净路径（旧版调 s.refresh() 而 panelInject 根本没有 refresh ⇒ 抛错）。
      const [nonce, setNonce] = useState(0);
      const refreshAll = () => setNonce((n) => n + 1);
      // 2026-12-09 用户要求：队列/服务/模型三表不常用 ⇒ 默认折叠（创作/资产默认展开）。
      // 折叠态是页内视图状态（与列表工具同纪律：纯客户端，不动数据缝）；点分区头切换。
      const COLLAPSE_DEFAULT = { [TAB_QUEUE]: true, [TAB_SERVICES]: true, [TAB_MODELS]: true };
      const [collapsed, setCollapsed] = useState(() => {
        const m = {};
        for (const s of sections) m[s.panel] = COLLAPSE_DEFAULT[s.panel] === true;
        return m;
      });
      const toggleSection = (panel) => setCollapsed((m) => ({ ...m, [panel]: !m[panel] }));
      const sectionTitleKey = (panel) => panel === TAB_QUEUE ? 'queueTitle' : panel === TAB_ASSETS ? 'assetsTitle' : panel === TAB_SERVICES ? 'servicesTitle' : panel === TAB_CREATE ? 'createTitle' : 'modelsTitle';
      return h('div', {
        style: { display: 'flex', flexDirection: 'column', gap: 12, padding: 16, height: '100%', overflow: 'auto', boxSizing: 'border-box', color: 'var(--dsw-alias-label-primary)' },
        'data-media-page': 'studio',
      },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
          h('span', { style: { display: 'inline-flex', color: 'currentColor' } }, mediaGlyph(18)),
          h('span', { style: { fontSize: 15, fontWeight: 600, flex: '1 1 auto', minWidth: 0 } }, tk(t, 'panelTitle')),
          refreshButton(t, refreshAll),
          typeof back === 'function'
            ? h('button', { type: 'button', style: PS.btn, 'data-media-back': true, onClick: () => back() }, tk(t, 'backToChat'))
            : null),
        sections.length === 0
          ? h('div', { style: PS.empty }, tk(t, 'noData'))
          : h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 12, alignItems: 'start' } },
            sections.map((s) => h('div', { key: `${s.panel}:${nonce}`, style: { border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 8, background: 'var(--dsw-alias-bg-layer-1)', minWidth: 0 } },
              // 2026-12-09 用户要求：分区头＝折叠开关（队列/服务/模型默认折叠，只露头一行）。
              h('div', {
                style: { display: 'flex', alignItems: 'center', gap: 6, padding: '6px 10px', cursor: 'pointer', userSelect: 'none', borderBottom: collapsed[s.panel] ? 'none' : '1px solid var(--dsw-alias-border-l1)' },
                onClick: () => toggleSection(s.panel), 'data-media-section-head': s.panel,
              },
                h('span', { style: { fontSize: 11, opacity: 0.7, width: 12 }, 'data-media-section-caret': s.panel }, collapsed[s.panel] ? '▸' : '▾'),
                h('span', { style: { fontSize: 13, fontWeight: 600 } }, tk(t, sectionTitleKey(s.panel)))),
              // load 必传：MediaTabBody 靠 props.load 取数（旧版漏传 ⇒ 左栏媒体页永不取数）。
              // loadCaps/send 同必传（2026-12-07）：旧版显式挑 props 把创作页签的
              // 能力清单句柄与会话 send 句柄丢掉 ⇒ 主区域创作"能力数据缝未接通"、
              // 提交必报"无活跃会话"。句柄原样透传，缺席由组件如实降级。
              // 2026-12-09：cancelJob/deleteAsset 同批补透传（旧版漏 ⇒ 主区域队列取消
              // 与资产删除按钮永不渲染；右栏页签路径本就走全量 props 不受扰）。
              // 2026-12-09 修正"入库缝缺席"真根因：主区域 MediaPage 显式挑 props 透传，
              // 漏了 loadRefs/ingestRef ⇒ 主区域创作页签 ingestFile 必走"无接缝"错误分支
              // （用户实证反复报"入库缝缺席——remote media 不可用"）。句柄原样透传，
              // 缺席由组件如实降级（与 cancelJob/deleteAsset 同款纪律）。
              // W1⑦（2026-12-09）：loadRemote 同批补透传——主区域资产页签的 role 过滤
              // 芯片走 loadRemote('asset',{action:'list',role})，漏传 ⇒ 主区域只能走
              // 客户端过滤兜底（右栏页签路径走全量 props 不受扰）。
              collapsed[s.panel] ? null : h(MediaTabBody, { panel: s.panel, data: s.data, load: s.load, loadCaps: s.loadCaps, send: s.send, refresh: s.refresh, svcAction: s.svcAction, cancelJob: s.cancelJob, deleteAsset: s.deleteAsset, loadRefs: s.loadRefs, ingestRef: s.ingestRef, loadRemote: s.loadRemote, t })))));
    }

    // ── 注册面 ────────────────────────────────────────────────────────────
    return {
      // actionCards 由 dsh-client-ui-action-cards 提供（其 mount.ts：
      // `ctx.reflect.provide('actionCards', registry)`）；locale 由 dsh-client-locale 提供。
      // inject 只排序激活（practices.md §UI：inject 条目允许且仅允许排序），
      // 缺席的服务由 cordis 让本插件整体不激活，而不是半激活抛错。
      inject: ['slots', 'actionCards', 'locale', 'remote'],
      apply(ctx) {
        // ① locale：mediaReview 命名空间（zh/en 两组；评审卡、行内联与 M1-11
        //    页签/Settings/dock 共用）。注册挂 ctx.effect：卸载即撤销。
        ctx.effect(() => ctx.locale.register(LOCALE_NS, { en: DICT.en, zh: DICT.zh }), 'media-client:locale');

        // ② 工具行内联：五个 media_* 工具各注册一个 keyed toolview（key = wire name；2026-12-09 W4）。
        //    注册挂在插件 ctx 上：插件卸载即移除（判据"卸载后槽位无占用"）。
        for (const name of TOOL_NAMES) {
          ctx.effect(() => ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
            name: 'tool.call.toolview', key: name, id: `${PLUGIN_ID}:${name}`, locale: LOCALE_NS,
          // 批次 E（2026-12-08）：lang 不再硬编码 zh——宿主下发字符串 lang（zh/en）则跟随，
          // 缺席/非词表值兜底 zh（DICT 只有这两组，喂对象会取到 undefined 词表炸渲染）。
          // M1 升级（2026-12-09）：不再静态传 kind（mediaKindOf 按工具面猜形态）——
          // 形态/状态由 MediaInline 经 mediaInlineModel 从真实 block 推导（result＞args＞兜底）。
          }, (props) => h(MediaInline, { ...props, toolName: name, lang: (props && typeof props.lang === 'string' && (props.lang === 'zh' || props.lang === 'en')) ? props.lang : 'zh' }))), `media-client:toolview(${name})`);
        }

        // ③ media.review 评审卡 Body（挂进 actionCards 框架；框架在 conversation.chat.turnTail）。
        //    register 返回 disposer，交给 ctx.effect 收口（creation-recommendations 同范式）。
        //    P1-9（2026-12-08）：loadCaps 经包装注入——ReviewCardBody 在 factory 层
        //    （apply 外），够不着 apply 闭包里的 fetchList；retry-with-model 选择面
        //    要的 provider/model 清单走与创作页签同一数据缝（config.capabilities）。
        ctx.effect(() => ctx.actionCards.register({
          action: 'media.review', locale: LOCALE_NS,
          Body: (props) => h(ReviewCardBody, { ...props, loadCaps: () => fetchList('config', { action: 'capabilities' }) }),
        }), 'media-client:review-card');

        // W4③（2026-12-09）：场景拍板卡 verb 扩展——三 verb 各注册卡体（与
        // ReviewCardBody 同构、轻复用；SceneGateCardBody 只展示场景/资产摘要＋拍板按钮）。
        // 拍板＝loadRemote('scene',{action:'advance',decision:'approved'})——user gate
        // 推进唯一入口，拍板权在人。action key 契约＝media.review.<verb>（Host 侧发卡
        // 对齐此键；Host 发卡接线在途，客户端先注册契约面，缺席 verb 不假渲染）。
        // 迭代 REVIEW_VERBS 总表取扩展段（词表单一真相源，防两表漂移）。
        for (const verb of REVIEW_VERBS.filter((v) => SCENE_GATE_VERBS.includes(v))) {
          ctx.effect(() => ctx.actionCards.register({
            action: `media.review.${verb}`, locale: LOCALE_NS,
            // loadRemote 注入缝：判据/测试环境显式传句柄即覆盖（mock 拍板往返）；
            // 生产走 fetchList 闭包（与 SceneStudio 同一数据缝）。
            Body: (props) => h(SceneGateCardBody, {
              ...props, verb,
              loadRemote: (props && typeof props.loadRemote === 'function') ? props.loadRemote : (m, a) => fetchList(m, a),
            }),
          }), `media-client:scene-gate-card(${verb})`);
        }

        // ══ M1-11 注册面 ══════════════════════════════════════════════════
        // 整块以右栏服务在场为前提（ctx.sidebarRightTabs，Web shell 必带；
        // cordis_inspect 2026-12-05 现取 rightbar.session → sidebar.right.pane.tab
        // 在册）。Node 验收环境（tools/accept 的模拟槽位）没有该服务 ⇒ 整块跳过：
        // M0-19 ui-slots 的占用形状断言（reg.toolviews 恰为五个 media_* key；2026-12-09 W4）
        // 保持纯净 —— 模拟槽位把所有 slots.register 全局记账，不隔离就会污染
        // 占用①/占用②/卸载计数。真实浏览器里该服务在场，整块注册。
        // 数据面：ctx.remote 的 `media` 命名空间（Host 侧未落地时取数一律失败 →
        // 面板渲染"未知"，不编数）。optional 服务经 ctx.reflect.get 现取：
        // 拿不到就整体降级为"无数据"渲染，不让 apply 抛错（cordis 的
        // `cannot get property without inject` 纪律：未声明 inject 的服务
        // 不许直接 ctx.x 访问，reflect.get(name, false) 是非抛查询面）。
        const tabs = safeGet(ctx, 'sidebarRightTabs');
        if (!tabs) return;
        const remote = safeGet(ctx, 'remote');
        if (!remote) console.warn('[media-panel] ctx.remote 缺席（inject 门控本应挡住这种情况）');

        // 官方模式（dsh-client-remote-connection 同款）：$mount 挂命名空间 →
        // ctx.inject(['remote.media'], cb) 拿 RemoteNamespaceService 实例。
        // 旧版用 reflect.get('remote.media') 查询——cordis 的命名空间服务是
        // RemoteNamespaceService（extends Service），构造时 super(ctx,'remote.media')
        // 注册；但 reflect.get 对**未声明 inject 的服务**返回 undefined（cordis
        // 纪律：未 inject 不许直接访问），所以永远拿不到 ⇒ 面板永远空。
        // inject callback 的 scope.remote.media 才是官方取数路径。
        let mediaRemote = null;
        if (remote && typeof remote === 'object' && typeof remote.$mount === 'function') {
          const strictJson = () => ({ mode: 'strict', typeSymbol: 'media-panel-json', create: () => ({ parse: (v) => v }) });
          void Promise.resolve(remote.$mount({
            package: PLUGIN_ID,
            descriptors: REMOTE_METHODS.map((m) => ({
              id: `${PLUGIN_ID}:media/${m}`,
              service: 'mediaRemoteHost',
              namespace: REMOTE_NS,
              method: m,
              invocation: { kind: 'direct' },
              parameters: [{ name: 'args', wire: 'args', source: 'json', codec: strictJson() }],
              result: strictJson(),
            })),
          })).then(() => {
            console.info('[media-panel] remote[media] 挂载完成');
            // $mount 完成后命名空间服务已注册，inject 才能拿到。
            ctx.inject([`remote.${REMOTE_NS}`], (scope) => {
              mediaRemote = scope.remote && scope.remote[REMOTE_NS] ? scope.remote[REMOTE_NS] : null;
              if (mediaRemote) console.info('[media-panel] remote.media 命名空间已注入');
              else console.warn('[media-panel] inject 后 remote.media 仍缺席');
            });
          }).catch((e) => { console.warn('[media-panel] $mount 失败:', e); });
        }

        // 取数封装：主路 remote.media 命名空间（与 kernel.callHost 同批 Host 方法，
        // 不直连 storageDomain/ctx.jobs）；P1-3（2026-12-08）加 fetch 后备通道——
        // 命名空间缺席/**传输层**抛错时退回 Host 的 /media/panel HTTP 路由
        // （device-manager webServer+fetch 双保险范式；台账 DoD"remote 缝断时
        // 面板仍可用"）。业务拒（ok:false，如 BAD_SPEC）不兜底重打——HTTP 路由
        // 走同一条 kernel.callHost 方法体，只会得到同一个拒，重试双写更不可接受
        // （config save/cancel 都是写动作）。失败上抛原因进 trace，外壳渲染进
        // 面板，不编数。
        // ── fetch 后备通道本体（P1-3）────────────────────────────────────
        // baseUrl 可覆盖：页面可能被端口转发/代理（如 127.0.0.1:3083）提供，
        // 而插件跑在另一个 DSH 实例（如 127.0.0.1:3080）。浏览器控制台执行一次：
        //   localStorage.setItem('mediaPanel.baseUrl', 'http://127.0.0.1:3080/media/panel')
        async function fetchViaHttp(method, args, trace) {
          if (typeof fetch !== 'function') throw new Error('fetch 不可用（浏览器模块表或 Node 判据环境）');
          let base = PANEL_BASE_DEFAULT;
          let crossOrigin = false;
          try {
            const override = typeof localStorage !== 'undefined' && localStorage.getItem(PANEL_BASE_STORAGE_KEY);
            if (override) { base = String(override).replace(/\/+$/, ''); crossOrigin = !base.startsWith('/'); }
          } catch { /* 隐私模式 localStorage 不可用 ⇒ 同源默认 */ }
          const action = args && args.action;
          const read = FETCH_READ_ONLY.has(`${method}.${action}`);
          const query = new URLSearchParams();
          for (const [k, v] of Object.entries(args || {})) {
            if (k === 'action' || v === undefined || v === null || v === '') continue;
            query.set(k, String(v));
          }
          // 只读闭集走 GET（query 带 action+参数）；其余一律 POST JSON 体。
          // 路径尾段=method、query/body 带 action——与 Host 侧 resolvePanelCall
          // 的解析口径逐字对齐（src/core/panel-route.mjs）。
          const qs = query.toString();
          const url = read
            ? `${base}/${method}?action=${encodeURIComponent(String(action))}${qs ? `&${qs}` : ''}`
            : `${base}/${method}`;
          const opts = read
            ? { method: 'GET', credentials: crossOrigin ? 'include' : 'same-origin', cache: 'no-store' }
            : { method: 'POST', credentials: crossOrigin ? 'include' : 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(args && typeof args === 'object' ? args : { action }) };
          trace.push(`${read ? 'GET' : 'POST'} ${url}`);
          const response = await fetch(url, opts);
          trace.push(`→ ${response.status}`);
          if (response.status === 404) {
            // 可操作提示（device-manager 同款）：404＝这个地址没有这条路由，
            // 多半页面由端口转发/代理提供、只转了 SPA。给出两条活路，不装"无数据"。
            const here = typeof location !== 'undefined' ? location.origin : '?';
            throw new Error(`${here} 上没有 ${base} 路由——多半页面由端口转发/代理提供。两条路：` +
              `① 直接打开跑插件的 DSH 实例地址；② 浏览器控制台执行 ` +
              `localStorage.setItem('${PANEL_BASE_STORAGE_KEY}', 'http://127.0.0.1:<实例端口>${base}') 后刷新。`);
          }
          if (!response.ok) {
            const head = String((await response.text().catch(() => '')) || '').slice(0, 160).replace(/\s+/g, ' ');
            throw new Error(`HTTP ${response.status}${head ? ` ${head}` : ''}（${trace.join(' ')}）`);
          }
          // Host 回包与 remote 缝同构：{ok:true, value} / {ok:false, error, code}。
          const out = await response.json();
          if (out && out.ok === true) {
            const v = out.value;
            return v && typeof v === 'object' ? v : null;
          }
          if (out && out.ok === false) {
            throw new Error(String(out.error || out.code || 'HTTP 取数失败'));
          }
          // 兜底：非包装结构原样返回，不编数。
          return out && typeof out === 'object' ? out : null;
        }

        async function fetchList(method, args) {
          // 等 inject 完成（mediaRemote 赋值）；最多等 2s，超时按缺席处理。
          for (let i = 0; i < 40 && !mediaRemote; i++) await new Promise((r) => setTimeout(r, 50));
          const trace = [];
          if (mediaRemote && typeof mediaRemote[method] === 'function') {
            // RemoteResult 解包（2026-12-06 面板无数据根因）：命名空间服务方法返回
            // {ok:true, value} 或 {ok:false, error} 包装；面板组件期望裸 payload。
            let out = null;
            try {
              out = await mediaRemote[method](args);
            } catch (e) {
              // 传输层失败（网关炸/连接断）⇒ 记 trace 落 fetch 后备。业务拒不在
              // 此列：ok:false 走下面的显式抛出，不进兜底。
              trace.push(`remote 抛出 ${String(e?.message ?? e).slice(0, 140)}`);
              out = null;
            }
            if (out != null) {
              if (out && out.ok === true) {
                const v = out.value;
                return v && typeof v === 'object' ? v : null;
              }
              if (out && out.ok === false) {
                const e = out.error || {};
                throw new Error(String(e.message || e.code || 'remote 调用失败'));
              }
              // 非包装结构（理论不会到这）原样返回，不编数。
              return out && typeof out === 'object' ? out : null;
            }
          } else {
            trace.push(mediaRemote ? `方法 ${method} 缺席` : 'remote.media 命名空间缺席——挂载或注入失败');
          }
          // P1-3：remote 缝断 ⇒ fetch 后备通道（Host /media/panel 路由）。
          // 两路都断 ⇒ 汇总 trace + 404 可操作提示上抛，外壳渲染进面板。
          try {
            return await fetchViaHttp(method, args, trace);
          } catch (e) {
            const msg = String(e?.message ?? e);
            throw new Error(trace.length ? `${msg}［通道 trace：${trace.join(' ｜ ')}］` : msg);
          }
        }

        // 每页签一个取数句柄：refresh 回调重拉一次（按钮/挂载时调）。
        function makeLoader(panel) {
          return async function load() {
            if (panel === TAB_QUEUE) return fetchList('job', { action: 'list' });
            if (panel === TAB_SERVICES) return fetchList('service', { action: 'list' });
            if (panel === TAB_MODELS) return fetchList('service', { action: 'models' });
            if (panel === TAB_ASSETS) return fetchList('asset', { action: 'list' });
            return null;
          };
        }

        // inject 工厂（slot 注册面的标准注入点，docs/subsystems/slots.md
        // "Developer-provided injection"）：只给 load 句柄；取数与重渲染由
        // MediaTabBody 有状态外壳负责（挂载即拉、数据到达 setData 重渲染、
        // 刷新按钮走 doLoad）。旧实现的闭包 refresh() 只改 state.data、无
        // 重渲染触发 ⇒ 数据永远到不了 UI（2026-12-06 修复的根因之一）。
        // P0（2026-12-06）：创作页签额外提供 send 句柄——session-scoped 槽位
        // 的 inject 工厂收 (sessionId, actions)，经 sessions.scope(id).conversation
        // 取会话作用域的 conversation 服务（QueueDock/forge 同范式），喂指令文本。
        // sessionId 缺席（Node 判据/无会话）⇒ send=null，表单显示"无活跃会话"。
        function panelInject(panel, sessionId) {
          // 能力清单句柄（创作页签真值源）：kind/provider 下拉从注册表派生，
          // 客户端不写死类型清单（2026-12-07 去写死）。
          const base = { panel, load: makeLoader(panel), loadCaps: () => fetchList('config', { action: 'capabilities' }), loadRefs: () => fetchList('asset', { action: 'list', kind: 'image' }), ingestRef: (args) => fetchList('asset', args),
            // 2026-12-09 用户要求：资产删除句柄——与列表同一条 fetchList 通道（remote 主、fetch 备）；
            // host 侧 gc 只认 approve:true（UI 二次确认后带位），缺席 ⇒ 删除按钮不渲染、不抛错。
            deleteAsset: (args) => fetchList('asset', args),
            // W5（2026-12-09）：场景数据缝句柄（spec-scene-ui §1/§3.1）——remote.media.scene
            // 与其余页签同一条 fetchList 通道（remote 主、fetch 备）；SceneStudio 消费。
            loadRemote: (m, a) => fetchList(m, a) };
          // 服务页签：probe/status 动作句柄（2026-12-07）——面板行内按钮走与
          // 列表同一条 remote 通道；结果如实呈现（fleet 缺席/未登记都上屏，不装）。
          if (panel === TAB_SERVICES) return { ...base, svcAction: (args) => fetchList('service', args) };
          // 队列页签：取消句柄（P1-4，2026-12-08）——非终态行的取消按钮走与列表
          // 同一条 fetchList 通道（remote 主、fetch 备）；host 侧 cancel 幂等。
          if (panel === TAB_QUEUE) return { ...base, cancelJob: (args) => fetchList('job', args) };
          if (panel !== TAB_CREATE) return base;
          // 创作页签：解析当前会话的 conversation 服务，提供 send 句柄。
          const sessions = safeGet(ctx, 'sessions');
          if (!sessionId || !sessions || typeof sessions.scope !== 'function') {
            return { ...base, send: null };
          }
          const actx = sessions.scope(sessionId);
          if (!actx) return { ...base, send: null };
          // actx.get('conversation')：scope 绑定的 ConversationController（Service
          // tracker 按调用方 ctx 重绑 this.ctx ⇒ send 落入该会话）。缺席时 send=null。
          let conversation = null;
          try { conversation = actx.get('conversation'); } catch { conversation = null; }
          if (!conversation || typeof conversation.send !== 'function') {
            return { ...base, send: null };
          }
          return { ...base, send: (text) => conversation.send(text) };
        }

        // P1（2026-12-07）：主区域创作页签的 send 句柄——主区域是 root-scoped 无
        // sessionId，故从 sessions.list 解析最近活跃会话（非 blank、updatedAt 最大），
        // 用该 sessionId 走与右栏页签同一条 conversation.send 通道。
        // 2026-12-07 修正（实证冷启动 list 快照为空）：基线拉取是异步的，注入期
        // 读快照必空——改为①注入期主动 refresh() 预热基线（幂等，复用 in-flight），
        // ②send 惰性解析（点击生成时才读快照；仍无会话 ⇒ 抛如实原因，表单上屏，
        // 不装"已发送"）。sessions 服务整体缺席才 send=null。
        function panelInjectCreate() {
          // 参考图两缝与右栏 panelInject 同源补齐（2026-12-08 用户实证主区域上传
          // 失败）：主区域创作页签缺 loadRefs/ingestRef ⇒ 上传/拍照必走"无接缝"
          // 错误分支。取数通道不另起：与右栏同一条 fetchList。
          const base = {
            panel: TAB_CREATE,
            load: makeLoader(TAB_CREATE),
            loadCaps: () => fetchList('config', { action: 'capabilities' }),
            loadRefs: () => fetchList('asset', { action: 'list', kind: 'image' }),
            ingestRef: (args) => fetchList('asset', args),
            // W5（2026-12-09）：主区域创作页签同样给场景数据缝句柄（与右栏 panelInject
            // 同源补齐——主区域是移动端主使用面，SceneStudio 缺它会整块"缝未接通"）。
            loadRemote: (m, a) => fetchList(m, a),
          };
          const sessions = safeGet(ctx, 'sessions');
          if (!sessions || typeof sessions.scope !== 'function' || !sessions.list) {
            console.warn('[media-panel] 主区域创作：sessions 服务缺席 ⇒ send=null');
            return { ...base, send: null };
          }
          // 预热会话基线（SessionsService.refresh()；幂等、复用 in-flight；缺席不硬求，
          // send 时再读快照）。
          try { if (typeof sessions.refresh === 'function') Promise.resolve(sessions.refresh()).catch(() => { /* 预热失败不挡惰性解析 */ }); } catch { /* 同上 */ }
          // 惰性解析最近活跃会话。快照形状实证（dsh-api-session-controller
          // SessionListState）：{ids, byId, phase}——**没有 items 字段**；行在
          // byId[id]（SessionSummary：id/blank/updatedAt），只有 ids 表达 Host
          // 列表成员资格（byId 还含 subagent 兜底行）。候选＝ids 成员中非 blank、
          // updatedAt 降序（最近的先来）。
          const resolveCandidates = () => {
            try {
              const snap = sessions.list.getSnapshot();
              const ids = snap && Array.isArray(snap.ids) ? snap.ids : [];
              const byId = snap && snap.byId ? snap.byId : null;
              if (!byId) return [];
              const rows = ids.map((id) => byId[id]).filter((r) => r && !r.blank && r.id);
              rows.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
              return rows;
            } catch { return []; }
          };
          // 向单个会话发送：借作用域（缺席则 retainAgentScope 同步保留，send
          // 落定后 release，不留悬挂引用）→ conversation.send。
          const sendToOne = (row, text) => {
            let actx = sessions.scope(row.id);
            let ref = null;
            if (!actx && typeof sessions.retainAgentScope === 'function') {
              try { ref = sessions.retainAgentScope(row.id); actx = sessions.scope(row.id); } catch { ref = null; }
            }
            if (!actx) throw new Error(`会话 ${row.id} 作用域不可达`);
            let conversation = null;
            try { conversation = actx.get('conversation'); } catch { conversation = null; }
            if (!conversation || typeof conversation.send !== 'function') throw new Error('会话服务缺席——无法发送');
            const p = Promise.resolve(conversation.send(text));
            if (ref) p.catch(() => { /* release 路径不让错吞发送错 */ }).then(() => { try { ref.release(); } catch { /* 已释放 */ } });
            return p;
          };
          // 候选逐个试（2026-12-07 实证：最近会话常被另一浏览器开着，宿主拒
          // "writer-held"——按 updatedAt 顺序落到下一个可用会话；全部被占 ⇒
          // 汇总原因上屏，不装"已发送"）。
          const send = async (text) => {
            const candidates = resolveCandidates();
            let lastErr = null;
            // writer-held 是**异步**拒绝（宿主在写句柄检查后才抛）⇒ 逐个 await。
            for (const row of candidates.slice(0, 5)) {
              try { await sendToOne(row, text); return { sessionId: row.id, created: false }; } catch (e) { lastErr = e; }
            }
            // 全被占（宿主单写者：别处开着的会话写不进，SessionAlreadyOwnedError）
            // ⇒ 建专属新会话承载创作指令（2026-12-07 实证）。建会话也失败 ⇒
            // 汇总如实原因上屏，不装"已发送"。
            if (typeof sessions.create !== 'function') {
              throw lastErr || new Error('没有可用会话，且 sessions.create 缺席');
            }
            let createdId = null;
            try { createdId = await sessions.create(); } catch (e) {
              throw new Error(`近期会话均被其它窗口占用（${String((lastErr && lastErr.message) || lastErr || '未知')}），新建会话亦失败：${String((e && e.message) || e)}`);
            }
            await sendToOne({ id: createdId }, text);
            return { sessionId: createdId, created: true };
          };
          return { ...base, send };
        }

        // ④ 右栏页签：tab type 定义（ctx.sidebarRightTabs.register）+
        //    body/title 槽位注册（key＝定义 id，与 m11-criteria 钉死的
        //    assets/queue/services/models 一致；P0 增 create）。
        for (const def of TAB_DEFS) {
          ctx.effect(() => tabs.register({
            id: `${PLUGIN_ID}:${def.id}`, kind: def.kind, title: () => def.title,
          }), `media-client:tab(${def.id})`);
          ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
            name: 'sidebar.right.pane.tab', key: def.id, id: `${PLUGIN_ID}:tab(${def.id})`, locale: LOCALE_NS,
            // session-scoped 槽位：inject 工厂收 (sessionId, actions)。创作页签用
            // sessionId 解析会话；其余页签忽略。判据环境无参 ⇒ sessionId=undefined。
            inject: (sessionId) => panelInject(def.id, sessionId),
          }, (props) => h(MediaTabBody, props))), `media-client:tab-body(${def.id})`);
          ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
            name: 'sidebar.right.pane.tab.title', key: def.id, id: `${PLUGIN_ID}:tab-title(${def.id})`, locale: LOCALE_NS,
          }, (props) => h(MediaTabTitle, { ...props, panel: def.id }))), `media-client:tab-title(${def.id})`);
        }

        // ⑤ Settings 三页（settings.section，list 槽位；经 settings.section.view
        //    factory 渲染）。页 id 用判据钉死的裸名 provider / fleet / quota
        //    （lead 契约裁决 2026-12-05；宿主注册描述符只要求 id 字符串，无前缀
        //    硬约束 —— settings.section 的 registration 面现取为 {id, order, label}）。
        for (const page of SETTINGS_IDS) {
          ctx.effect(() => ctx.slots.inject('settings.section', () => ctx.slots.register({
            name: 'settings.section', id: page, order: 50, locale: LOCALE_NS,
            label: () => (page === 'provider' ? DICT.zh.providersSection : page === 'fleet' ? DICT.zh.fleetSection : DICT.zh.quotaSection),
            // 功能 B（2026-12-07）：provider 页升级为可编辑——inject 工厂给 load 句柄
            // （走 config remote 方法取 provider/模型/凭据三段），CRUD 由 ConfigSettingsPage
            // 有状态外壳负责（保存后 refresh 重拉）。
            // P1-8（2026-12-08）：fleet/quota 页从 data:null 摆设升级为真取数——
            // 同一条 config 数据缝加 fleet/quota 两个只读 action（Host configApi），
            // 页面组件自带 load 句柄（有状态外壳挂载即拉 + 刷新按钮重拉）。
            inject: () => (page === 'provider'
              ? { page, data: null, load: () => fetchList('config', { action: 'list' }), mutate: (action, args) => fetchList('config', { action, ...(args || {}) }), refresh: () => {} }
              : { page, data: null, load: () => fetchList('config', { action: page }), refresh: () => {} }),
          }, (props) => h(MediaSettingsPage, props))), `media-client:settings(${page})`);
        }

        // ⑥ provider 凭据卡（settings.models.provider-card，keyed；key＝本插件
        //    的 settings 命名空间，m11-criteria 要求 ≥1 张）。
        ctx.effect(() => ctx.slots.inject('settings.models.provider-card', () => ctx.slots.register({
          name: 'settings.models.provider-card', key: CREDENTIAL_CARD_KEY, id: `${PLUGIN_ID}:credential-card`, locale: LOCALE_NS,
          // P1-8（2026-12-08）：凭据卡从 data:null 摆设升级为真取数——config{action:'list'}
          // 的 credentials 段（Host 逐 ref 报 configured 态，密钥本体永不回显）。
          inject: () => ({ data: null, load: () => fetchList('config', { action: 'list' }) }),
        }, (props) => h(MediaCredentialCard, props))), 'media-client:credential-card');

        // ⑦ composer dock 轻控件（conversation.composer.dock，list 槽位）。
        // P1-8（2026-12-08）：dock 计数从 data:null"永远未知"升级为真取数——
        // 与 queue 页签同一条 job{action:'list'} 通道（不另起数据源）。有状态外壳
        // 挂载即拉 + 60s 静默刷新（dock 是常驻轻控件，不能等用户换页签才更新）；
        // MediaDockPill 保持纯函数（判据直喂 data 的钉死语义不动），外壳只喂 data。
        ctx.effect(() => ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock', id: DOCK_ID, order: 10, locale: LOCALE_NS,
          // 批次 E（2026-12-08）：open 句柄——layout 在场 ⇒ 点药丸打开主区域媒体页
          // （与"返回会话"同款 layout.selectPanel 机制）；缺席 ⇒ null，药丸纯展示。
          inject: () => {
            const layoutNow = safeGet(ctx, 'layout');
            return {
              data: null,
              load: () => fetchList('job', { action: 'list' }),
              open: layoutNow && typeof layoutNow.selectPanel === 'function' ? () => layoutNow.selectPanel(LEFT_PANEL_ID) : null,
            };
          },
        }, (props) => h(MediaDockShell, props))), 'media-client:dock');

        // ⑧ 左侧栏入口 + 主区域媒体页（2026-12-06 用户需求；机制经
        //    dsh-client-ui-sidebar / dsh-client-ui-layout 源码实证）：
        //    · 宿主 SidebarRoot 按 entriesOfSlot('sidebar.panellist') 收
        //      {id, order, label} 排序投影，按钮归宿主所有，点击调
        //      layout.selectPanel(id)；图标组件收 ownerProps {size, active}
        //      （active 不消费 —— 官方 PluginsPanelIcon 同范式，选中态由宿主行样式呈现）。
        //    · MainPanel 按 entryKey=activePanelId 派发 `main` keyed 槽位；
        //      selectPanel 核验 entries('main').some(key===id) —— panellist 的 id
        //      与 main 的 key 必须逐字相等（LEFT_PANEL_ID），否则 "not registered"。
        //    · 返回会话走 layout.selectPanel(null)（LayoutController：activePanelId=
        //      null ⇒ entryKey 回落 'conversation'）；layout 缺席（Node 判据环境）
        //      时按钮不渲染、不抛错。
        ctx.effect(() => ctx.slots.inject(LEFT_PANEL_SLOT, () => ctx.slots.register({
          name: LEFT_PANEL_SLOT, id: LEFT_PANEL_ID, order: 60, locale: LOCALE_NS,
          label: () => DICT.zh.panelTitle,
        }, (props) => h(MediaNavIcon, props))), 'media-client:left-nav');

        // 主区域媒体页：五分区（创作/资产/队列/服务/模型）复用右栏页签的同一批纯渲染
        // 组件（MediaTabBody→CreatePanel/QueuePanel 等），数据经 panelInject 闭包走与右栏页签
        // 同一条 Host 通道（不另起数据源）；头部刷新按钮重拉四路，"返回会话"走
        // layout.selectPanel(null)。layout 在 inject 工厂里现取（槽位渲染期，
        // 宿主必已就绪）；缺席（Node 判据环境）时按钮不渲染、不抛错。
        // P1（2026-12-07 用户截图实证）：创作页签加入主区域——用户主要在移动端主区域
        // 使用，右栏 session-scoped 页签不可见。主区域是 root-scoped 无 sessionId，
        // 故从 sessions.list 解析最近活跃会话，喂 send 句柄。
        ctx.effect(() => ctx.slots.inject(MAIN_SLOT, () => ctx.slots.register({
          name: MAIN_SLOT, key: LEFT_PANEL_ID, id: `${PLUGIN_ID}:media-page`, locale: LOCALE_NS,
          inject: () => {
            const layoutNow = safeGet(ctx, 'layout');
            // sections 每项含 {panel, load}（panelInject）；MediaPage 把 load 透传给
            // MediaTabBody 取数。页级刷新由 MediaPage 内部 remount 触发（换 key 重跑
            // useEffect），故这里不再提供 refresh（旧版 s.refresh() 调不存在的方法会抛）。
            // 创作页签：主区域无 sessionId，从 sessions.list 解析最近活跃会话。
            const secs = TAB_DEFS.map((def) => {
              if (def.id === TAB_CREATE) return panelInjectCreate();
              return panelInject(def.id);
            });
            return {
              sections: secs,
              back: layoutNow && typeof layoutNow.selectPanel === 'function' ? () => layoutNow.selectPanel(null) : null,
            };
          },
        }, (props) => h(MediaPage, props))), 'media-client:media-page');
      },
    };

    // optional 服务的非抛查询：cordis 对未声明 inject 的服务访问会抛
    // "cannot get property without inject"，reflect.get(name, false) 是
    // 非抛面（拿不到返回 undefined）。任何异常都吞成 undefined。
    function safeGet(ctx, name) {
      try {
        if (ctx && ctx.reflect && typeof ctx.reflect.get === 'function') return ctx.reflect.get(name, false);
      } catch { /* 查询失败＝服务不在 */ }
      return undefined;
    }
  },
});