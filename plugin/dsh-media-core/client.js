// dsh-media-core · Client UI 半（M0-19 行内联/评审卡 + M1-11 右栏页签/Settings/dock）
// ────────────────────────────────────────────────────────────────────────────
// 浏览器 artifact：`window.__ModuleLoader__.load({ id, factory(require){…} })`
// （templates/decoration/client.js 范式）。factory 只从浏览器模块表取 `react`，
// **不 require 任何宿主 Client 包**（判据：零 require('@deepseek-ai/\u002a')）。
//
// 占用面（槽位实名 2026-12-05 经 cordis_inspect client/Slots/listSubTree 现取现核，
// docs/build-plan-m0.md Day 25 要求；与实时不符即停等，不照抄文档）：
//   ① `tool.call.toolview`（keyed by wire name，scope session）：四个 media_* 工具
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
    const TOOL_NAMES = ['media_generate', 'media_job', 'media_asset', 'media_service'];
    const REVIEW_VERBS = ['accept', 'reroll', 'variation', 'publish', 'retry-with-model'];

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
    const REMOTE_METHODS = ['job', 'asset', 'service', 'config'];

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

    const DICT = {
      en: {
        thumbnail: 'image asset', audio: 'audio asset', video: 'video first frame',
        pending: 'awaiting artifact…', progress: 'progress',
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
        createVariants: 'Variants', createQuality: 'Quality', createSubmit: 'Generate',
        createSubmitting: 'Sending to session…', createSent: 'Request sent to this conversation — confirm the approval card to run, then track progress in the Queue tab.',
        createSentCreated: 'Recent conversations are busy — request sent to a new media session. Confirm the approval card there to run, then track progress in its Queue tab.',
        createSendFailed: 'Send failed', createNoSession: 'No active session — open a conversation first.',
        // 2026-12-07：注册表驱动的类型/后端选择
        createProvider: 'Provider', createAuto: 'Auto (pick by kind)',
        createModel: 'Model', createModelAuto: 'Default (provider registered)',
        // P1-1（2026-12-08）：扩字段——providerParams 动态参数 / 构图 / seed
        createParamsTitle: 'Provider parameters', createCompositionTitle: 'Composition (video)',
        createAspect: 'Aspect', createAspectAuto: 'Default', createDuration: 'Duration (ms)', createShots: 'Shots', createSeed: 'Seed',
        createNoCaps: 'No provider registered yet — add one under Settings → Providers. Kinds shown are fallback candidates only.',
        createCapsFailed: 'Capability lookup failed — kind list may be stale', createCapsOffline: 'Capability feed not connected — kind list is a fallback candidate set.',
        createHint: 'Fills this conversation as a media_generate request; the approval card (egress/cost) still requires your confirmation. Track progress in the Queue tab.',
        settingsTitle: 'Media', providersSection: 'Providers', fleetSection: 'Fleet', quotaSection: 'Quota',
        fleetSource: 'data source: {s}',
        refresh: 'Refresh', noData: 'No data yet (data source not connected)', emptyList: 'Empty list',
        summaryPending: 'summary not fetched', truncated: 'list truncated',
        totalLabel: 'total: {n}', cachedLabel: 'cached: {v}',
        downloadLabel: 'Download', previewLabel: 'Preview', playbackNote: 'Online playback', noPreview: 'No preview',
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
        // dock 紧凑化（2026-12-06 用户裁决：手机端挤压，只留图标+计数）：
        // dockQueue 不再作可见文本，改作无障碍标签（aria-label）；可见文案＝图标+数字
        dockQueue: 'media queue',
        panelTitle: 'Media', backToChat: 'Back to chat', mediaLabel: 'media',
        fieldMissing: 'unknown',
      },
      zh: {
        thumbnail: '图像产物', audio: '音频产物', video: '视频首帧',
        pending: '等待产物…', progress: '进度',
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
        createVariants: '变体数', createQuality: '质量', createSubmit: '生成',
        createSubmitting: '正在发送到会话…', createSent: '请求已送入本会话——在确认卡上点确认即开始生成；进度可到队列页签跟踪。',
        createSentCreated: '近期会话都被占用——请求已送入新建的创作会话，去该会话点确认卡即开始生成；进度可到该会话的队列页签跟踪。',
        createSendFailed: '发送失败', createNoSession: '没有活跃会话——请先打开一个对话。',
        // 2026-12-07：注册表驱动的类型/后端选择
        createProvider: 'Provider', createAuto: '自动（按类型选）',
        createModel: '模型', createModelAuto: '默认（provider 登记值）',
        // P1-1（2026-12-08）：扩字段——providerParams 动态参数 / 构图 / seed
        createParamsTitle: 'Provider 参数', createCompositionTitle: '构图（视频）',
        createAspect: '宽高比', createAspectAuto: '默认', createDuration: '时长（毫秒）', createShots: '分镜数', createSeed: '种子',
        createNoCaps: '尚无已注册 provider——请到 设置→Provider 凭据 添加；当前类型仅为兜底候选。',
        createCapsFailed: '能力清单获取失败——类型列表可能过期', createCapsOffline: '能力数据缝未接通——类型列表为兜底候选集。',
        createHint: '将向本会话填入一条 media_generate 请求；出网/费用确认卡仍需你手动确认。生成进度可到队列页签跟踪。',
        settingsTitle: '多媒体', providersSection: 'Provider 凭据', fleetSection: 'Fleet', quotaSection: '配额',
        fleetSource: '数据源：{s}',
        refresh: '刷新', noData: '暂无数据（数据源未接入）', emptyList: '空列表',
        summaryPending: '摘要未取回', truncated: '列表已截断',
        totalLabel: '总数：{n}', cachedLabel: '缓存：{v}',
        downloadLabel: '下载', previewLabel: '预览', playbackNote: '在线播放', noPreview: '无预览',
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
        dockQueue: '媒体队列',
        panelTitle: '媒体', backToChat: '返回会话', mediaLabel: '媒体',
        fieldMissing: '未知',
      },
    };

    // 工具 wire name → 行内联媒体形态（media_generate 按 spec.kind 分流在 M1；
    // M0-19 先按工具面定形：generate＝图像缩略，job＝视频首帧+进度，asset＝音频条，
    // service 无媒体形态 → pending 占位）。
    function mediaKindOf(name) {
      if (name === 'media_generate') return 'image';
      if (name === 'media_job') return 'video';
      if (name === 'media_asset') return 'audio';
      return 'pending';
    }

    // ── 组件 ──────────────────────────────────────────────────────────────
    // 行内联：媒体形态占位。真字节 URL 走 Host `ctx.webServer.register` 的
    // /media/objects/ 路由（src/index.mjs 已落，M1 接资源层）；本 M0-19 半只落
    // 渲染面与槽位占用，不猜内容、不出占位产物冒充成片（诚实产物纪律）。
    function MediaInline(props) {
      const kind = (props && props.kind) || 'pending';
      const label = DICT[(props && props.lang) || 'zh'];
      const box = {
        display: 'inline-flex', alignItems: 'center', gap: 6,
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: 6, padding: '2px 8px',
        background: 'var(--dsw-alias-bg-layer-1)',
        color: 'var(--dsw-alias-label-secondary)',
        fontSize: 12, lineHeight: '20px',
      };
      if (kind === 'image') {
        // 图像缩略：16px 方形占位（真缩略图由 attachment 呈现层经 tool.call.images 填）
        return h('span', { style: box, 'data-media-inline': 'image', title: label.thumbnail },
          h('span', {
            'aria-hidden': true,
            style: { width: 16, height: 16, borderRadius: 3, background: 'var(--dsw-alias-bg-layer-2)', border: '1px solid var(--dsw-alias-border-l2)', display: 'inline-block' },
          }),
          h('span', null, label.thumbnail));
      }
      if (kind === 'audio') {
        // 音频条：三条竖线示意波形（纯 React 元素，卸载即随组件消失）
        return h('span', { style: box, 'data-media-inline': 'audio', title: label.audio },
          h('span', { 'aria-hidden': true, style: { display: 'inline-flex', alignItems: 'flex-end', gap: 2, height: 14 } },
            [4, 9, 6].map((v, i) => h('i', {
              key: i,
              style: { width: 2, height: v, background: 'var(--dsw-alias-state-success-primary)', borderRadius: 1 },
            }))),
          h('span', null, label.audio));
      }
      if (kind === 'video') {
        // 视频首帧 + 进度：首帧占位 + 进度条（progress ∈ [0,1]，缺省 0；
        // 进度数据 M1 由 projection wire.view 下发，本层不折叠会话事件）
        const pct = Math.max(0, Math.min(1, Number(props && props.progress) || 0));
        return h('span', { style: box, 'data-media-inline': 'video', title: label.video },
          h('span', {
            'aria-hidden': true,
            style: { width: 24, height: 16, borderRadius: 3, background: 'var(--dsw-alias-bg-layer-2)', border: '1px solid var(--dsw-alias-border-l2)', display: 'inline-block' },
          }),
          h('span', {
            'aria-hidden': true,
            role: 'progressbar', 'aria-valuenow': Math.round(pct * 100), 'aria-valuemin': 0, 'aria-valuemax': 100,
            style: { width: 48, height: 4, borderRadius: 2, background: 'var(--dsw-alias-border-l2)', overflow: 'hidden', display: 'inline-block' },
          }, h('i', { style: { display: 'block', width: `${pct * 100}%`, height: '100%', background: 'var(--dsw-alias-state-warn-primary)' } })),
          h('span', null, label.progress));
      }
      return h('span', { style: box, 'data-media-inline': 'pending' }, label.pending);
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
              providerOptions.map((p) => h('option', { key: p, value: p }, p)))
            : h('input', { type: 'text', style: pickStyle, value: retryProvider, placeholder: label('createProvider'), onChange: (e) => setRetryProvider(e.target.value), 'data-media-retry-provider': true }),
          modelOptions.length
            ? h('select', { style: pickStyle, value: retryModel, onChange: (e) => setRetryModel(e.target.value), 'data-media-retry-model': true },
              h('option', { value: '' }, label('createModelAuto')),
              modelOptions.map((m) => h('option', { key: m, value: m }, m)))
            : h('input', { type: 'text', style: pickStyle, value: retryModel, placeholder: label('createModel'), onChange: (e) => setRetryModel(e.target.value), 'data-media-retry-model': true })),
        h('div', { style: row },
          h('button', { type: 'button', style: btnStyle(true), disabled: !canConfirm, onClick: confirmRetry, 'data-media-retry-confirm': true }, label('retryConfirm')),
          h('button', { type: 'button', style: btnStyle(false), onClick: () => setRetryOpen(false), 'data-media-retry-cancel': true }, label('retryCancel')))) : null;
      return h('div', { 'data-media-review': 'media.review', style: row },
        REVIEW_VERBS.map((verb) => h('button', {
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

    /** 布尔呈现：true/false 原样（yes/no），缺失才"未知"。 */
    function presentBool(v, t) {
      if (isMissing(v)) return unknownLabel(t);
      return v ? 'yes' : 'no';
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

    /** 一条记录行：fields 与 list 返回字段逐字对应；render 可选（逐字段定制呈现）。 */
    function recordRow(fields, row, t, render) {
      return h('div', { style: PS.row, 'data-media-record': true },
        fields.map((f) => h('span', { key: f, style: PS.cell },
          h('span', { style: PS.key }, `${f}:`),
          h('span', { style: PS.val }, render ? render(f, (row || {})[f]) : present((row || {})[f], t)))));
    }

    /** 消息位（truncated/total/cached/note 这类非记录字段）：只在有值时呈现。 */
    function messageLine(v, t, render) {
      if (isMissing(v)) return null;
      return h('div', { style: PS.meta }, render ? render(v, t) : String(v));
    }

    /** 刷新按钮：只调注入的 refresh 回调（apply 世界收口），不自拼 RPC。 */
    function refreshButton(t, refresh) {
      return h('button', {
        type: 'button', style: PS.btn, 'data-media-refresh': true,
        onClick: () => { if (typeof refresh === 'function') refresh(); },
      }, typeof t === 'function' ? t('refresh') : DICT.zh.refresh);
    }

    const tk = (t, key) => (typeof t === 'function' ? String(t(key)) : (DICT.zh[key] || key));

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
      return h('div', { style: PS.root, 'data-media-panel': 'queue' },
        h('div', { style: PS.head },
          h('span', { style: PS.title }, tk(t, 'queueTitle')),
          refreshButton(t, props && props.refresh)),
        jobs === null
          ? h('div', { style: PS.empty }, tk(t, 'noData'))
          : jobs.length === 0
            ? h('div', { style: PS.empty }, tk(t, 'emptyList'))
            : jobs.map((job, i) => {
              const cs = job && job.runId ? cancelState[job.runId] : null;
              const cancellable = !!(cancelJob && job && !TERMINAL_STATES.has(job.state));
              return h('div', { key: (job && job.runId) || i, style: { display: 'flex', flexDirection: 'column', gap: 4 } },
                recordRow(['runId', 'state', 'kind', 'provider', 'externalId', 'updatedAt'], job, t),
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
        messageLine(payload && payload.truncated, t, (v) => tk(t, 'truncated')));
    }

    // 功能 A（2026-12-07）：按 mime 选预览/播放元素。image→<img> 缩略；audio→<audio controls>；
// video→<video controls>；其余→null（不编预览）。url 是内容寻址 /media/objects/<assetId>，
// 浏览器经隧道带会话取字节（Host 侧 publishGate 自校验 visibility）。
function assetPreview(item, t) {
      const url = item && item.objectUrl;
      const mime = (item && item.mime) || '';
      if (!url) return null;
      const mediaStyle = { maxWidth: '100%', maxHeight: 220, borderRadius: 6, border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsw-alias-bg-layer-1)' };
      if (mime.indexOf('image/') === 0) {
        return h('img', { src: url, alt: tk(t, 'previewLabel'), loading: 'lazy', style: mediaStyle, 'data-media-asset-preview': 'image' });
      }
      if (mime.indexOf('audio/') === 0) {
        return h('audio', { src: url, controls: true, preload: 'metadata', style: { width: '100%' }, 'data-media-asset-preview': 'audio' });
      }
      if (mime.indexOf('video/') === 0) {
        return h('video', { src: url, controls: true, preload: 'metadata', style: mediaStyle, 'data-media-asset-preview': 'video' });
      }
      return h('span', { style: PS.meta }, tk(t, 'noPreview'));
    }

    // ── Assets 页签（media_asset{action:"list"} :341-352 + {action:"get"} :325-339）
    // list 返回只有 assetIds[] 与 total：列表行渲染 assetId，total 进消息位。
    // 单项 summary 经 get 取回后渲染（mime/bytes/width/height/durationMs/sha256/
    // truth/compliance 逐字）；未取回前该行只有 id + summaryPending，不编摘要。
    function AssetPanel(props) {
      const t = props && props.t;
      const payload = props && props.data;
      const summaries = (props && props.summaries) || null;
      const ids = payload && Array.isArray(payload.assetIds) ? payload.assetIds : null;
      return h('div', { style: PS.root, 'data-media-panel': 'assets' },
        h('div', { style: PS.head },
          h('span', { style: PS.title }, tk(t, 'assetsTitle')),
          refreshButton(t, props && props.refresh)),
        ids === null
          ? h('div', { style: PS.empty }, tk(t, 'noData'))
          : ids.length === 0
            ? h('div', { style: PS.empty }, tk(t, 'emptyList'))
            : (function () {
              // 功能 A（2026-12-07）：优先用 list 附带的 items（含 mime/kind/objectUrl），
              // 无 items（旧契约/判据环境）退回 assetIds + summaries。每条渲染：
              // assetId 文本 + 按 mime 选 <img>/<audio>/<video> 预览/播放 + 下载链接。
              const items = payload && Array.isArray(payload.items) ? payload.items : null;
              const entries = items
                ? items.map((it) => ({ id: it.assetId, item: it }))
                : ids.map((id) => ({ id, item: null }));
              return entries.map(({ id, item }) => {
                const has = summaries && Object.prototype.hasOwnProperty.call(summaries, id);
                const summary = has ? summaries[id] : undefined;
                const url = item && item.objectUrl ? item.objectUrl : null;
                const mime = (item && item.mime) || '';
                const isPlayable = mime.indexOf('audio/') === 0 || mime.indexOf('video/') === 0;
                return h('div', { key: id, style: { display: 'flex', flexDirection: 'column', gap: 6 } },
                  h('div', { style: PS.cell },
                    h('span', { style: PS.val, 'data-media-asset': id }, String(id))),
                  url ? assetPreview(item, t) : null,
                  h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
                    url ? h('a', { href: url, download: id, style: PS.btn, 'data-media-asset-download': id }, tk(t, 'downloadLabel')) : null,
                    url && isPlayable ? h('span', { style: PS.meta }, tk(t, 'playbackNote')) : null,
                    has ? null : h('span', { style: PS.meta }, tk(t, 'summaryPending'))),
                  has
                    ? recordRow(['mime', 'bytes', 'width', 'height', 'durationMs', 'sha256', 'truth', 'compliance'], summary, t, (f, v) => {
                      if (f === 'compliance') return complianceCell(v, t);
                      return present(v, t);
                    })
                    : null);
              });
            })(),
        messageLine(payload && payload.total, t, (v) => tk(t, 'totalLabel').replace('{n}', String(v))));
    }

    function complianceCell(v, t) {
      if (isMissing(v)) return unknownLabel(t);
      if (typeof v !== 'object') return present(v, t);
      return h('span', null,
        h('span', { style: PS.cell }, h('span', { style: PS.key }, 'aiLabel:'), h('span', { style: PS.val }, present(v.aiLabel, t))),
        h('span', { style: PS.cell }, h('span', { style: PS.key }, 'watermark:'), h('span', { style: PS.val }, present(v.watermark, t))),
        h('span', { style: PS.cell }, h('span', { style: PS.key }, 'visibility:'), h('span', { style: PS.val }, present(v.visibility, t))));
    }

    // ── Services 页签（media_service{action:"list"}，:389-395）──────────────
    // 记录字段：id / provider / running / endpoint / lanes / observationOnly /
    // containment / mode（逐字，2026-12-08 补 mode 与 m1_ui 锚点对齐——Host 恒下发，
    // UI 渲染它才守"锚点=UI 可渲染字段"的契约）。containment 的 'unverified' 是
    // Host 下发的合法值，原样呈现；endpoint/lanes/mode 缺失走"未知"。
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
      return h('div', { style: PS.root, 'data-media-panel': 'services' },
        h('div', { style: PS.head },
          h('span', { style: PS.title }, tk(t, 'servicesTitle')),
          refreshButton(t, props && props.refresh)),
        services === null
          ? h('div', { style: PS.empty }, tk(t, 'noData'))
          : services.length === 0
            ? h('div', { style: PS.empty }, tk(t, 'emptyList'))
            : services.map((svc, i) => {
              const id = (svc && svc.id) || null;
              const ps = id ? probeState[id] : null;
              const ls = id ? lifecycleState[id] : null;
              // mode=managed（launch 在场）⇒ 起停按钮；external 只连已有端点，不起停。
              const managed = !!(svc && svc.mode === 'managed');
              return h('div', { key: id || i, style: { display: 'flex', flexDirection: 'column', gap: 4 } },
                recordRow(['id', 'provider', 'running', 'endpoint', 'lanes', 'observationOnly', 'containment', 'mode'], svc, t, (f, v) => {
                  if (f === 'running' || f === 'observationOnly') return presentBool(v, t);
                  return present(v, t);
                }),
                svcAction && id
                  ? h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
                    h('button', {
                      type: 'button', style: { ...PS.btn, opacity: ps && ps.busy ? 0.6 : 1 },
                      disabled: !!(ps && ps.busy),
                      onClick: () => doProbe(id), 'data-media-svc-probe': id,
                    }, ps && ps.busy ? tk(t, 'svcProbing') : tk(t, 'svcProbe')),
                    managed
                      ? h('button', {
                        type: 'button', style: { ...PS.btn, opacity: ls && ls.busy ? 0.6 : 1 },
                        disabled: !!(ls && ls.busy),
                        onClick: () => doLifecycle(id, 'start'), 'data-media-svc-start': id,
                      }, ls && ls.busy ? tk(t, 'svcStarting') : tk(t, 'svcStart'))
                      : null,
                    managed
                      ? h('button', {
                        type: 'button', style: { ...PS.btn, opacity: ls && ls.busy ? 0.6 : 1 },
                        disabled: !!(ls && ls.busy),
                        onClick: () => doLifecycle(id, 'stop'), 'data-media-svc-stop': id,
                      }, ls && ls.busy ? tk(t, 'svcStarting') : tk(t, 'svcStop'))
                      : null,
                    ps && !ps.busy && ps.text
                      ? h('span', { style: { fontSize: 11, color: ps.ok ? 'var(--dsw-alias-label-secondary)' : 'var(--dsw-alias-status-error, #e55)' }, 'data-media-svc-probe-result': id }, ps.text)
                      : null,
                    ls && !ls.busy && ls.text
                      ? h('span', { style: { fontSize: 11, color: ls.ok ? 'var(--dsw-alias-label-secondary)' : 'var(--dsw-alias-status-error, #e55)' }, 'data-media-svc-lifecycle-result': id }, ls.text)
                      : null)
                  : null);
            }));
    }

    // ── Models 页签（media_service{action:"models"}，:404-408）──────────────
    // 记录字段：model / sha256 / present / bytes / lastSeenAt（逐字）。
    // 消息位：cached（Host 恒 false，有值才渲染）、note（空表说明，有值才渲染）。
    function ModelsPanel(props) {
      const t = props && props.t;
      const payload = props && props.data;
      const models = payload && Array.isArray(payload.models) ? payload.models : null;
      return h('div', { style: PS.root, 'data-media-panel': 'models' },
        h('div', { style: PS.head },
          h('span', { style: PS.title }, tk(t, 'modelsTitle')),
          refreshButton(t, props && props.refresh)),
        models === null
          ? h('div', { style: PS.empty }, tk(t, 'noData'))
          : models.length === 0
            ? h('div', { style: PS.empty }, tk(t, 'emptyList'))
            : models.map((m, i) => h('div', { key: (m && m.model) || i, style: { display: 'flex', flexDirection: 'column', gap: 4 } },
              recordRow(['model', 'sha256', 'present', 'bytes', 'lastSeenAt'], m, t, (f, v) => {
                if (f === 'present') return presentBool(v, t);
                return present(v, t);
              }))),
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
    const CREATE_KINDS_FALLBACK = ['image', 'music', 'video', 'voice', 'train'];
    const CREATE_QUALITIES = ['draft', 'standard', 'high'];
    // 构图宽高比 8 档（镜像 src/tools/schema.mjs ASPECTS，逐字对齐；客户端零依赖
    // 不能 import 宿主 ESM，故此处持一份并注释钉死同源——schema 改这里必须跟改）。
    const CREATE_ASPECTS = ['1:1', '4:3', '3:4', '16:9', '9:16', '3:2', '2:3', '21:9'];
    // providerParams 数值白名单：declaredParams 只下发键名（无类型），UI 无法凭空知道
    // 某键是数值还是字符串。只对**确定是整数**的键渲染 number 输入并转 int（错配会被
    // normalizeSpec 的 num() 响亮拒，不静默）；其余键一律按字符串下发。'model' 不走这里
    // （已有专用模型下拉，避免重复入口）。
    const CREATE_NUMERIC_PARAMS = new Set(['steps', 'seed', 'batch', 'batch_size', 'inference_steps', 'width', 'height', 'duration_s', 'frameRate', 'audioFrames', 'audioFrameRate']);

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
      const [quality, setQuality] = useState('standard');
      // P1-1（2026-12-08）：扩字段——构图（按 kind 条件显示）+ seed + providerParams 动态参数。
      const [aspect, setAspect] = useState('');
      const [durationMs, setDurationMs] = useState('');
      const [shots, setShots] = useState('');
      const [seed, setSeed] = useState('');
      const [pparams, setPparams] = useState({}); // providerParams 逃生舱（按 declaredParams 动态渲染）
      const [status, setStatus] = useState(null); // null | 'sending' | 'sent' | 'error'
      const [sentCreated, setSentCreated] = useState(false); // sent 是否落入新建的创作会话
      const [error, setError] = useState(null);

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

      const capList = caps && Array.isArray(caps.capabilities) ? caps.capabilities : [];
      const kindOptions = caps && Array.isArray(caps.kinds) && caps.kinds.length ? caps.kinds : CREATE_KINDS_FALLBACK;
      const providerOptions = [...new Set(capList.filter((c) => !kind || c.kind === kind).map((c) => c.provider))];
      const effectiveProvider = providerOptions.includes(provider) ? provider : '';
      // 模型下拉（2026-12-07）：只在生效 provider 声明了 'model' 参数时出现（comfyui
      // 固定配方不声明 ⇒ 不显示，不装样子）；选项＝media_models 登记实况。
      const effCap = capList.find((c) => c.provider === effectiveProvider && (!kind || c.kind === kind));
      const modelSupported = !!(effCap && Array.isArray(effCap.declaredParams) && effCap.declaredParams.includes('model'));
      const modelFeed = caps && Array.isArray(caps.models) ? caps.models : [];
      const modelOptions = [...new Set(modelFeed.map((m) => m && m.model).filter(Boolean))];
      // P1-1：providerParams 动态参数键（剔除 'model'——已有专用模型下拉，避免重复入口）。
      const pparamKeys = effCap && Array.isArray(effCap.declaredParams)
        ? effCap.declaredParams.filter((k) => k !== 'model')
        : [];

      const fieldStyle = { display: 'flex', flexDirection: 'column', gap: 4 };
      const labelStyle = { fontSize: 11, color: 'var(--dsw-alias-label-secondary)' };
      const inputStyle = { border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 6, background: 'var(--dsw-alias-bg-layer-1)', color: 'var(--dsw-alias-label-primary)', padding: '4px 8px', fontSize: 12, width: '100%', boxSizing: 'border-box' };
      const selectStyle = { ...inputStyle, cursor: 'pointer' };
      const textareaStyle = { ...inputStyle, minHeight: 60, resize: 'vertical', fontFamily: 'inherit' };

      // P1-1（2026-12-08）：构图块——只放当前 kind 真正有意义的键（video 才出
      // aspect/durationMs/shots；其余 kind 的构图键无消费方，塞了也是空跑）。
      // 值域与 normalizeSpec 对齐（durationMs 0..600000 整数、shots 1..64 整数、aspect 8 档枚举）。
      const buildComposition = () => {
        if (kind !== 'video') return null;
        const c = {};
        if (CREATE_ASPECTS.includes(aspect)) c.aspect = aspect;
        const d = parseInt(durationMs, 10);
        if (Number.isInteger(d) && d >= 0 && d <= 600000) c.durationMs = d;
        const s = parseInt(shots, 10);
        if (Number.isInteger(s) && s >= 1 && s <= 64) c.shots = s;
        return Object.keys(c).length ? c : null;
      };

      // providerParams：模型下拉的 model + 动态参数（数值白名单转 int，其余按字符串；
      // 空值一律不下发）。未声明的键到不了这里（UI 只渲染 declaredParams），但即便误填
      // 也会被 normalizeSpec 响亮拒——不静默。
      const buildProviderParams = () => {
        const pp = {};
        if (modelSupported && model) pp.model = model;
        for (const k of pparamKeys) {
          const raw = pparams[k];
          if (raw === undefined || raw === null || String(raw).trim() === '') continue;
          if (CREATE_NUMERIC_PARAMS.has(k)) {
            const n = parseInt(raw, 10);
            if (Number.isInteger(n)) pp[k] = n; // 非整数输入 ⇒ 不下发（不猜）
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
        const comp = buildComposition();
        if (comp) spec.composition = comp;
        const render = {};
        const v = parseInt(variants, 10);
        if (v >= 1 && v <= 8) render.variants = v;
        if (quality && quality !== 'standard') render.quality = quality;
        // seed：重试保真的锁定字段（0 是合法值，空串才跳过）。
        const sd = parseInt(seed, 10);
        if (seed !== '' && Number.isInteger(sd) && sd >= 0) render.seed = sd;
        if (Object.keys(render).length) spec.render = render;
        // 同参重试幂等键（clientRequestId）：内容哈希派生，同参重发不重复扣配额。
        // 留空即可——工具线缺省时按内容哈希兜底（idemKeyOf）。
        return spec;
      };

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
        if (!trimmed) { setError('prompt 不能为空'); setStatus('error'); return; }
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

      return h('div', { style: PS.root, 'data-media-panel': 'create' },
        h('div', { style: PS.head }, h('span', { style: PS.title }, tk(t, 'createTitle'))),
        h('div', { style: PS.meta }, tk(t, 'createHint')),
        // 类型（注册表驱动：kinds 来自已注册 provider 的能力实况）
        h('div', { style: fieldStyle },
          h('label', { style: labelStyle }, tk(t, 'createKind')),
          h('select', {
            style: selectStyle, value: kind, 'data-media-create-kind': true,
            // 换类型 ⇒ 清空 kind 专属构图值与 providerParams（declaredParams 随 kind/provider 变，
            // 旧值对新后端可能是未声明键 ⇒ 会被 BAD_SPEC 拒；清掉比留着撞墙干净）。
            onChange: (e) => { setKind(e.target.value); setAspect(''); setDurationMs(''); setShots(''); setPparams({}); },
          },
            kindOptions.map((k) => h('option', { key: k, value: k }, k)))),
        // Provider（按 kind 过滤；'' = 自动按 kind 选，不写死后端）
        h('div', { style: fieldStyle },
          h('label', { style: labelStyle }, tk(t, 'createProvider')),
          h('select', {
            style: selectStyle, value: effectiveProvider, 'data-media-create-provider': true,
            // 换后端 ⇒ 清空模型与动态参数（declaredParams 不同后端不同，防未声明键）。
            onChange: (e) => { setProvider(e.target.value); setModel(''); setPparams({}); },
          },
            h('option', { value: '' }, tk(t, 'createAuto')),
            providerOptions.map((p) => h('option', { key: p, value: p }, p)))),
        // 模型（仅 provider 声明 'model' 参数时出现；选项＝media_models 登记实况）
        modelSupported
          ? h('div', { style: fieldStyle },
            h('label', { style: labelStyle }, tk(t, 'createModel')),
            h('select', { style: selectStyle, value: model, onChange: (e) => setModel(e.target.value), 'data-media-create-model': true },
              h('option', { value: '' }, tk(t, 'createModelAuto')),
              modelOptions.map((m) => h('option', { key: m, value: m }, m))))
          : null,
        // P1-1：providerParams 动态参数（按生效 provider 的 declaredParams 渲染；数值白名单
        // → number 输入并转 int，其余按字符串。空值不下发；未声明键到不了这里）。
        pparamKeys.length
          ? h('div', { style: PS.section },
            h('div', { style: PS.sectionTitle }, tk(t, 'createParamsTitle')),
            h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 8 } },
              pparamKeys.map((k) => h('div', { key: k, style: fieldStyle },
                h('label', { style: labelStyle }, k),
                h('input', {
                  type: CREATE_NUMERIC_PARAMS.has(k) ? 'number' : 'text',
                  style: inputStyle, value: pparams[k] ?? '',
                  onChange: (e) => setPparams((prev) => ({ ...prev, [k]: e.target.value })),
                  'data-media-create-pparam': k,
                })))))
          : null,
        // 能力接通状态：未接通/空注册表如实说，不装样子。
        capsError
          ? h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-status-error, #e55)' }, 'data-media-create-caps-error': true }, `${tk(t, 'createCapsFailed')}: ${capsError}`)
          : caps && kindOptions.length && !caps.kinds.length
            ? h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)' }, 'data-media-create-caps-empty': true }, tk(t, 'createNoCaps'))
            : !loadCaps
              ? h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)' }, 'data-media-create-caps-offline': true }, tk(t, 'createCapsOffline'))
              : null,
        // Prompt
        h('div', { style: fieldStyle },
          h('label', { style: labelStyle }, tk(t, 'createPrompt')),
          h('textarea', { style: textareaStyle, value: prompt, placeholder: '…', onChange: (e) => setPrompt(e.target.value), 'data-media-create-prompt': true })),
        // 负面提示
        h('div', { style: fieldStyle },
          h('label', { style: labelStyle }, tk(t, 'createNegative')),
          h('input', { type: 'text', style: inputStyle, value: negative, onChange: (e) => setNegative(e.target.value), 'data-media-create-negative': true })),
        // P1-1：构图（仅 video 出形——aspect/durationMs/shots 是唯一有消费方的构图键；
        // 其余 kind 的构图键无 provider 消费，塞了是空跑，故不渲染）。
        kind === 'video'
          ? h('div', { style: PS.section },
            h('div', { style: PS.sectionTitle }, tk(t, 'createCompositionTitle')),
            h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 8 } },
              h('div', { style: fieldStyle },
                h('label', { style: labelStyle }, tk(t, 'createAspect')),
                h('select', { style: selectStyle, value: aspect, onChange: (e) => setAspect(e.target.value), 'data-media-create-aspect': true },
                  h('option', { value: '' }, tk(t, 'createAspectAuto')),
                  CREATE_ASPECTS.map((a) => h('option', { key: a, value: a }, a)))),
              h('div', { style: fieldStyle },
                h('label', { style: labelStyle }, tk(t, 'createDuration')),
                h('input', { type: 'number', min: 0, max: 600000, style: inputStyle, value: durationMs, placeholder: 'ms', onChange: (e) => setDurationMs(e.target.value), 'data-media-create-duration': true })),
              h('div', { style: fieldStyle },
                h('label', { style: labelStyle }, tk(t, 'createShots')),
                h('input', { type: 'number', min: 1, max: 64, style: inputStyle, value: shots, onChange: (e) => setShots(e.target.value), 'data-media-create-shots': true }))))
          : null,
        // 变体数 + 质量
        h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 } },
          h('div', { style: fieldStyle },
            h('label', { style: labelStyle }, tk(t, 'createVariants')),
            h('input', { type: 'number', min: 1, max: 8, style: inputStyle, value: variants, onChange: (e) => setVariants(e.target.value), 'data-media-create-variants': true })),
          h('div', { style: fieldStyle },
            h('label', { style: labelStyle }, tk(t, 'createQuality')),
            h('select', { style: selectStyle, value: quality, onChange: (e) => setQuality(e.target.value), 'data-media-create-quality': true },
              CREATE_QUALITIES.map((q) => h('option', { key: q, value: q }, q))))),
        // P1-1：seed（重试保真的锁定字段——同 seed 重跑可复现；0 是合法值，空串才跳过）。
        h('div', { style: fieldStyle },
          h('label', { style: labelStyle }, tk(t, 'createSeed')),
          h('input', { type: 'number', min: 0, style: inputStyle, value: seed, placeholder: '—', onChange: (e) => setSeed(e.target.value), 'data-media-create-seed': true })),
        // 提交按钮 + 状态
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
          h('button', {
            type: 'button', style: { ...PS.btn, opacity: status === 'sending' ? 0.6 : 1 },
            disabled: status === 'sending',
            onClick: handleSubmit, 'data-media-create-submit': true,
          }, status === 'sending' ? tk(t, 'createSubmitting') : tk(t, 'createSubmit')),
          status === 'sent' ? h('span', { style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)' } }, tk(t, sentCreated ? 'createSentCreated' : 'createSent')) : null,
          status === 'error' && error ? h('span', { style: { fontSize: 11, color: 'var(--dsw-alias-status-error, #e55)' } }, `${tk(t, 'createSendFailed')}: ${error}`) : null));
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
      if (data == null && error) {
        return h('div', { style: PS.root, 'data-media-error': panel || '' },
          h('div', { style: PS.title }, tk(t, panel === TAB_QUEUE ? 'queueTitle' : panel === TAB_ASSETS ? 'assetsTitle' : panel === TAB_SERVICES ? 'servicesTitle' : 'modelsTitle')),
          h('div', { style: PS.empty }, `数据获取失败：${error}`));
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
    const cfgInputStyle = { border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 6, background: 'var(--dsw-alias-bg-layer-1)', color: 'var(--dsw-alias-label-primary)', padding: '4px 8px', fontSize: 12, width: '100%', boxSizing: 'border-box' };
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
    function ProviderForm({ t, editing, onSubmit, onCancel }) {
      const [name, setName] = useState(editing?.name ?? '');
      const [spec, setSpec] = useState(editing?.spec ?? '');
      const [baseUrl, setBaseUrl] = useState(editing?.opts?.baseUrl ?? '');
      const [model, setModel] = useState(editing?.opts?.model ?? '');
      // launch（2026-12-07）：command 在场 ⇒ mode=managed ⇒ supervisor 可起停。
      // readyProbe 的 path/expect 是 fleet 台账的硬形状（path 必须 / 开头、expect
      // 必须 json.<字段路径>），缺席给缺省（fleet READY_PROBE_DEFAULT 同款）。
      const [cmd, setCmd] = useState(editing?.opts?.launch?.command ?? '');
      const [probePath, setProbePath] = useState(editing?.opts?.launch?.readyProbe?.path ?? '/');
      const [probeExpect, setProbeExpect] = useState(editing?.opts?.launch?.readyProbe?.expect ?? 'json.status');
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState(null);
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
        h('div', { style: cfgFieldStyle }, h('label', { style: cfgLabelStyle }, tk(t, 'cfgName')),
          h('input', { type: 'text', style: cfgInputStyle, value: name, onChange: (e) => setName(e.target.value), disabled: !!editing, 'data-media-cfg-name': true })),
        h('div', { style: cfgFieldStyle }, h('label', { style: cfgLabelStyle }, tk(t, 'cfgSpec')),
          h('input', { type: 'text', style: cfgInputStyle, value: spec, onChange: (e) => setSpec(e.target.value), placeholder: '@local/dsh-media-core/providers/music/provider', 'data-media-cfg-spec': true })),
        h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 } },
          h('div', { style: cfgFieldStyle }, h('label', { style: cfgLabelStyle }, tk(t, 'cfgBaseUrl')),
            h('input', { type: 'text', style: cfgInputStyle, value: baseUrl, onChange: (e) => setBaseUrl(e.target.value), placeholder: 'http://127.0.0.1:8900', 'data-media-cfg-baseurl': true })),
          h('div', { style: cfgFieldStyle }, h('label', { style: cfgLabelStyle }, tk(t, 'cfgModel')),
            h('input', { type: 'text', style: cfgInputStyle, value: model, onChange: (e) => setModel(e.target.value), 'data-media-cfg-model': true }))),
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

    /** 模型登记表单。 */
    function ModelForm({ t, onSubmit, onCancel }) {
      const [model, setModel] = useState('');
      const [sha256, setSha256] = useState('');
      const [bytes, setBytes] = useState('');
      const [licenseUsage, setLicenseUsage] = useState('unknown');
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState(null);
      const submit = () => {
        setBusy(true); setError(null);
        Promise.resolve(onSubmit({ model: model.trim(), sha256: sha256.trim(), bytes: bytes.trim() ? Number(bytes) : null, licenseUsage: licenseUsage === 'unknown' ? null : licenseUsage }))
          .then(() => setBusy(false))
          .catch((e) => { setBusy(false); setError(e && e.message ? String(e.message) : String(e)); });
      };
      return h('div', { style: PS.row, 'data-media-cfg-model-form': true },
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
      const set = () => {
        if (!value) return;
        setBusy(true);
        Promise.resolve(onSet(cred.ref, value)).then(() => { setValue(''); setBusy(false); refresh(); })
          .catch(() => setBusy(false));
      };
      return h('div', { key: cred.ref, style: PS.row, 'data-media-cfg-credential': cred.ref },
        h('span', { style: PS.cell }, h('span', { style: PS.key }, 'ref:'), h('span', { style: PS.val }, cred.ref)),
        h('span', { style: PS.cell }, h('span', { style: PS.key }, 'state:'),
          h('span', { style: PS.val }, cred.configured ? tk(t, 'credentialSet') : tk(t, 'credentialUnset'))),
        h('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
          h('input', { type: 'password', style: { ...cfgInputStyle, flex: 1 }, value, onChange: (e) => setValue(e.target.value), placeholder: 'secret…', autoComplete: 'off', 'data-media-cfg-secret': cred.ref }),
          cfgActionBtn(t, tk(t, 'cfgSave'), set, { busy: busy || !value }),
          cred.configured ? cfgActionBtn(t, tk(t, 'cfgRemove'), () => Promise.resolve(onUnset(cred.ref)).then(refresh), { danger: true }) : null));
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
          h('div', { style: cfgFieldStyle }, h('label', { style: cfgLabelStyle }, 'ref'),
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
        return Promise.resolve(m(action, args ?? {})).then(refresh);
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
          t, editing: null,
          onSubmit: (v) => call('saveProvider', v).then(() => setShowProviderForm(false)),
          onCancel: () => setShowProviderForm(false),
        }) : null,
        // ── provider 段 ──
        h('div', { style: PS.sectionTitle }, tk(t, 'cfgProviders')),
        providers === null
          ? h('div', { style: PS.empty }, tk(t, 'noData'))
          : providers.length === 0
            ? h('div', { style: PS.empty }, tk(t, 'emptyList'))
            : providers.map((p) => h('div', { key: p.name, style: { display: 'flex', flexDirection: 'column', gap: 4 } },
              recordRow(['name', 'spec', 'endpoint', 'state'], { name: p.name, spec: p.spec, endpoint: p.opts && p.opts.baseUrl, state: registered && registered.includes(p.name) ? tk(t, 'cfgRegistered') : tk(t, 'cfgNotRegistered') }, t),
              h('div', { style: { display: 'flex', gap: 6 } },
                cfgActionBtn(t, tk(t, 'cfgRemove'), () => call('removeProvider', { name: p.name }), { danger: true })))),
        // ── 模型段 ──
        h('div', { style: { ...PS.head, marginTop: 8 } },
          h('div', { style: PS.sectionTitle }, tk(t, 'cfgModels')),
          cfgActionBtn(t, tk(t, 'cfgAddModel'), () => setShowModelForm((v) => !v))),
        showModelForm ? h(ModelForm, {
          t,
          onSubmit: (v) => call('saveModel', v).then(() => setShowModelForm(false)),
          onCancel: () => setShowModelForm(false),
        }) : null,
        models === null
          ? h('div', { style: PS.empty }, tk(t, 'noData'))
          : models.length === 0
            ? h('div', { style: PS.empty }, tk(t, 'emptyList'))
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
      return h('span', {
        style: { ...PS.meta, display: 'inline-flex', gap: 3, alignItems: 'center', lineHeight: 1 },
        'data-media-dock': 'queue',
        'aria-label': `${tk(t, 'dockQueue')}${active === null ? ` ${unknownLabel(t)}` : ` ${active}`}`,
        title: `${tk(t, 'dockQueue')}${active === null ? ` ${unknownLabel(t)}` : ` ${active}`}`,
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
              // load 必传：MediaTabBody 靠 props.load 取数（旧版漏传 ⇒ 左栏媒体页永不取数）。
              // loadCaps/send 同必传（2026-12-07）：旧版显式挑 props 把创作页签的
              // 能力清单句柄与会话 send 句柄丢掉 ⇒ 主区域创作"能力数据缝未接通"、
              // 提交必报"无活跃会话"。句柄原样透传，缺席由组件如实降级。
              h(MediaTabBody, { panel: s.panel, data: s.data, load: s.load, loadCaps: s.loadCaps, send: s.send, refresh: s.refresh, svcAction: s.svcAction, t })))));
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

        // ② 工具行内联：四个 media_* 工具各注册一个 keyed toolview（key = wire name）。
        //    注册挂在插件 ctx 上：插件卸载即移除（判据"卸载后槽位无占用"）。
        for (const name of TOOL_NAMES) {
          ctx.effect(() => ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
            name: 'tool.call.toolview', key: name, id: `${PLUGIN_ID}:${name}`, locale: LOCALE_NS,
          }, (props) => h(MediaInline, { ...props, kind: mediaKindOf(name), lang: 'zh' }))), `media-client:toolview(${name})`);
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

        // ══ M1-11 注册面 ══════════════════════════════════════════════════
        // 整块以右栏服务在场为前提（ctx.sidebarRightTabs，Web shell 必带；
        // cordis_inspect 2026-12-05 现取 rightbar.session → sidebar.right.pane.tab
        // 在册）。Node 验收环境（tools/accept 的模拟槽位）没有该服务 ⇒ 整块跳过：
        // M0-19 ui-slots 的占用形状断言（reg.toolviews 恰为四个 media_* key）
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
          const base = { panel, load: makeLoader(panel), loadCaps: () => fetchList('config', { action: 'capabilities' }) };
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
          const base = { panel: TAB_CREATE, load: makeLoader(TAB_CREATE), loadCaps: () => fetchList('config', { action: 'capabilities' }) };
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
          inject: () => ({ data: null, load: () => fetchList('job', { action: 'list' }) }),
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