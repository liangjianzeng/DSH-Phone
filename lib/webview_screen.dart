import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math' as math;

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter_inappwebview/flutter_inappwebview.dart';
import 'package:image_picker/image_picker.dart';
import 'package:lunar/lunar.dart';
import 'package:permission_handler/permission_handler.dart';
import 'package:receive_sharing_intent/receive_sharing_intent.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'artifact_recognizer.dart';
import 'artifact_viewer_screen.dart';
import 'auth_retry_guard.dart';
import 'config.dart';
import 'device_panel.dart';
import 'download_manager.dart';
import 'download_screen.dart';
import 'dsh_cookie.dart';
import 'github_screen.dart';
import 'host_monitor.dart';
import 'host_monitor_dashboard.dart';
import 'moon_astronomy.dart';
import 'moon_location.dart';
import 'moon_painter.dart';
import 'setup_screen.dart';
import 'asr/hold_to_talk.dart';
import 'sun_times.dart';
import 'task_notifier.dart';
import 'tunnel_diagnostics_screen.dart';
import 'tunnel_policy.dart';
import 'tunnel_service.dart';
import 'unsloth_screen.dart';
import 'weather_effects.dart';
import 'weather_service.dart';
import 'webview_bridges.dart';

/// 主界面：SSH 隧道就绪后，用 WebView 加载 DSH Web UI，并带缓存加速与设置入口。
///
/// 加载链路分两个阶段，均有可见反馈：
/// 1. SSH 隧道建立（连接中 → 已连接）；
/// 2. WebView 加载远程界面（进度条 + 阶段提示，超时/失败给出明确错误与重试）。
///
/// 支持最多 3 路 SSH 实例配置，顶部状态栏可自由切换激活实例。
class WebViewScreen extends StatefulWidget {
  const WebViewScreen({super.key});

  @override
  State<WebViewScreen> createState() => _WebViewScreenState();
}

class _WebViewScreenState extends State<WebViewScreen>
    with WidgetsBindingObserver {
  InAppWebViewController? _controller;

  // ---- 多实例配置 ----
  List<SSHConfig> _profiles =
      List.filled(SSHConfig.maxProfiles, const SSHConfig());
  int _activeIndex = 0;
  SSHConfig _config = const SSHConfig();

  // ---- 页面加载超时（秒），可配置，默认 60，最大 180 ----
  int _timeoutSeconds = SSHConfig.defaultTimeoutSeconds;

  // ---- 文件上传大小上限（MB），可配置，默认 10，范围 1~30 ----
  int _uploadMaxMb = SSHConfig.defaultUploadMaxMb;

  /// 隧道状态快照：唯一来源是 [TunnelService] 监督器的状态流。
  ///
  /// 这里刻意**不再**持有 `_reconnectCount` / `_maxReconnect` / `_reconnecting`：
  /// 旧实现在 UI 里数重连次数、5 次（共 30 秒）后永久放弃且不留任何定时器，
  /// 真实断线于是永远停在红色死错误页上。重试计划、退避、故障分类、探活全部
  /// 归 TunnelService 拥有，本界面只渲染，并额外提供"主动刷新"入口。
  TunnelState _tunnel = const TunnelState();
  StreamSubscription<TunnelState>? _tunnelSub;

  /// 兼容既有渲染分支的只读视图（`_buildBody` / 状态点仍按枚举分支）。
  TunnelStatus get _tunnelStatus => _tunnel.status;

  /// WebView 是否常驻在页面上。
  ///
  /// 一旦连上过就**不再因闪断而销毁**：旧实现 `_buildBody()` 按隧道状态切分支，
  /// 隧道一断整棵 WebView 被 dispose，SPA 状态全丢、重连后整站重载——移动网络
  /// 与 Tailscale 的抖动被放大成"每次都要重开一遍页面"，看起来就像"老是连不上"。
  /// 现在 WebView 常驻，异常用**非阻塞横幅**叠加提示（[_buildTunnelBanner]）。
  bool _webViewAlive = false;

  /// 顶栏刷新按钮的反馈节流：连点时不要刷屏 SnackBar。
  DateTime? _lastRefreshFeedback;

  /// 鉴权自愈的全部止损预算（Token 自动重试 / 端口搬运 / 连续失败总量）。
  ///
  /// 直接弹"Token 已失效"是误报式打扰——服务端刚重启、cookie 未续上都可能瞬时 401，
  /// 所以每条自愈路都要给一次机会；但**预算只能在正文验证干净时重新发放**，
  /// 否则 401 失败页会自己给自己发票，退化成无退避的疯狂刷页
  /// （2026-12-03 K90 真机 ≈20 次/秒，见 [AuthRetryGuard] 与 [_onPageLoadStop]）。
  final AuthRetryGuard _auth = AuthRetryGuard();

  /// 「本次加载是否已按 401 处理过」之外的一道账：cookie jar 里到底有没有
  /// DSH 登录 cookie。决定鉴权卡怎么把"Token 失效"与"Cookie 也过期了"说清楚——
  /// 两者都失效时唯一出路就是重填 Token，含糊不得。
  bool? _jarHasDshAuthCookie;

  /// **上次成功加载主文档时实际生效的本地端口**（= 那枚 DSH 登录 cookie 有效的端口）。
  ///
  /// DSH Web 的鉴权 cookie 名字是 `dsh-auth-<sha256("127.0.0.1:<端口>")>`，而浏览器发
  /// cookie 不看端口：隧道一换本地端口，远端按新端口算名字 → 查不到那颗 30 天 cookie →
  /// 只能靠 URL 上的 token 重签；token 又是 DSH 进程启动时生成的，服务器重启过一次，
  /// App 里存的就成了废 token，于是主文档 401、重试无解，只有杀进程把原端口腾回来才恢复。
  /// 界面据此区分"端口漂了"与"Token 真失效"：前者先把本地入口搬回这个端口，cookie 立刻
  /// 重新管用（见 [TunnelService.rebindLocalPort]），后者才要用户填 Token。
  int? _lastAuthorizedPort;

  /// 本次主文档加载是否收到过 HTTP 错误响应。`onLoadStop` 对 401 的鉴权失败页**同样会
  /// 触发**（Chromium 把错误页当正常文档渲染），不能拿它当"鉴权成功"的证据。
  bool _mainFrameHttpError = false;

  /// 已为哪些端口漂移尝试过"搬回原端口"由 [_auth] 统一记账（单格记忆拦不住两个
  /// 端口来回搬，见 [AuthRetryGuard.canRestorePort]）。

  /// 当前这张鉴权错误卡的原因是不是"端口漂移 + Cookie 随端口一起作废"。
  /// 决定标题与要不要把「重启应用」摆成主行动——那种情况杀进程才是真解，
  /// 让用户去改 Token 是把他骗上死路。
  bool _authPortDrift = false;

  /// 是否正在读 WebView 的 cookie jar 反查"活 cookie 属于哪个端口"。
  /// 读 jar 要跨到原生层，401 往往连着触发几次回调，不许并行跑第二遍。
  bool _authPortRecovering = false;

  /// 本页面最近一次 `connect()` 的序号。dispose 时若序号已被别的页面推进，说明
  /// 隧道已归属新页面（路由替换场景），此时绝不能断开。
  int _myConnectSeq = 0;

  /// 按住说话会话（长按语音按钮期间非 null；结束后置回 null）。
  HoldToTalkSession? _holdSession;

  /// 松手后的收声缓冲计时器：松手先等 [_voiceLinger] 再真正停止录音定稿，
  /// 避免用户"手比嘴快"（说完才松手）把句尾截断。
  Timer? _pendingVoiceEnd;

  /// 缓冲期内尚未定稿的会话（供 [_cancelPendingVoiceEnd] 丢弃/收尾）。
  HoldToTalkSession? _pendingVoiceSession;

  // ---- 页面缩放（CSS zoom，持久化保存比例）----
  static const String _zoomPrefKey = 'webview_zoom_scale';
  static const double _zoomMin = 0.6;
  static const double _zoomMax = 2.5;
  static const double _zoomStep = 0.1;

  /// 对话区左侧浮动缩放控件的开关键（持久化，默认关闭）。
  static const String _zoomControlsPrefKey = 'webview_zoom_controls_enabled';

  /// 对话区左侧相机入口的开关键（持久化，默认开启）。
  static const String _photoControlsPrefKey = 'webview_photo_controls_enabled';

  /// 对话区右侧语音输入入口的开关键（持久化，默认开启）。
  static const String _voiceControlsPrefKey = 'webview_voice_controls_enabled';

  /// 语音输入并入相机按钮的开关（持久化，默认关闭）：开启后隐藏右侧麦克风
  /// 浮动按钮，相机按钮叠加麦克风角标，短按相机（拍照/传图）、长按按住说话。
  static const String _voiceMergePrefKey = 'webview_voice_merge_to_camera';

  /// 天气动效开关（持久化，默认开启；WeatherService.enabled 同步启停查询）。
  static const String _weatherEffectsPrefKey = 'weather_effects_enabled';

  /// 日出日落联动开关（持久化，默认开启）：白天相机按钮显示全亮
  /// （月相暂停），夜间恢复真实月相；关闭则始终显示真实月相。
  static const String _sunSwitchPrefKey = 'moon_sun_switch_enabled';

  // ---- 工具类功能开关（设置页"工具"分类控制）----
  bool _devicePanelEnabled = true; // 原生顶栏「测试机设备」入口（默认显示）
  bool _hostMonitorEnabled = true; // 主机监控（默认开：采样并呈现曲线）
  bool _resourceViewEnabled = true; // 资源查看（默认开）
  bool _resourceDownloadEnabled = true; // 资源下载（默认开）
  bool _githubEnabled = false; // GitHub 仓库快捷访问（全局开关，默认关）

  /// 顶栏「刷新云」按钮（连接状态图标，点击=立即探活/重连）是否显示。
  ///
  /// 默认关闭：顶栏一行要挤模式切换 + 实例标签 + Unsloth + GitHub + 设置，
  /// 窄屏上多一个图标就可能把最右侧的「设置」挤出屏幕（见 [_buildTopBar]）。
  /// 关闭后连接状态仍由实例标签的状态点体现，隧道故障时横幅也自带
  /// 「立即重试」入口，因此隐藏按钮不会让人失去唯一的自救通道。
  bool _topbarRefreshEnabled = false;

  /// 缩放比例共享通知器：设置页可实时监听并展示。
  final ValueNotifier<double> _zoomScaleNotifier = ValueNotifier<double>(1.0);

  /// 对话区左侧浮动缩放控件是否显示（默认关闭，由设置页开关控制）。
  bool _zoomControlsEnabled = false;

  /// 对话区左侧相机入口是否显示（默认开启，由设置页开关控制）。
  bool _photoControlsEnabled = true;

  /// 对话区右侧语音输入入口是否显示（默认开启，由设置页开关控制）。
  bool _voiceControlsEnabled = true;

  /// 语音输入并入相机按钮（默认关闭，由设置页开关控制）：开启后隐藏右侧
  /// 麦克风按钮，相机按钮叠加麦克风角标，短按相机/长按说话。
  bool _voiceMergeToCamera = false;

  /// 天气动效是否显示（默认开启，由设置页开关控制）。
  bool _weatherEffectsEnabled = true;

  /// 日出日落联动是否开启（默认开启，由设置页开关控制）。
  bool _sunSwitchEnabled = true;

  // ---- 浮动控件可拖拽上下移动 ----
  // 位置以“像素”记录（相对对话区 Stack 的 top），拖拽时控件顶边跟随手指，
  // 避免“控件从手指下溜走→手势丢失→重新抓取→乱跳”的常见问题。

  /// 对话区 Stack 内可用高度（px），由 LayoutBuilder 填入（顶栏之下）。
  double _bodyHeight = 0;

  /// 缩放控件顶边 Y（相对 Stack，px），默认屏幕中央。
  double _zoomControlsTop = 0;

  /// 相机入口顶边 Y（相对 Stack，px）。默认底部往上约六分之一再上移约 1 厘米；
  /// 用户拖动过则下次进入按上次保存位置恢复（见 _photoPosTopPrefKey）。
  double _photoControlsTop = 0;

  /// 相机入口是否吸附在左侧边缘（false = 右侧）；松手时按水平位置吸附，
  /// 方便左右手操作（与语音入口一致）。
  bool _photoControlsOnLeft = true;

  /// 拖拽中相机入口的临时左侧 X（相对 Stack）；非拖拽时为 null。
  double? _photoControlsDragLeft;

  /// 语音入口顶边 Y（相对 Stack，px），默认与相机入口同高（右侧对称位置）。
  double _voiceControlsTop = 0;

  /// 语音入口是否吸附在左侧边缘（false = 右侧）；松手时按水平位置吸附，
  /// 方便左右手操作。
  bool _voiceControlsOnLeft = false;

  /// 拖拽中语音入口的临时左侧 X（相对 Stack）；非拖拽时为 null。
  double? _voiceControlsDragLeft;

  /// 拖拽抓手偏移：pan 起始时“手指 − 控件顶边/左边”，使控件始终跟随手指。
  double _zoomGripOffset = 0;
  double _photoGripOffset = 0;
  double _photoGripOffsetX = 0;
  double _voiceGripOffset = 0;
  double _voiceGripOffsetX = 0;

  /// 控件拖拽时顶边允许的最大值（Stack 高度 − 控件高度），保证不滑出屏外。
  static const double _zoomControlHeight = 120; // 3 图标 + 2 分隔，近似
  static const double _photoControlHeight = 48; // 圆形按钮 48×48
  static const double _photoControlWidth = 48; // 圆形按钮 48×48
  static const double _voiceControlHeight = 48; // 圆形麦克风按钮 48×48
  static const double _voiceControlWidth = 48; // 圆形麦克风按钮 48×48
  static const double _edgeGap = 8; // 吸附后距屏幕边缘的间距

  /// 相机入口位置持久化：顶边相对 Stack 高度的比例 + 吸附侧，
  /// 下次进入按最后拖动位置布局（纵向存比例，兼容不同屏高/键盘推挤）。
  static const String _photoPosTopPrefKey = 'photoControlsTopRatio';
  static const String _photoPosLeftPrefKey = 'photoControlsOnLeftEdge';

  /// 相机默认位置整体上移约 1 厘米（60dp）：默认顶边 = 底部起 5/6 处再上移。
  static const double _photoDefaultRaise = 60;

  /// 启动读取的上次保存的相机入口位置（null = 从未拖动过，用默认值）。
  double? _savedPhotoTopRatio;
  bool? _savedPhotoOnLeft;

  /// 相机入口当前左侧 X（非拖拽时按吸附侧取固定边距；拖拽中取临时值）。
  double _currentPhotoLeft(double stackWidth) => _photoControlsDragLeft ??
      (_photoControlsOnLeft ? _edgeGap : stackWidth - _photoControlWidth - _edgeGap);

  /// 语音入口当前左侧 X（非拖拽时按吸附侧取固定边距；拖拽中取临时值）。
  double _currentVoiceLeft(double stackWidth) => _voiceControlsDragLeft ??
      (_voiceControlsOnLeft ? _edgeGap : stackWidth - _voiceControlWidth - _edgeGap);

  // ---- WebView 页面加载状态 ----
  bool _pageLoading = false; // 远程页面加载中（隧道已通，页面未就绪）
  int _loadProgress = 0; // 0-100
  /// 页面加载错误（技术细节）。**只在链路健康时**才会被渲染成错误卡片，
  /// 链路故障期间的呈现走 `_buildTunnelBanner`（见 `_buildBody` 的遮罩条件）。
  String? _pageError;
  Timer? _loadTimeoutTimer;

  /// 页面处于错误态、待隧道恢复后需要重载。隧道不在位时页面重试必然
  /// 再失败（ERR_CONNECTION_REFUSED 烧完重试次数只留死错误页），故把
  /// 「重载」挂到隧道重连成功的事件上，而不是按固定间隔硬重试。
  bool _pageNeedsReload = false;

  /// 鉴权错误（HTTP 401/403）：服务端 Token 鉴权未通过。此时不再自动重试，
  /// 错误页内嵌 Token 输入框，填完保存即重载（_targetUrl 会带上新 Token）。
  bool _authError = false;
  final TextEditingController _tokenCtrl = TextEditingController();

  // ---- 系统分享入口（Share Target）----
  /// 页面未就绪（隧道连接中 / WebView 加载中 / 报错）时收到的分享先入队，
  /// 页面加载完成后按序消费。
  final List<SharedMediaFile> _pendingShares = [];
  StreamSubscription<List<SharedMediaFile>>? _shareSub;

  // ---- 侧边栏终端按键条 ----
  /// 终端桥上报的 xterm 面板可见态：可见时在底部显示按键条
  /// （Esc/Tab/方向键/Ctrl 组合），隐藏时完全不打扰对话界面。
  bool _terminalVisible = false;

  /// VPN 组网 UDP QoS 友好提示：跨运营商 UDP 可能被限速/丢包导致请求缓慢超时，
  /// 建议端侧与云端联网在同一网络运营商下使用。
  static const String _qosHint =
      '\n\n提示：VPN 组网（WireGuard/Tailscale 走 UDP）跨运营商时可能被 QoS 限速/丢包，'
      '导致请求缓慢或超时。建议端侧与云端联网处于同一网络运营商下使用；'
      '必要时可在设置中调大页面加载超时。';

  // 三个 WebView JS 桥脚本常量已提取到 lib/webview_bridges.dart：
  // - artifactBridgeJs：成果识别（点击监听 → onArtifactClick）
  // - taskBridgeJs：任务状态监听（onTaskState → 熄屏通知）
  // - photoBridgeJs：图片直传（pickImage → DSH 附件槽）

  /// 若是网络超时/缓慢类错误，追加 VPN UDP QoS 友好提示。
  static String _appendQosHintIfTimeout(String message) {
    final lowered = message.toLowerCase();
    if (lowered.contains('timeout') ||
        lowered.contains('timed out') ||
        lowered.contains('超时') ||
        lowered.contains('socketexception') ||
        lowered.contains('slow') ||
        lowered.contains('network')) {
      return message + _qosHint;
    }
    return message;
  }

  Duration get _loadTimeout => Duration(seconds: _timeoutSeconds);

  String get _loadingHint =>
      '首次加载需要从服务器传输界面资源，\n超时设置为 $_timeoutSeconds 秒，请耐心等待。';

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    // 订阅监督器状态流：界面只渲染，不再自行决定"重连几次、要不要报错"。
    _tunnelSub = TunnelService.instance.stateStream.listen(_onTunnelState);
    _load();
    _loadZoomScale();
    _loadZoomControls();
    _loadPhotoControls();
    _loadPhotoControlsPos();
    _loadVoiceControls();
    _loadVoiceMerge();
    _loadToolSwitches();
    // 监控采样定时器常驻，内部仅在隧道 connected 时旁路采集。
    HostMonitor.instance.start();
    // 月相按钮：读取观测位置设置（默认北京/手动/GPS）并监听生效位置变化。
    MoonLocation.observer.addListener(_onMoonLocationChanged);
    MoonLocation.init();
    // 天气动效：按观测位置查询真实天气（启动一次 + 每小时刷新 + 位置变化
    // 自动重查），驱动相机按钮周边的云/雨/雪等动效；设置页可整体开关。
    WeatherService.init();
    _loadWeatherEffects();
    _loadSunSwitch();
    // 系统分享入口：冷启动分享 + 运行中分享统一入队处理。
    ReceiveSharingIntent.instance.getInitialMedia().then(_enqueueShares);
    _shareSub = ReceiveSharingIntent.instance
        .getMediaStream()
        .listen(_enqueueShares);
  }

  /// 分享内容入队：页面就绪前先缓存，就绪后立即消费。
  void _enqueueShares(List<SharedMediaFile> items) {
    if (items.isEmpty) return;
    ReceiveSharingIntent.instance.reset(); // 已消费意图，清掉冷启动缓存
    _pendingShares.addAll(items);
    _processPendingShares();
  }

  /// 消费排队的分享：页面就绪（隧道通 + WebView 加载完成 + 无报错）才处理，
  /// 否则留在队列，由 onLoadStop 再次触发。
  Future<void> _processPendingShares() async {
    if (_pendingShares.isEmpty) return;
    // 链路不健康时不注入：页面是上一份缓存，注入进去也只会静默丢失；
    // 留在队列里，等 `_onTunnelState` 恢复健康 → 重载 → onLoadStop 再消费。
    if (!_tunnel.healthy ||
        _pageLoading ||
        _pageError != null ||
        _controller == null) {
      return;
    }
    // 桥刚注入完，稍等 DOM/JS 就绪再注入，避免首次注入落到未挂载的页面
    await Future<void>.delayed(const Duration(milliseconds: 1200));
    while (_pendingShares.isNotEmpty && mounted) {
      final item = _pendingShares.removeAt(0);
      try {
        if (item.type == SharedMediaType.text || item.type == SharedMediaType.url) {
          await _injectSharedText(item.path);
        } else if (item.type == SharedMediaType.image) {
          await _injectSharedImage(item.path);
        } else {
          _snack('暂不支持分享该类型内容（${item.type.value}）');
        }
      } catch (e) {
        _snack('分享内容注入失败：$e');
      }
    }
  }

  /// 分享的文本/链接 → 注入 DSH 消息输入框（不自动发送）。
  Future<void> _injectSharedText(String text) async {
    final c = _controller;
    if (c == null || text.isEmpty) return;
    final js =
        "window.__dshComposerBridge.insertText(${jsonEncode(text)})";
    final result = await c.evaluateJavascript(source: js) as Object?;
    if (result is Map && result['ok'] == false) {
      _snack('文本注入失败：${result['error'] ?? '未知错误'}');
    } else {
      _snack('已注入分享文本，请补充指令后发送');
    }
  }

  /// 分享的图片 → base64 → 注入 DSH 附件槽（复用拍照直传通道）。
  Future<void> _injectSharedImage(String path) async {
    final c = _controller;
    if (c == null) return;
    final name = path.replaceAll(r'\', '/').split('/').last;
    final mime = _imageMimeForName(name);
    if (mime == null) {
      _snack('不支持的图片格式（$name），仅支持 PNG / JPEG / WebP / GIF');
      return;
    }
    final file = File(path);
    if (!await file.exists()) {
      _snack('分享图片不存在或已被清理');
      return;
    }
    final bytes = await file.readAsBytes();
    final base64 = base64Encode(bytes);
    final js =
        "window.__dshPhotoBridge.pickImage('$base64', ${jsonEncode(name)}, '$mime')";
    final result = await c.evaluateJavascript(source: js) as Object?;
    if (result is Map && result['ok'] == false) {
      _snack('图片注入失败：${result['error'] ?? '未知错误'}');
    } else {
      _snack('已注入分享图片，请补充指令后发送');
    }
  }

  /// 观测位置变化（GPS 到位/设置变更）→ 重绘月相盘面。
  void _onMoonLocationChanged() {
    if (mounted) {
      setState(() {});
    }
  }

  /// 应用前后台切换记录：用于排查"后台→前台必然重连"问题。
  /// 后台期间记录时间戳；前台恢复时打印隧道状态，确认断开发生在何时。
  DateTime? _backgroundedAt;
  bool _recoveringFromResume = false;

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    debugPrint('[DSH] lifecycle: $state '
        '(tunnel=${TunnelService.instance.state.status})');
    switch (state) {
      case AppLifecycleState.inactive:
      case AppLifecycleState.hidden:
        // 进入后台：记录时间（inactive/hidden 都可能触发）
        _backgroundedAt ??= DateTime.now();
      case AppLifecycleState.paused:
        // 确认进入后台
        _backgroundedAt ??= DateTime.now();
        // 后台停掉主机采样：省电台电，也避免独立监控隧道与主隧道抢链路。
        HostMonitor.instance.stop();
      case AppLifecycleState.resumed:
        // 回到前台：打印后台持续时长与当前隧道状态
        final bg = _backgroundedAt;
        debugPrint('[DSH] resumed from background, '
            'backgroundedMs=${bg == null ? '?' : DateTime.now().difference(bg).inMilliseconds}, '
            'tunnel=${TunnelService.instance.state.status}');
        _backgroundedAt = null;
        HostMonitor.instance.start();
        // 后台期间系统随时可能掐断 SSH socket（甚至冻结整个进程）。回前台把
        // "链路到底还活着吗"交给 TunnelService 判定：它做一次端到端探活，探不通
        // 当场强制重建；探活通过后还会清理旧转发连接并无缓存刷新页面，避免
        // WebView 复用冻结前的连接池。旧实现在这里自己 HTTP 探测 + disconnect +
        // connect，与监督器并发互相打架（并且探测用的是带 token 的地址，每次回
        // 前台都重跑一遍鉴权链）。
        unawaited(_recoverAfterResume());
      case AppLifecycleState.detached:
        // 引擎要没了：趁还来得及**主动**关掉本地监听。isolate 死亡不会释放没
        // close() 的 ServerSocket（端口一直占到整个进程退出），Android 又常常只
        // 销毁 Activity、进程被前台服务拽着不死——这一刻不关，这个端口就永久烧掉，
        // 烧满保留池就是"退后台再拉起必然报错、只能杀进程"。见
        // `TunnelService.releaseLocalResources`。
        unawaited(TunnelService.instance.releaseLocalResources('detached'));
    }
  }

  Future<void> _recoverAfterResume() async {
    if (_recoveringFromResume) return;
    _recoveringFromResume = true;
    try {
      final service = TunnelService.instance;
      final wasHealthy = service.state.healthy;
      final ok = await service.recoverAfterResume();
      if (!mounted || !ok) return;
      // 探活通过但状态没有经历 unhealthy→healthy 时，状态流不会补载页面；
      // 这里主动刷新一次，确保 WebView 不复用冻结前的连接池和鉴权 cookie。
      if (wasHealthy) {
        _auth.reset();
        await _reloadAfterRecovery(resetAuthCookies: true);
      }
    } finally {
      _recoveringFromResume = false;
    }
  }

  /// 读取持久化的缩放比例。
  Future<void> _loadZoomScale() async {
    final prefs = await SharedPreferences.getInstance();
    final saved = prefs.getDouble(_zoomPrefKey);
    if (saved != null) {
      _zoomScaleNotifier.value = saved;
    }
  }

  /// 保存缩放比例（下次启动沿用）。
  Future<void> _saveZoomScale() async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setDouble(_zoomPrefKey, _zoomScaleNotifier.value);
  }

  /// 读取上次保存的相机入口位置（纵向比例 + 吸附侧），下次进入按其布局。
  Future<void> _loadPhotoControlsPos() async {
    final prefs = await SharedPreferences.getInstance();
    final r = prefs.getDouble(_photoPosTopPrefKey);
    if (r != null && r > 0 && r < 1) _savedPhotoTopRatio = r;
    _savedPhotoOnLeft = prefs.getBool(_photoPosLeftPrefKey);
  }

  /// 保存相机入口当前位置（顶边/Stack 高度比例 + 吸附侧）：拖拽松手后落盘。
  Future<void> _savePhotoControlsPos() async {
    final h = _bodyHeight;
    if (h <= 0) return;
    final prefs = await SharedPreferences.getInstance();
    await prefs.setDouble(_photoPosTopPrefKey, _photoControlsTop / h);
    await prefs.setBool(_photoPosLeftPrefKey, _photoControlsOnLeft);
  }

  /// 读取持久化的对话区缩放控件开关。
  Future<void> _loadZoomControls() async {
    final prefs = await SharedPreferences.getInstance();
    final enabled = prefs.getBool(_zoomControlsPrefKey) ?? false;
    if (!mounted) return;
    setState(() => _zoomControlsEnabled = enabled);
  }

  /// 保存并应用对话区缩放控件开关（默认关闭）。
  void _setZoomControlsEnabled(bool enabled) {
    if (!mounted) return;
    setState(() => _zoomControlsEnabled = enabled);
    SharedPreferences.getInstance().then(
      (prefs) => prefs.setBool(_zoomControlsPrefKey, enabled),
    );
  }

  /// 读取持久化的对话区相机入口开关。
  Future<void> _loadPhotoControls() async {
    final prefs = await SharedPreferences.getInstance();
    final enabled = prefs.getBool(_photoControlsPrefKey) ?? true;
    if (!mounted) return;
    setState(() => _photoControlsEnabled = enabled);
  }

  /// 保存并应用对话区相机入口开关（默认开启）。
  void _setPhotoControlsEnabled(bool enabled) {
    if (!mounted) return;
    setState(() => _photoControlsEnabled = enabled);
    SharedPreferences.getInstance().then(
      (prefs) => prefs.setBool(_photoControlsPrefKey, enabled),
    );
  }

  /// 读取持久化的对话区语音输入入口开关。
  Future<void> _loadVoiceControls() async {
    final prefs = await SharedPreferences.getInstance();
    final enabled = prefs.getBool(_voiceControlsPrefKey) ?? true;
    if (!mounted) return;
    setState(() => _voiceControlsEnabled = enabled);
  }

  /// 保存并应用对话区语音输入入口开关（默认开启）。
  void _setVoiceControlsEnabled(bool enabled) {
    if (!mounted) return;
    setState(() => _voiceControlsEnabled = enabled);
    SharedPreferences.getInstance().then(
      (prefs) => prefs.setBool(_voiceControlsPrefKey, enabled),
    );
  }

  /// 读取持久化的"语音输入并入相机按钮"开关。
  Future<void> _loadVoiceMerge() async {
    final prefs = await SharedPreferences.getInstance();
    final enabled = prefs.getBool(_voiceMergePrefKey) ?? false;
    if (!mounted) return;
    setState(() => _voiceMergeToCamera = enabled);
  }

  /// 保存并应用"语音输入并入相机按钮"开关（默认关闭）。
  void _setVoiceMergeToCamera(bool enabled) {
    if (!mounted) return;
    setState(() => _voiceMergeToCamera = enabled);
    SharedPreferences.getInstance().then(
      (prefs) => prefs.setBool(_voiceMergePrefKey, enabled),
    );
  }

  /// 读取天气动效开关（默认开启）。
  Future<void> _loadWeatherEffects() async {
    final prefs = await SharedPreferences.getInstance();
    final enabled = prefs.getBool(_weatherEffectsPrefKey) ?? true;
    if (!mounted) return;
    setState(() => _weatherEffectsEnabled = enabled);
  }

  /// 保存并应用天气动效开关：同步启停 WeatherService 查询（持久化默认开启）。
  void _setWeatherEffectsEnabled(bool enabled) {
    if (!mounted) return;
    setState(() => _weatherEffectsEnabled = enabled);
    WeatherService.setEnabled(enabled);
  }

  /// 读取日出日落联动开关（默认开启）。
  Future<void> _loadSunSwitch() async {
    final prefs = await SharedPreferences.getInstance();
    final enabled = prefs.getBool(_sunSwitchPrefKey) ?? true;
    if (!mounted) return;
    setState(() => _sunSwitchEnabled = enabled);
  }

  /// 保存并应用日出日落联动开关（默认开启）。
  void _setSunSwitchEnabled(bool enabled) {
    if (!mounted) return;
    setState(() => _sunSwitchEnabled = enabled);
    SharedPreferences.getInstance().then(
      (prefs) => prefs.setBool(_sunSwitchPrefKey, enabled),
    );
  }

  // ---- 浮动控件可拖拽上下移动 ----
  // 以“手指 − 抓手偏移”计算控件新顶边：控件顶边严格跟随手指，手抓在哪
  // 就跟到哪，不会从手指下溜走；clamp 到 [0, bodyHeight − controlHeight]
  // 保证拖到尽头也不滑出屏外（避免“消失”）。

  /// 缩放控件拖拽：更新归一化顶边（相对 Stack，px）。stackHeight 为 Stack 高。
  void _onZoomControlsPanStart(DragStartDetails details, double stackHeight) {
    _zoomGripOffset = details.globalPosition.dy - _zoomControlsTop;
  }

  void _onZoomControlsPanUpdate(DragUpdateDetails details, double stackHeight) {
    final newTop = (details.globalPosition.dy - _zoomGripOffset)
        .clamp(0.0, stackHeight - _zoomControlHeight);
    if ((newTop - _zoomControlsTop).abs() > 1.0) {
      setState(() => _zoomControlsTop = newTop);
    }
  }

  /// 相机入口拖拽开始：记录上下/左右抓手偏移（相对 Stack）。
  void _onPhotoControlsPanStart(DragStartDetails details, double stackHeight,
      double stackWidth) {
    _photoGripOffset = details.globalPosition.dy - _photoControlsTop;
    _photoGripOffsetX =
        details.globalPosition.dx - _currentPhotoLeft(stackWidth);
  }

  /// 相机入口拖拽：顶边跟随手指上下移动，左侧 X 跟随手指左右移动。
  void _onPhotoControlsPanUpdate(DragUpdateDetails details, double stackHeight,
      double stackWidth) {
    final newTop = (details.globalPosition.dy - _photoGripOffset)
        .clamp(0.0, stackHeight - _photoControlHeight);
    if ((newTop - _photoControlsTop).abs() > 1.0) {
      setState(() => _photoControlsTop = newTop);
    }
    final newLeft = (details.globalPosition.dx - _photoGripOffsetX)
        .clamp(0.0, stackWidth - _photoControlWidth);
    if ((_photoControlsDragLeft == null ||
        (newLeft - _photoControlsDragLeft!).abs() > 1.0)) {
      setState(() => _photoControlsDragLeft = newLeft);
    }
  }

  /// 相机入口松手：按水平位置吸附到最近边缘（左半 → 左边缘，右半 → 右边缘），
  /// 并把最终位置（纵向比例 + 吸附侧）持久化，下次进入按最后位置布局。
  void _onPhotoControlsPanEnd(double stackWidth) {
    final dragLeft = _photoControlsDragLeft;
    if (dragLeft == null) return;
    setState(() {
      _photoControlsOnLeft = dragLeft < stackWidth / 2;
      _photoControlsDragLeft = null;
    });
    _savePhotoControlsPos();
  }

  /// 语音入口拖拽：更新顶边与水平位置（相对 Stack，px）。
  /// 按住说话期间不拖拽（长按赢得手势竞技场后拖拽本就不会触发，此处双保险）。
  void _onVoiceControlsPanStart(DragStartDetails details, double stackHeight,
      double stackWidth) {
    if (_holdSession != null) return;
    _voiceGripOffset = details.globalPosition.dy - _voiceControlsTop;
    _voiceGripOffsetX =
        details.globalPosition.dx - _currentVoiceLeft(stackWidth);
  }

  void _onVoiceControlsPanUpdate(DragUpdateDetails details, double stackHeight,
      double stackWidth) {
    if (_holdSession != null) return;
    final newTop = (details.globalPosition.dy - _voiceGripOffset)
        .clamp(0.0, stackHeight - _voiceControlHeight);
    if ((newTop - _voiceControlsTop).abs() > 1.0) {
      setState(() => _voiceControlsTop = newTop);
    }
    // 水平跟随手指；松手时按位置吸附到左/右边缘。
    final newLeft = (details.globalPosition.dx - _voiceGripOffsetX)
        .clamp(0.0, stackWidth - _voiceControlWidth);
    if ((_voiceControlsDragLeft == null ||
        (newLeft - _voiceControlsDragLeft!).abs() > 1.0)) {
      setState(() => _voiceControlsDragLeft = newLeft);
    }
  }

  /// 语音入口松手：按水平位置吸附到最近边缘（左半 → 左边缘，右半 → 右边缘）。
  void _onVoiceControlsPanEnd(double stackWidth) {
    final dragLeft = _voiceControlsDragLeft;
    if (dragLeft == null) return;
    setState(() {
      _voiceControlsOnLeft = dragLeft < stackWidth / 2;
      _voiceControlsDragLeft = null;
    });
  }

  // ---- 按住说话（长按右侧语音按钮 → 端侧流式识别） ----

  /// 长按手势是否仍在进行（手指未松开）。用于权限/模型弹窗这类「长按过程中
  /// 弹出的系统/应用对话框」场景：弹窗期间用户必然松手去点弹窗，手势已结束，
  /// 此时不应再启动会话——否则浮层无人收尾（孤儿会话）且后续长按被
  /// `_holdSession != null` 拦截永久失效（真机实测踩坑）。
  bool _voiceLongPressActive = false;

  /// 松手后的收声缓冲：用户往往"手比嘴快"（说完才松手），松手即停会把句尾
  /// 截断。松手先等 1 秒让 ASR 继续收声定稿，再真正停止录音。
  static const Duration _voiceLinger = Duration(milliseconds: 1000);

  /// 语音按钮长按开始：授权麦克风 → 确保模型就绪（未就绪弹断点续传下载引导）→
  /// 启动会话与浮层。系统识别（speech_to_text）已移除：ROM 权限问题
  /// 导致部分机型（小米系）一用即崩，2026-10-02 决策只保留端侧方案。
  Future<void> _onVoiceLongPressStart() async {
    // 缓冲期内又按住：先丢弃上一段未定稿录音再开新录音，别让旧引擎麦克风
    // 常开 / 两段录音串味。必须在 `_holdSession != null` 守卫之前调——缓冲期
    // 内 `_holdSession` 仍非 null，放在后面会被守卫永久拦截。
    await _cancelPendingVoiceEnd();
    if (_holdSession != null) return;
    final c = _controller;
    if (c == null) return;
    _voiceLongPressActive = true;
    final mic = await Permission.microphone.request();
    if (!mounted || !_voiceLongPressActive) return;
    if (!mic.isGranted) {
      _snack('未授权麦克风，语音输入不可用');
      return;
    }
    final modelReady = await AsrModelGate.ensureModelReady(context);
    if (!mounted || !_voiceLongPressActive) {
      // 弹窗期间已松手：模型可能刚就绪，提示用户重新长按。
      if (mounted && modelReady) _snack('语音已就绪，请再次长按语音按钮说话');
      return;
    }
    if (!modelReady) {
      _snack('语音模型未下载完成，稍后再长按语音按钮');
      return;
    }
    // 先登记会话再启动：首次引擎加载需数秒，期间松手要能被正确收尾
    // （否则会话孤儿化：浮层滞留 + 麦克风常开，真机实测踩坑）。
    final session = HoldToTalkSession();
    if (mounted) setState(() => _holdSession = session); // 麦克风图标切录音动效
    final ok = await session.start(context);
    if (!identical(_holdSession, session)) {
      // 期间会话已被替换/清理（异常路径），兜底收尾
      await session.end(cancelled: true);
      return;
    }
    if (!ok) {
      // start 慢且期间页面销毁时这里是最后一个无守卫 setState（上方
      // await session.start 可能已跨 dispose），补 mounted 自守卫。
      if (mounted) setState(() => _holdSession = null);
      _snack('端侧语音识别启动失败，请重试');
      return;
    }
    if (session.cancelRequested || !mounted) {
      // 引擎加载期间已松手：按取消丢弃
      await session.end(cancelled: true);
      if (mounted) setState(() => _holdSession = null);
      return;
    }
  }

  /// 长按移动：上滑超阈值 → 切换「松开取消」。
  void _onVoiceLongPressMoveUpdate(LongPressMoveUpdateDetails details) {
    _holdSession?.cancelMode.value =
        details.offsetFromOrigin.dy < -HoldToTalkSession.cancelSlop;
  }

  /// 长按结束（松手/系统取消）：取终稿注入消息输入框并自动发送，
  /// 减少一次"确认发送"点击。
  /// 引擎尚未就绪（加载中松手）→ 标记取消，由 start 完成侧收尾。
  Future<void> _onVoiceLongPressEnd({bool cancelled = false}) async {
    _voiceLongPressActive = false; // 弹窗期间的收尾判断依赖此标记
    final session = _holdSession;
    if (session == null) return;
    // 引擎尚未就绪（加载中松手）→ 标记取消，由 start 完成侧收尾。
    // 此时尚未录音，无"收声缓冲"可言，保持原行为。
    if (!session.isStarted) {
      session.cancelRequested = true;
      return;
    }
    final discard = cancelled || session.cancelMode.value;
    if (discard) {
      // 上滑取消意图明确：立即取消，无需缓冲。
      if (mounted) setState(() => _holdSession = null);
      await _finalizeVoiceLinger(session, discard: true);
      return;
    }
    // 普通发送：松手先等 [_voiceLinger] 让 ASR 继续收声定稿，免得"手比嘴快"
    // 把句尾截断。缓冲期内 _holdSession 保持非 null，麦克风图标继续显示
    // "录音中"给用户明确反馈；1 秒后由定时器真正停止录音 + 注入 + 发送。
    _pendingVoiceSession = session;
    _pendingVoiceEnd = Timer(_voiceLinger, () {
      _pendingVoiceSession = null;
      _pendingVoiceEnd = null;
      if (mounted) setState(() => _holdSession = null);
      unawaited(_finalizeVoiceLinger(session, discard: false));
    });
  }

  /// 缓冲期（[_voiceLinger]）内又按住：丢弃上一段未定稿录音——停止旧引擎
  /// 麦克风、撤除浮层，再开新录音。
  Future<void> _cancelPendingVoiceEnd() async {
    final timer = _pendingVoiceEnd;
    final session = _pendingVoiceSession;
    _pendingVoiceEnd = null;
    _pendingVoiceSession = null;
    if (timer == null) return;
    timer.cancel();
    if (session == null) return;
    if (mounted) setState(() => _holdSession = null);
    await _finalizeVoiceLinger(session, discard: true);
  }

  /// 真正定稿：stop 录音取终稿 → 注入输入框 → 自动发送。
  /// 由 [_onVoiceLongPressEnd]（取消/立即定稿）或 [_pendingVoiceEnd] 定时器触发。
  Future<void> _finalizeVoiceLinger(HoldToTalkSession session,
      {required bool discard}) async {
    final text = await session.end(cancelled: discard);
    if (discard || text.isEmpty || !mounted) return;
    final ok = await _injectComposerTextAndSend(text);
    if (!mounted) return;
    if (ok) {
      _snack('已发送');
    } else {
      _snack('已注入，请点发送');
    }
  }

  /// 月相观测位置设置变更：持久化并重新解析（observer 变化自动触发重绘）。
  void _setMoonLocation(MoonLocationMode mode,
      {double? latitude, double? longitude}) {
    MoonLocation.update(mode, latitude: latitude, longitude: longitude);
  }

  /// 读取工具类功能开关（监控 / 资源查看 / 资源下载 / 顶栏刷新按钮），
  /// 并同步监控采样器。
  Future<void> _loadToolSwitches() async {
    final hostMonitor = await SSHConfig.loadHostMonitorEnabled();
    final resourceView = await SSHConfig.loadResourceViewEnabled();
    final resourceDownload = await SSHConfig.loadResourceDownloadEnabled();
    final github = await SSHConfig.loadGithubEnabled();
    final topbarRefresh = await SSHConfig.loadTopbarRefreshEnabled();
    final devicePanel = await SSHConfig.loadDevicePanelEnabled();
    if (!mounted) return;
    setState(() {
      _hostMonitorEnabled = hostMonitor;
      _resourceViewEnabled = resourceView;
      _resourceDownloadEnabled = resourceDownload;
      _githubEnabled = github;
      _topbarRefreshEnabled = topbarRefresh;
      _devicePanelEnabled = devicePanel;
    });
    // 同步监控采样器：关闭则不请求（曲线随之消失）。
    HostMonitor.instance.enabled = hostMonitor;
  }

  /// 主机监控开关：持久化并同步采样器（关闭 → 停止请求并清空曲线）。
  /// 「测试机设备」顶栏入口开关：只影响入口呈现，不动已建好的 adb 桥与缓存。
  void _setDevicePanelEnabled(bool enabled) {
    if (!mounted) return;
    setState(() => _devicePanelEnabled = enabled);
    SSHConfig.saveDevicePanelEnabled(enabled);
  }

  void _setHostMonitorEnabled(bool enabled) {
    if (!mounted) return;
    setState(() => _hostMonitorEnabled = enabled);
    HostMonitor.instance.enabled = enabled;
    SSHConfig.saveHostMonitorEnabled(enabled);
  }

  /// 资源查看开关：关闭后点击文件型成果不再打开查看器。
  void _setResourceViewEnabled(bool enabled) {
    if (!mounted) return;
    setState(() => _resourceViewEnabled = enabled);
    SSHConfig.saveResourceViewEnabled(enabled);
  }

  /// 资源下载开关：关闭后点击资源型成果不再触发下载。
  void _setResourceDownloadEnabled(bool enabled) {
    if (!mounted) return;
    setState(() => _resourceDownloadEnabled = enabled);
    SSHConfig.saveResourceDownloadEnabled(enabled);
  }

  /// GitHub 快捷访问开关：保存后刷新顶栏入口显隐。
  void _setGithubEnabled(bool enabled) {
    if (!mounted) return;
    setState(() => _githubEnabled = enabled);
    SSHConfig.saveGithubEnabled(enabled);
  }

  /// 顶栏「刷新云」按钮开关：持久化并立即刷新顶栏（默认关闭）。
  void _setTopbarRefreshEnabled(bool enabled) {
    if (!mounted) return;
    setState(() => _topbarRefreshEnabled = enabled);
    SSHConfig.saveTopbarRefreshEnabled(enabled);
  }

  /// 通过 CSS zoom 应用缩放比例（页面就绪后调用）。
  Future<void> _applyZoom() async {
    final c = _controller;
    if (c == null) return;
    await c.evaluateJavascript(
      source:
          "document.documentElement.style.zoom = '${_zoomScaleNotifier.value.toStringAsFixed(2)}'",
    );
  }

  void _adjustZoom(double delta) {
    final next = (_zoomScaleNotifier.value + delta).clamp(_zoomMin, _zoomMax);
    if (next == _zoomScaleNotifier.value) return;
    _zoomScaleNotifier.value = next;
    _saveZoomScale();
    _applyZoom();
  }

  void _resetZoom() {
    _zoomScaleNotifier.value = 1.0;
    _saveZoomScale();
    _applyZoom();
  }

  /// 监督器状态流回调：**只渲染，不做重连决策**。
  ///
  /// 三条渲染规则（正对应"别频繁弹没用的报错，但真断了要主动恢复"）：
  /// 1. 连上过就把 WebView 留在树上（[_webViewAlive]）——闪断不再整棵销毁，
  ///    只有链路恢复时由页面无缓存刷新，不重建 WebView 控件；
  /// 2. 链路不可用时把"加载中/错误页"降级为**非阻塞横幅**，并挂起页面加载：
  ///    隧道不在位时重试页面必然再失败，烧完 3 次只留下死错误页（历史 bug）；
  /// 3. 恢复健康（端到端探活通过）时自动无缓存补载页面，用户不必手动点重试。
  void _onTunnelState(TunnelState s) {
    if (!mounted) return;
    final wasHealthy = _tunnel.healthy;
    setState(() {
      _tunnel = s;
      if (s.isConnected) _webViewAlive = true;
      if (!s.healthy && _pageLoading) {
        // 链路已断：这次加载永远等不到 onLoadStop，收掉进度遮罩，
        // 别让用户对着一圈永不停下的转圈瞎猜。
        _loadTimeoutTimer?.cancel();
        _pageLoading = false;
        _pageNeedsReload = true;
      }
    });
    if (s.healthy && !wasHealthy) {
      // 这里**不放 SnackBar**（原来自动重连成功会弹白底「连接已恢复」，用户反馈
      // 太抢眼）：顶栏的连接状态本来就是活的，恢复瞬间页面还会自己补载，弹条只是
      // 抢焦点；而且 `_snack` 里带 clearSnackBars()，自动事件弹出的那一瞬间会把
      // 用户正在看的别的提示一起抹掉。**主动**探活（点顶栏状态）仍回「链路正常，
      // 已刷新」——那是用户自己按的，需要即时回应。
      // 每次链路恢复都重新发放页面重试预算。不在 `_retryLoad()` 里清零：那样
      // `_schedulePageRetry` 刚加完就会归零，3 次上限直接失效；而不清零的后果是
      // 本会话早先烧完 3 次之后，断线重连的补载一旦失败就再无自动重试。
      _pageRetryCount = 0;
      if (_controller == null) {
        // WebView 刚被建起来（首次连上 / 换实例）：它自己的 initialUrlRequest
        // 就是这次"恢复补载"，此处再 loadUrl 只会多打一次。等 onLoadStop 收尾。
        _pageNeedsReload = true;
        return;
      }
      // 隧道重建后旧 HTTP keep-alive / WebSocket 可能仍绑在已销毁的 SSH
      // 通道上；即使 URL 没变也强制无缓存刷新，避免页面拿着旧连接等到 401。
      _auth.reset();
      unawaited(_reloadAfterRecovery(resetAuthCookies: false));
    }
  }

  /// 隧道恢复 / 配置变更后校验实际地址：与目标地址不一致，或此前停在错误态，
  /// 就强制重载。同一实例内改模式/端口时 body 不重建，页面可能仍停在旧地址
  /// （曾在 Zcode 模式下残留 DSH 页面）。
  Future<void> _reloadIfUrlDrifted() async {
    final c = _controller;
    if (c == null) return;
    try {
      final current = (await c.getUrl())?.toString();
      if (current == null) return;
      if (current != _targetUrl || _pageNeedsReload) {
        debugPrint('[DSH] page reload after connect '
            '(urlMismatch=${current != _targetUrl}, '
            'pageNeedsReload=$_pageNeedsReload, '
            'url=${current.replaceAll(RegExp(r'token=[^&]+'), 'token=***')})');
        _pageNeedsReload = false;
        await _loadTargetUrl();
      }
    } catch (_) {
      // controller 未就绪：body 重建路径会自行加载
    }
  }

  /// 低频提示：同一时间窗内只出现一次，避免自动重连过程刷屏。
  void _snackThrottled(String message) {
    final now = DateTime.now();
    final last = _lastRefreshFeedback;
    if (last != null && now.difference(last) < const Duration(seconds: 4)) {
      return;
    }
    _lastRefreshFeedback = now;
    _snack(message);
  }

  Future<void> _load() async {
    final profiles = await SSHConfig.loadAllProfiles();
    final activeIndex = await SSHConfig.loadActiveIndex();
    final timeoutSeconds = await SSHConfig.loadTimeoutSeconds();
    final uploadMaxMb = await SSHConfig.loadUploadMaxMb();
    if (!mounted) return;
    setState(() {
      _profiles = profiles;
      _activeIndex = activeIndex;
      _config = profiles[activeIndex];
      _timeoutSeconds = timeoutSeconds;
      _uploadMaxMb = uploadMaxMb;
    });
    _setupMonitorProfile();
    _manualConnect();
  }

  /// 依据实例级"默认主机资源监控"开关，建立/更新独立的监控采集隧道。
  /// 监控目标与当前连接实例无关：顶栏曲线始终显示监控实例的数据。
  void _setupMonitorProfile() {
    final index = _profiles.indexWhere((p) => p.hostMonitorEnabled);
    if (index < 0) {
      TunnelService.instance.setupMonitorProfile(null);
      return;
    }
    final config = _profiles[index];
    if (!config.isConfigured) {
      TunnelService.instance.setupMonitorProfile(null);
      return;
    }
    TunnelService.instance.setupMonitorProfile(config, profileIndex: index);
  }

  /// 用户主动发起连接（初始加载 / 切换实例 / 横幅"立即重试" / 回前台）。
  ///
  /// 只负责**提出诉求**：立即尝试、指数退避、永不放弃都归 TunnelService 监督器，
  /// 结果经 [_onTunnelState] 回流到界面。UI 不再自行数失败次数（旧实现在这里
  /// `_reconnectCount = 0; _connect();`，而 `_connect()` 里"await 返回即成功"
  /// 的判断会在并发调用时点亮假绿灯并把计数清零，把整个退避节奏打乱）。
  void _manualConnect() {
    // 用户主动发起 = 新的一轮鉴权链：发放全部预算（与"失败页自己给自己发票"不同，
    // 这是人按的，理当重新给一次自愈机会）。
    _auth.reset();
    final fut = TunnelService.instance
        .connect(_config, profileIndex: _activeIndex);
    // 记名：这条隧道归本页面所有（dispose 时据此决定是否该断开）。
    _myConnectSeq = TunnelService.instance.connectSeq;
    unawaited(fut.then((s) {
      // 用**返回值**判定成败，不看 `_tunnel`：状态流是异步派发的，此刻本地快照
      // 很可能还是旧状态（读 `_tunnel.healthy` 会把刚连上的这次补载整个跳过）。
      if (!mounted || !s.healthy) return;
      unawaited(_reloadIfUrlDrifted());
    }));
  }

  /// 顶栏「连接状态 / 主动刷新」按钮。
  ///
  /// 旧版顶栏**没有任何重连入口**：隧道自称 connected 而实际半死时，用户在界面
  /// 上无路可走，只能杀 App——正是"重试也不成功"里最气人的部分。现在一键 =
  /// 立即端到端探活（探不通当场强制重建），并用一句话告诉用户结果。
  Future<void> _refreshConnection() async {
    final ok = await TunnelService.instance.forceRefresh();
    if (!mounted) return;
    _lastRefreshFeedback = null; // 用户主动操作：反馈不受节流限制
    // 直接读监督器的实时状态：刚探活完，本地快照还是旧的，用它汇报会答非所问。
    final live = TunnelService.instance.state;
    // 同步一次本地快照，避免等下一帧流事件期间按钮显示旧颜色。
    setState(() => _tunnel = live);
    if (ok) {
      _snack('链路正常，已刷新');
      // **无条件重载**。按下刷新的人面对的一定是"点了没反应"：链路 healthy 而
      // 页面卡死（SPA 挂了 / onLoadStop 早已触发）时，遮罩、错误卡、横幅三者一个
      // 都不渲染，若再因为 `_pageError == null && !_pageNeedsReload` 跳过重载，
      // 这个按钮就成了安慰剂，用户的唯一出路又退回杀 App。
      await _retryLoad();
    } else {
      _snack(live.userMessage);
    }
  }

  /// 打开「连接诊断」页：真机 + VPN 环境没有 adb，事件流是唯一能事后定位
  /// "到底哪儿断了"的手段，必须给用户提供入口。
  void _openTunnelDiagnostics() {
    Navigator.of(context).push(MaterialPageRoute(
      builder: (_) => const TunnelDiagnosticsScreen(),
    ));
  }

  /// 服务模式显示名（顶栏切换器、提示条共用）。
  static String _modeLabel(String mode) => switch (mode) {
        SSHConfig.modeZcode => 'Zcode',
        SSHConfig.modeSvc2 => 'Svc2',
        _ => 'DSH',
      };

  /// 顶栏模式切换：在同一实例的 [SSHConfig.availableModes] 之间切。
  ///
  /// 只改 `mode`：三模式的远端端口各自独立存储（DSH `remotePort` /
  /// Zcode `zcodeRemotePort` / Svc2 `svc2RemotePort`），隧道按
  /// `activeRemotePort` 逐条拨号（见 TunnelService._handleForward）。
  /// 旧实现在这里顺带把 remotePort 在 3080/8787 之间翻转，三模式化之后
  /// 等于拿 DSH 自己的端口去存 Zcode 的端口，会把 DSH 端口带歪。
  ///
  /// SSH 会话原样保留：就地更新内存配置后新连接自动走新端口，无需断开重连。
  Future<void> _switchMode(String newMode) async {
    if (newMode == _config.mode) return;
    if (!_config.availableModes.contains(newMode)) return;
    final updated = _config.copyWith(mode: newMode);
    await SSHConfig.saveProfile(_activeIndex, updated);
    if (!mounted) return;
    setState(() {
      _profiles[_activeIndex] = updated;
      _config = updated;
    });
    TunnelService.instance
        .updateActiveConfig(updated, profileIndex: _activeIndex);
    final modeName = _modeLabel(newMode);
    if (_tunnel.healthy) {
      _snack('已切换到 $modeName 模式');
      _auth.reset();
      await _loadTargetUrl();
    } else {
      _snack('已切换到 $modeName 模式，连接中…');
      _manualConnect();
    }
  }

  Future<void> _disconnect() async {
    await TunnelService.instance.disconnect();
  }

  /// 切换激活实例：持久化 → 断开旧隧道 → 连接新实例并加载新界面。
  Future<void> _switchInstance(int index) async {
    if (index == _activeIndex) return;
    // 目标实例未配置 → 跳转设置页配置它
    if (!_profiles[index].isConfigured) {
      await _openSettings(profileIndex: index);
      return;
    }
    setState(() {
      _activeIndex = index;
      _config = _profiles[index];
      _authError = false;
      _pageError = null;
      _pageLoading = false;
      // 换实例 = 换服务端：常驻的 WebView 必须重建，否则它会带着上一个实例的
      // SPA 状态和 cookie 继续跑在新地址上（旧实现靠"状态分支切换"顺带销毁，
      // 现在 WebView 常驻了，这里要显式收掉，等隧道健康时再新建）。
      _webViewAlive = false;
    });
    _resetAuthBookkeeping();
    _controller = null;
    await SSHConfig.setActiveIndex(index);
    await TunnelService.instance.disconnect();
    if (!mounted) return;
    _manualConnect();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _loadTimeoutTimer?.cancel();
    _tunnelSub?.cancel();
    _shareSub?.cancel();
    // 按住说话收尾：录音中/句尾缓冲期页面被销毁（返回、切实例、路由替换）时，
    // 会话持有的录音器与引擎流只有 HoldToTalkSession.end() 这一条释放路径，
    // 不显式收尾就是麦克风被占死 + worker 侧流悬挂（end 幂等，可放心补调）。
    _pendingVoiceEnd?.cancel();
    _pendingVoiceEnd = null;
    final lingering = _pendingVoiceSession;
    final recording = _holdSession;
    _pendingVoiceSession = null;
    _holdSession = null;
    if (lingering != null) unawaited(lingering.end(cancelled: true));
    if (recording != null && !identical(recording, lingering)) {
      unawaited(recording.end(cancelled: true));
    }
    _tokenCtrl.dispose();
    _zoomScaleNotifier.dispose();
    MoonLocation.observer.removeListener(_onMoonLocationChanged);
    HostMonitor.instance.stop();
    // 只有隧道仍归属本页面时才断开：路由替换（根路由重建 / pushReplacement）时
    // 新页的 initState→connect() 可能早于本页 dispose，无条件 `_disconnect()` 会
    // 掐掉新页刚拉起的隧道——而且它还会把 `_wantConnected` 置假，新页就此再也
    // 连不上（表现：偶尔重启后第一次进入是空白页）。
    if (_myConnectSeq == TunnelService.instance.connectSeq) {
      unawaited(_disconnect());
    } else {
      debugPrint('[DSH] dispose: 隧道已被更新的页面接管，跳过 disconnect');
    }
    super.dispose();
  }

  /// 刷新缓存：清缓存后重新加载。
  Future<void> _refreshCache() async {
    final c = _controller;
    if (c != null) {
      await InAppWebViewController.clearAllCache();
      await c.reload();
    }
  }

  /// 是否存在任意启用了 Unsloth Studio 的实例。
  ///
  /// 顶栏 Unsloth 入口据此显示/隐藏：全部未启用时隐藏入口（无意义），
  /// 进入时仍保留兜底提示（防御并发修改配置）。
  bool get _unslothAvailable => _profiles.any((p) => p.unslothEnabled);

  /// 打开 Unsloth Studio 页面（全局唯一启用的实例，与当前连接实例无关）。
  ///
  /// 与"默认主机资源监控"一致：仅允许一个实例开启 unsloth，
  /// 顶栏图标始终打开该实例的 Unsloth Studio（HTTP 直连 / SSH 隧道）。
  void _openUnsloth() {
    final index = _profiles.indexWhere((p) => p.unslothEnabled);
    if (index < 0) {
      ScaffoldMessenger.of(context)
        ..clearSnackBars()
        ..showSnackBar(const SnackBar(
          content: Text('未启用 Unsloth Studio，请到设置 → 主机中开启'),
        ));
      return;
    }
    final config = _profiles[index];
    if (config.host.isEmpty) {
      ScaffoldMessenger.of(context)
        ..clearSnackBars()
        ..showSnackBar(const SnackBar(content: Text('该实例未配置主机地址')));
      return;
    }
    Navigator.of(context).push(
      MaterialPageRoute(
        builder: (_) => UnslothScreen(
          config: config,
          profileIndex: index,
          timeoutSeconds: _timeoutSeconds,
        ),
      ),
    );
  }

  /// 是否存在启用了 GitHub 快捷访问的全局开关。
  ///
  /// 顶栏 GitHub 入口据此显示/隐藏：未启用时隐藏（首页无意义）。
  bool get _githubAvailable => _githubEnabled;

  /// 打开 GitHub 仓库访问页面（全局开关，与当前连接实例无关）。
  void _openGithub() {
    Navigator.of(context).push(
      MaterialPageRoute(
        builder: (_) => GitHubScreen(
          timeoutSeconds: _timeoutSeconds,
        ),
      ),
    );
  }

  Future<void> _openSettings({int? profileIndex}) async {
    final connected = _tunnelStatus == TunnelStatus.connected;
    final target = profileIndex ?? _activeIndex;
    // 进入设置前的配置快照：返回后据此判断是否需要断开重连
    final snapshotProfiles = List<SSHConfig>.of(_profiles);
    final snapshotTimeout = _timeoutSeconds;
    final snapshotActive = _activeIndex;
    await Navigator.of(context).push<bool>(
      MaterialPageRoute(
        builder: (_) => SetupScreen(
          profileIndex: target,
          timeoutSeconds: _timeoutSeconds,
          profiles: _profiles,
          showUiControls: connected,
          zoomNotifier: _zoomScaleNotifier,
          onZoomIn: () => _adjustZoom(_zoomStep),
          onZoomOut: () => _adjustZoom(-_zoomStep),
          onResetZoom: _resetZoom,
          onRefreshCache: _refreshCache,
          zoomControlsEnabled: _zoomControlsEnabled,
          onZoomControlsChanged: _setZoomControlsEnabled,
          photoControlsEnabled: _photoControlsEnabled,
          onPhotoControlsChanged: _setPhotoControlsEnabled,
          voiceControlsEnabled: _voiceControlsEnabled,
          onVoiceControlsChanged: _setVoiceControlsEnabled,
          voiceMergeToCamera: _voiceMergeToCamera,
          onVoiceMergeToCameraChanged: _setVoiceMergeToCamera,
          weatherEffectsEnabled: _weatherEffectsEnabled,
          onWeatherEffectsChanged: _setWeatherEffectsEnabled,
          sunSwitchEnabled: _sunSwitchEnabled,
          onSunSwitchChanged: _setSunSwitchEnabled,
          moonLocationMode: MoonLocation.mode,
          moonManualLatitude: MoonLocation.manualLatitude,
          moonManualLongitude: MoonLocation.manualLongitude,
          onMoonLocationChanged: _setMoonLocation,
          hostMonitorEnabled: _hostMonitorEnabled,
          onHostMonitorChanged: _setHostMonitorEnabled,
          onDevicePanelChanged: _setDevicePanelEnabled,
          resourceViewEnabled: _resourceViewEnabled,
          onResourceViewChanged: _setResourceViewEnabled,
          resourceDownloadEnabled: _resourceDownloadEnabled,
          onResourceDownloadChanged: _setResourceDownloadEnabled,
          githubEnabled: _githubEnabled,
          onGithubEnabledChanged: _setGithubEnabled,
          topbarRefreshEnabled: _topbarRefreshEnabled,
          onTopbarRefreshChanged: _setTopbarRefreshEnabled,
          // 实例级监控开关即时保存后：重新加载配置并刷新监控隧道
          onInstanceMonitorChanged: (_) => _load(),
        ),
      ),
    );
    // 设置已自动保存（表单编辑即落盘）：无论返回方式（点完成/返回键），
    // 返回后读取最新配置。仅当配置/激活实例/加载超时确实变化时才断开重连，
    // 否则保持现有隧道——避免"只打开看一眼设置"就打断当前会话。
    final profiles = await SSHConfig.loadAllProfiles();
    final activeIndex = await SSHConfig.loadActiveIndex();
    final timeout = await SSHConfig.loadTimeoutSeconds();
    if (!mounted) return;
    final changed = _settingsChanged(
      before: snapshotProfiles,
      beforeTimeout: snapshotTimeout,
      beforeActive: snapshotActive,
      after: profiles,
      afterTimeout: timeout,
      afterActive: activeIndex,
    );
    if (changed) {
      // 换服务器 / 换激活实例：常驻的 WebView 必须**重建**，只置 `_pageNeedsReload`
      // 不够。CookieManager 与 SPA 状态属于上一个实例，带着实例 A 的 30 天签名
      // cookie 去加载实例 B，B 会判定 token 无效 → 又落到手填 Token 的卡片上
      // （`_switchInstance` 正是为此显式销毁 WebView 的，设置页这条路径同样能改
      // host / 激活实例，必须同等处理）。
      final before = _profiles[_activeIndex];
      final after = profiles[activeIndex];
      final crossServer = activeIndex != snapshotActive ||
          before.host != after.host ||
          before.username != after.username;
      if (crossServer) {
        setState(() {
          _webViewAlive = false;
          _controller = null;
          _pageError = null;
          _pageLoading = false;
          _authError = false;
        });
        _resetAuthBookkeeping();
      }
      // 其它改动（token / 模式 / 端口）：新旧地址可能完全相同，也要强制重新加载
      // 一次，否则常驻的 WebView 会停在旧会话上。
      _pageNeedsReload = true;
      _auth.reset();
      await TunnelService.instance.disconnect();
    }
    await _load();
  }

  /// 对比设置页返回后的配置与进入前快照：任一字段/激活实例/加载超时
  /// 变化即视为需要重连（地址/端口/凭据修改必须重连才生效）。
  static bool _settingsChanged({
    required List<SSHConfig> before,
    required int beforeTimeout,
    required int beforeActive,
    required List<SSHConfig> after,
    required int afterTimeout,
    required int afterActive,
  }) {
    if (beforeTimeout != afterTimeout || beforeActive != afterActive) {
      return true;
    }
    for (var i = 0; i < SSHConfig.maxProfiles; i++) {
      final a = before[i];
      final b = after[i];
      if (a.host != b.host ||
          a.sshPort != b.sshPort ||
          a.username != b.username ||
          a.localPort != b.localPort ||
          // remotePort（远端服务端口）与 mode（DSH/Zcode 转发目标）也走
          // 隧道转发：漏比会导致设置页改完返回"无变化"不重连，旧目标继续用
          a.remotePort != b.remotePort ||
          a.mode != b.mode ||
          a.authType != b.authType ||
          a.password != b.password ||
          a.privateKeyPem != b.privateKeyPem ||
          a.keyPassphrase != b.keyPassphrase ||
          a.alias != b.alias ||
          a.hostMonitorEnabled != b.hostMonitorEnabled ||
          a.unslothEnabled != b.unslothEnabled ||
          a.unslothPort != b.unslothPort ||
          a.unslothUseSsh != b.unslothUseSsh ||
          a.unslothPassword != b.unslothPassword ||
          a.accessToken != b.accessToken ||
          a.zcodeToken != b.zcodeToken ||
          a.zcodeEnabled != b.zcodeEnabled ||
          a.svc2Enabled != b.svc2Enabled ||
          a.svc2RemotePort != b.svc2RemotePort ||
          a.svc2Token != b.svc2Token) {
        return true;
      }
    }
    return false;
  }

  /// 入口 URL（按当前模式取对应 Token）。
  /// DSH：配置了访问 Token 时拼上 `?token=`，让新版 DSH (>=0.1.2-rc.1)
  /// 在首次访问完成鉴权并下发 30 天签名 cookie；未配置则裸地址直连。
  /// Zcode：zcode-phone-server 对每个请求校验 Token，必须携带。
  String get _targetUrl {
    // 取**实际生效**的端口：本地端口被别的项目占用时隧道会临时改用系统分配的
    // 端口（见 TunnelService._bindLocalListener）。还按配置里的端口发的话，
    // 请求会打到那个占着端口的第三方服务上——比连不上更难排查。
    final port = TunnelService.instance.activeLocalPort ?? _config.localPort;
    final base = 'http://127.0.0.1:$port';
    final token = _config.activeModeToken.trim();
    if (token.isEmpty) return base;
    return '$base/?token=${Uri.encodeQueryComponent(token)}';
  }

  /// 校验 URL 是否属于**隧道 loopback origin**（与 [_targetUrl] 同源同端口）。
  ///
  /// JS 桥的 handler 对 WebView 里**任何**页面都可调用（外链跳转/重定向到的
  /// 第三方页同样能 `callHandler('onArtifactClick', ...)`）：桥回调能把任意
  /// path 喂给隧道 SFTP 读取、伪造任务系统通知，因此注入与回调入口一律校验
  /// origin——非隧道 origin 的请求视为伪造，直接丢弃（fail-closed）。
  bool _isTunnelOrigin(String? url) {
    if (url == null || url.isEmpty) return false;
    final u = Uri.tryParse(url);
    if (u == null) return false;
    // 与 _targetUrl 同一端口来源：隧道可能临时借用系统分配的端口。
    final port = TunnelService.instance.activeLocalPort ?? _config.localPort;
    return u.scheme == 'http' &&
        (u.host == '127.0.0.1' || u.host == 'localhost') &&
        u.hasPort &&
        u.port == port;
  }

  /// 桥注入/桥回调共用的 origin 门。[url] 传 onLoadStop 回调自带的地址
  /// （Android 上常为 null，此时回退查 [InAppWebViewController.getUrl]）；
  /// controller 已失效等异常一律按不放行处理。
  Future<bool> _bridgeOriginOk(InAppWebViewController c,
      {String? url}) async {
    try {
      if (_isTunnelOrigin(url)) return true;
      return _isTunnelOrigin((await c.getUrl())?.toString());
    } catch (_) {
      return false;
    }
  }

  Future<void> _loadTargetUrl() async {
    final c = _controller;
    // 隧道未连接或 controller 已失效时跳过，避免 MissingPluginException。
    // 注意这里只要求 isConnected、不要求探活通过：云端服务短暂没起时也要能让
    // 页面重新发起加载（探活结论由横幅呈现，不该反过来拦住重载）。
    if (c == null || !_tunnel.isConnected) return;
    try {
      await c.loadUrl(
        urlRequest: URLRequest(
          url: WebUri(_targetUrl),
          // 主文档必须绕过缓存：DSH/Zcode 的 token 只出现在主文档 URL 上，
          // 命中旧缓存会跳过「token→303→Set-Cookie」鉴权链，SPA 的 XHR
          // 带着旧签名 cookie 全部报「token 无效」（模式热切换实测复现，
          // 冷启动因缓存冷恰好走了鉴权链而正常）。
          headers: {'Cache-Control': 'no-cache'},
        ),
      );
    } catch (_) {
      // controller 可能已失效，忽略
    }
  }

  // ================= 成果识别桥（方案 C）=================

  /// 注册成果点击 handler 并注入监听脚本。
  ///
  /// handler 随 controller 常驻；监听脚本按页面加载注入（onLoadStop），
  /// 因为每次页面导航 DOM 都会重建。
  void _setupArtifactBridge(InAppWebViewController controller) {
    controller.addJavaScriptHandler(
      handlerName: 'onArtifactClick',
      callback: (List<Object?> args) async {
        // 只打印关键字段与内容长度，不落完整内容（避免大文本/敏感对话进日志）
        if (args.isNotEmpty && args.first is Map) {
          final raw = args.first as Map;
          debugPrint('ARTIFACT_RAW: type=${raw['type']} url=${raw['url']} '
              'path=${raw['path']} '
              'contentLen=${(raw['content'] as String?)?.length ?? 0}');
        }
        if (args.isEmpty || !mounted) return null;
        // origin 校验：hit.path 会直接喂给隧道 SFTP 读取，非隧道页的
        // 调用一律视为伪造（见 _isTunnelOrigin）。
        if (!await _bridgeOriginOk(controller)) return null;
        final raw = args.first;
        if (raw is! Map) return null;
        final hit = parseArtifactHit(raw);
        debugPrint('ARTIFACT_HIT: type=${hit.type} url=${hit.url} '
            'lang=${hit.language} contentLen=${hit.content.length}');
        if (hit.isNone || !mounted) return null;
        await _openArtifact(hit);
        return null;
      },
    );
    // 立即注入一次；页面导航后 onLoadStop 会再次注入。
    controller.evaluateJavascript(source: artifactBridgeJs);
  }

  /// 图片直传桥：注入桥脚本（页面导航 DOM 重建后需重新注入）。
  void _setupPhotoBridge(InAppWebViewController controller) {
    controller.evaluateJavascript(source: photoBridgeJs);
  }

  /// 媒体面板入库桥（2026-12-09 用户要求：DSH-Phone 内一键选图，与下载劫持同纪律——
  /// 页面侧只发请求与收结果，App 侧负责选图与字节回写）：
  /// 页面 callHandler('onMediaPickRequest', {source, requestId}) ⇒ App 开系统选图器
  /// （拍照/相册）⇒ 选完 base64 经 window.__dshMediaPick.deliver(requestId, …) 回写页面。
  /// 页面侧 Promise 以 File 兑现 ⇒ 直接入资产库（不进输入框附件槽、无中间步骤）。
  /// 旧页面版本没有 deliver 钩子 ⇒ 本 handler 回 null 即可；页面侧超时自落回旧桥等待路径。
  void _setupMediaPickBridge(InAppWebViewController controller) {
    controller.addJavaScriptHandler(
      handlerName: 'onMediaPickRequest',
      callback: (List<Object?> args) async {
        if (args.isEmpty || !mounted) return null;
        // origin 校验与成果桥同款：requestId/base64 直接回页面，非隧道页调用视为伪造。
        if (!await _bridgeOriginOk(controller)) return null;
        final raw = args.first;
        if (raw is! Map) return null;
        final source = raw['source'] == 'camera' ? ImageSource.camera : ImageSource.gallery;
        final requestId = raw['requestId']?.toString() ?? '';
        if (requestId.isEmpty) return null;
        final picker = ImagePicker();
        // 尺寸/质量限制与 composer 拍照路径同款：手机照片通常远小于 DSH 单图 20MB 上限。
        final file = await picker.pickImage(
          source: source,
          maxWidth: 4096,
          maxHeight: 4096,
          imageQuality: 90,
        );
        if (file == null || !mounted) return null;
        final name = file.name.isNotEmpty ? file.name : 'image.jpg';
        final mime = _imageMimeForName(name);
        if (mime == null) return null;
        final bytes = await file.readAsBytes();
        if (!mounted) return null;
        final base64 = base64Encode(bytes);
        // requestId/name/mime 可能含引号或中文 ⇒ jsonEncode 保证注入安全（composer 桥同款）。
        await controller.evaluateJavascript(
          source: 'window.__dshMediaPick && window.__dshMediaPick.deliver('
              '${jsonEncode(requestId)}, ${jsonEncode(base64)}, ${jsonEncode(name)}, ${jsonEncode(mime)})',
        );
        return true;
      },
    );
  }

  /// 页面导航后重新注入图片直传桥（每次导航 DOM 重建）。
  void _injectPhotoBridge() {
    final c = _controller;
    if (c == null) return;
    c.evaluateJavascript(source: photoBridgeJs);
  }

  /// 消息输入框文本注入桥：注入桥脚本（页面导航 DOM 重建后需重新注入）。
  ///
  /// adb 设备面板的数据桥也在这里挂：handler 随 controller 常驻（与任务状态桥同
  /// 一约定），脚本随控制器建立注入一次，导航后再注入一次。
  void _setupComposerBridge(InAppWebViewController controller) {
    controller.evaluateJavascript(source: composerBridgeJs);
    controller.addJavaScriptHandler(
      handlerName: 'onAdbResult',
      callback: (List<Object?> args) async {
        if (args.isEmpty) return null;
        // origin 校验：面板内容会被用户当作事实勾选、再一键注入 DSH 输入框。
        // 第三方页面（WebView 里打开的外链）同样能 callHandler('onAdbResult', …)，
        // 不校验就等于让它伪造设备清单、借用户的手把文本喂进 DSH（提示注入）。
        if (!await _bridgeOriginOk(controller)) return null;
        final raw = args.first;
        if (raw is! Map) return null;
        final id = raw['id']?.toString();
        if (id == null) return null;
        _adbPending.remove(id)?.complete(Map<String, dynamic>.from(raw));
        return null;
      },
    );
    controller.evaluateJavascript(source: adbBridgeJs);
  }

  /// 页面导航后重新注入文本注入桥（每次导航 DOM 重建）。
  void _injectComposerBridge() {
    final c = _controller;
    if (c == null) return;
    c.evaluateJavascript(source: composerBridgeJs);
    c.evaluateJavascript(source: adbBridgeJs);
  }

  // ================= 测试机设备面板（原生顶栏入口）=================

  /// 等待页面回传的 adb 请求，按 id 配对（页面侧 65s 超时兜底，这里再兜 70s，
  /// 给主机 60s 扫描看门狗留出回传余量）。
  final Map<String, Completer<Map<String, dynamic>>> _adbPending =
      <String, Completer<Map<String, dynamic>>>{};
  int _adbSeq = 0;

  /// 在页面上下文里请求 DSH 侧 `/adb-devices/*`（同源、同 cookie、同隧道）。
  Future<Map<String, dynamic>> _adbRequest(
      String method, String path, [Map<String, dynamic>? body]) async {
    final c = _controller;
    if (c == null) {
      return <String, dynamic>{'ok': false, 'status': 0, 'error': '页面还没就绪（WebView 未创建）'};
    }
    final id = 'adb-${DateTime.now().millisecondsSinceEpoch}-${_adbSeq++}';
    final completer = Completer<Map<String, dynamic>>();
    _adbPending[id] = completer;
    final encodedBody = body == null ? null : jsonEncode(body);
    try {
      await c.evaluateJavascript(
          source: "window.__dshAdbBridge.request("
              "${jsonEncode(method)}, ${jsonEncode(path)}, "
              "${jsonEncode(encodedBody ?? '')}, ${jsonEncode(id)})");
      return await completer.future.timeout(
        const Duration(seconds: 70),
        onTimeout: () => <String, dynamic>{
          'ok': false,
          'status': 0,
          'error': '页面 70 秒没回传结果（页面可能被销毁或脚本被页面拦截）'
        },
      );
    } catch (e) {
      return <String, dynamic>{'ok': false, 'status': 0, 'error': '请求发不出去：$e'};
    } finally {
      _adbPending.remove(id);
    }
  }

  /// 经页面自带的 composer 桥把文本塞进 DSH 输入框。成功返回 null。
  ///
  /// 只注入不发送：调试消息落进输入框后由用户看过再按发送，避免误触发模型回合
  /// （语音场景才自动发送，见 _injectComposerTextAndSend）。
  Future<String?> _adbInjectText(String text) async {
    final c = _controller;
    if (c == null) return '页面还没就绪，无法注入';
    final result = await c.evaluateJavascript(
        source: "window.__dshComposerBridge.insertText(${jsonEncode(text)})");
    if (result is Map && result['ok'] == false) {
      return '注入失败：${result['error'] ?? '未知错误'}';
    }
    return null;
  }

  /// 顶栏「测试机」入口：底部弹出设备面板。
  Future<void> _openDevicePanel() async {
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (BuildContext sheetContext) => DevicePanelPage(
        request: _adbRequest,
        inject: _adbInjectText,
      ),
    );
  }

  // ================= 任务状态桥（熄屏通知）=================

  /// 注册任务状态 handler 并注入监听脚本。
  ///
  /// handler 随 controller 常驻；监听脚本按页面加载注入（onLoadStop），
  /// 因为每次页面导航 DOM 都会重建。
  void _setupTaskBridge(InAppWebViewController controller) {
    controller.addJavaScriptHandler(
      handlerName: 'onTaskState',
      callback: (List<Object?> args) async {
        if (args.isEmpty) return null;
        // origin 校验：状态会驱动系统通知，非隧道页的调用一律视为伪造
        // （外部页面可借此发虚假「任务完成」通知钓鱼，见 _isTunnelOrigin）。
        if (!await _bridgeOriginOk(controller)) return null;
        final raw = args.first;
        if (raw is! Map) return null;
        final state = raw['state'] as String?;
        debugPrint('[DSH] task state: $state');
        switch (state) {
          case 'running':
            await TaskNotifier.instance.showRunning();
          case 'settled':
            await TaskNotifier.instance.showCompleted();
          case 'failed':
            // G14：失败回合专属通知（旧版 APK 无此分支 = 静默忽略，不误报已完成）
            await TaskNotifier.instance.showFailed();
          case 'approval':
            await TaskNotifier.instance.showApproval();
          case 'approval_clear':
            await TaskNotifier.instance.cancelApproval();
        }
        return null;
      },
    );
    controller.evaluateJavascript(source: taskBridgeJs);
  }

  /// 页面导航后重新注入任务状态桥（每次导航 DOM 重建）。
  void _injectTaskBridge() {
    final c = _controller;
    if (c == null) return;
    c.evaluateJavascript(source: taskBridgeJs);
  }

  // ================= 终端按键桥（侧边栏终端按键条）=================

  /// 注册终端可见态 handler 并注入检测/按键脚本。
  void _setupTerminalBridge(InAppWebViewController controller) {
    controller.addJavaScriptHandler(
      handlerName: 'onTerminalState',
      callback: (List<Object?> args) async {
        if (args.isEmpty || args.first is! Map) return null;
        // origin 校验：非隧道页不应能操纵本 App 的终端按键条显隐
        if (!await _bridgeOriginOk(controller)) return null;
        final visible = (args.first as Map)['visible'] == true;
        debugPrint('[DSH] terminal visible: $visible');
        if (mounted && visible != _terminalVisible) {
          setState(() => _terminalVisible = visible);
        }
        return null;
      },
    );
    controller.evaluateJavascript(source: terminalBridgeJs);
  }

  /// 页面导航后重新注入终端按键桥（每次导航 DOM 重建）。
  void _injectTerminalBridge() {
    final c = _controller;
    if (c == null) return;
    c.evaluateJavascript(source: terminalBridgeJs);
  }

  /// 终端按键条：注入一个按键到当前可见的 xterm 终端。
  Future<void> _sendTerminalKey(String key, int keyCode,
      {bool ctrl = false}) async {
    final c = _controller;
    if (c == null) return;
    final js = "window.__dshTerminalBridge.sendKey("
        "${jsonEncode(key)}, $keyCode, ${ctrl ? 'true' : 'false'}, false, false)";
    final result = await c.evaluateJavascript(source: js) as Object?;
    if (result is Map && result['ok'] == false) {
      _snack('按键注入失败：${result['error'] ?? '未知错误'}');
    }
    debugPrint('[DSH] terminal key: $key${ctrl ? ' (ctrl)' : ''} -> $result');
  }

  /// 侧边栏终端按键条：底部中央半透明胶囊，横向可滚动。
  /// 按键为终端刚需：Esc / Tab / 方向键 / Enter / Ctrl+C / Ctrl+D。
  Widget _buildTerminalKeyBar(BuildContext context) {
    final theme = Theme.of(context);
    final keyStyle = TextStyle(
        fontSize: 12.5, color: theme.colorScheme.onSurface, height: 1.0);
    Widget keyCap(String label, String key, int keyCode, {bool ctrl = false}) =>
        Material(
          color: theme.colorScheme.surfaceContainerHighest.withValues(alpha: 0.92),
          borderRadius: BorderRadius.circular(6),
          child: InkWell(
            borderRadius: BorderRadius.circular(6),
            onTap: () => _sendTerminalKey(key, keyCode, ctrl: ctrl),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
              child: Text(label, style: keyStyle),
            ),
          ),
        );
    return Positioned(
      left: 0,
      right: 0,
      bottom: 8,
      child: Center(
        child: Material(
          color: theme.colorScheme.surface.withValues(alpha: 0.85),
          borderRadius: BorderRadius.circular(12),
          elevation: 3,
          child: SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 5),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                keyCap('Esc', 'Escape', 27),
                const SizedBox(width: 4),
                keyCap('Tab', 'Tab', 9),
                const SizedBox(width: 4),
                keyCap('↑', 'ArrowUp', 38),
                const SizedBox(width: 4),
                keyCap('↓', 'ArrowDown', 40),
                const SizedBox(width: 4),
                keyCap('←', 'ArrowLeft', 37),
                const SizedBox(width: 4),
                keyCap('→', 'ArrowRight', 39),
                const SizedBox(width: 4),
                keyCap('⏎', 'Enter', 13),
                const SizedBox(width: 4),
                keyCap('^C', 'c', 67, ctrl: true),
                const SizedBox(width: 4),
                keyCap('^D', 'd', 68, ctrl: true),
              ],
            ),
          ),
        ),
      ),
    );
  }

  /// 相机/相册选图 → base64 → 注入 DSH 消息输入窗口（附件槽）；
  /// 或选择本地文件 → SFTP 上传 → 注入远程路径文本。
  Future<void> _pickAndSendImage() async {
    final c = _controller;
    if (c == null) return;
    // 选择来源：相册 / 拍照 / 选择文件上传
    final source = await showModalBottomSheet<String>(
      context: context,
      builder: (_) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              leading: const Icon(Icons.photo_library_outlined),
              title: const Text('从相册选择'),
              onTap: () => Navigator.pop(context, 'gallery'),
            ),
            ListTile(
              leading: const Icon(Icons.camera_alt_outlined),
              title: const Text('拍照'),
              onTap: () => Navigator.pop(context, 'camera'),
            ),
            ListTile(
              leading: const Icon(Icons.folder_open_outlined),
              title: const Text('选择文件上传'),
              subtitle: const Text('上传到服务器，路径注入消息框'),
              onTap: () => Navigator.pop(context, 'file'),
            ),
          ],
        ),
      ),
    );
    if (source == null) return;
    if (source == 'file') {
      await _pickAndSendFile();
      return;
    }
    final picker = ImagePicker();
    // 限制尺寸与质量：手机照片通常远小于 DSH 单图 20MB 上限，这里再压缩
    final file = await picker.pickImage(
      source: source == 'camera' ? ImageSource.camera : ImageSource.gallery,
      maxWidth: 4096,
      maxHeight: 4096,
      imageQuality: 90,
    );
    if (file == null || !mounted) return;
    // DSH 附件仅接受 png/jpeg/webp/gif；其它格式直接提示，避免页面侧报错
    final name = file.name.isNotEmpty ? file.name : 'image.jpg';
    final mime = _imageMimeForName(name);
    if (mime == null) {
      ScaffoldMessenger.of(context)
        ..clearSnackBars()
        ..showSnackBar(const SnackBar(
            content: Text('不支持的图片格式，请选择 PNG / JPEG / WebP / GIF')));
      return;
    }
    final bytes = await file.readAsBytes();
    if (!mounted) return;
    final base64 = base64Encode(bytes);
    // name 可能含中文/空格，用 jsonEncode 保证注入安全
    final js =
        "window.__dshPhotoBridge.pickImage('$base64', ${jsonEncode(name)}, '$mime')";
    final result = await c.evaluateJavascript(source: js) as Object?;
    debugPrint('[DSH] photo pick: name=$name mime=$mime '
        'bytes=${bytes.length} result=$result');
    if (!mounted) return;
    // 页面侧注入失败（桥未就绪 / 解码异常）时明确提示，便于排查
    if (result is Map && result['ok'] == false) {
      ScaffoldMessenger.of(context)
        ..clearSnackBars()
        ..showSnackBar(
            SnackBar(content: Text('图片注入失败：${result['error'] ?? '未知错误'}')));
    }
  }

  /// 文本注入后自动发送（语音松手场景）。返回是否成功发送。
  /// 注入失败或找不到发送入口时返回 false（文本已注入，用户可手动发送）。
  Future<bool> _injectComposerTextAndSend(String text) async {
    final c = _controller;
    if (c == null) return false;
    // 先注入文本
    final inj = await c.evaluateJavascript(
        source: "window.__dshComposerBridge.insertText(${jsonEncode(text)})")
        as Object?;
    if (inj is Map && inj['ok'] == false) {
      _snack('文本注入失败：${inj['error'] ?? '未知错误'}');
      return false;
    }
    debugPrint('[DSH] composer text injected: ${text.length} chars');
    // 等 React 同步文本、发送按钮变为可点（DSH 富文本编辑器异步更新）
    await Future<void>.delayed(const Duration(milliseconds: 400));
    if (!mounted) return false;
    // 再触发发送；按钮暂不可用（页面文本同步慢）时再等一拍重试一次
    for (var attempt = 0; attempt < 2; attempt++) {
      final send = await c.evaluateJavascript(
          source: "window.__dshComposerBridge.send()") as Object?;
      if (send is Map && send['ok'] == true) {
        debugPrint('[DSH] composer text sent via ${send['via']}');
        return true;
      }
      // 空 Map（无 ok/error 键）：页面自带 async send 的 Promise 被 Android
      // WebView 序列化为 {}——发送副作用已同步启动，按已发送处理。
      if (send is Map && send.containsKey('ok') == false) {
        debugPrint('[DSH] composer send promise (async page bridge)');
        return true;
      }
      final err = (send as Map?)?['error']?.toString() ?? '';
      final busy = err.contains('暂不可用');
      debugPrint('[DSH] composer send failed: $err');
      if (!busy || attempt == 1) return false;
      await Future<void>.delayed(const Duration(milliseconds: 800));
      if (!mounted) return false;
    }
    return false;
  }

  /// 依据文件名判断 DSH 附件可接受的图片 MIME（png/jpeg/webp/gif）。
  static String? _imageMimeForName(String name) {
    final lower = name.toLowerCase();
    if (lower.endsWith('.png')) return 'image/png';
    if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
    if (lower.endsWith('.webp')) return 'image/webp';
    if (lower.endsWith('.gif')) return 'image/gif';
    return null;
  }

  /// 提示 SnackBar（自动清空旧提示，避免叠加）。
  void _snack(String message) {
    if (!mounted) return;
    ScaffoldMessenger.of(context)
      ..clearSnackBars()
      ..showSnackBar(SnackBar(content: Text(message)));
  }

  /// 选择本地文件 → SFTP 上传到服务器临时目录 → 注入远程路径文本到消息框。
  ///
  /// 大小上限由设置页配置（默认 10M，1~30M）；上传期间显示进度框；
  /// 成功后把服务器本地绝对路径注入消息输入框，用户补充指令后手动发送。
  Future<void> _pickAndSendFile() async {
    final c = _controller;
    if (c == null) return;
    if (!_tunnel.isConnected) {
      _snack('请先连接 SSH 隧道，再选择文件上传');
      return;
    }
    final result = await FilePicker.platform.pickFiles(withData: true);
    if (result == null || result.files.isEmpty) return;
    if (!mounted) return;
    final picked = result.files.single;
    final bytes = picked.bytes;
    final name = picked.name.isNotEmpty ? picked.name : 'upload.dat';
    if (bytes == null || bytes.isEmpty) {
      _snack('无法读取所选文件（可能为空或不可读）');
      return;
    }
    final maxBytes = _uploadMaxMb * 1024 * 1024;
    if (bytes.length > maxBytes) {
      _snack('文件 ${bytes.length ~/ (1024 * 1024)}MB 超过上传上限 '
          '$_uploadMaxMb MB（可在设置 → 工具中调大）');
      return;
    }

    // 上传进度：模态进度框（上传中不可关闭）
    final progress = ValueNotifier<double>(0.0);
    final progressText = ValueNotifier<String>('准备上传…');
    // 本进度框自己的路由句柄：收尾时精确 removeRoute 它，而不是"弹栈顶"
    // （见下方 finally 的注释）。
    Route<dynamic>? dialogRoute;
    showDialog<void>(
      context: context,
      barrierDismissible: false,
      builder: (dialogCtx) {
        dialogRoute ??= ModalRoute.of(dialogCtx);
        return ValueListenableBuilder<double>(
          valueListenable: progress,
          builder: (_, value, __) => AlertDialog(
            title: const Text('上传中…'),
            content: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                LinearProgressIndicator(value: value),
                const SizedBox(height: 12),
                ValueListenableBuilder<String>(
                  valueListenable: progressText,
                  builder: (_, text, __) => Text(
                    text,
                    style: const TextStyle(fontSize: 12),
                  ),
                ),
              ],
            ),
          ),
        );
      },
    );

    String? remotePath;
    Object? uploadError;
    try {
      remotePath = await TunnelService.instance.uploadRemoteFile(
        bytes,
        name,
        onProgress: (sent, total) {
          progress.value = total > 0 ? sent / total : 0.0;
          progressText.value = '$sent / $total 字节';
        },
      );
    } catch (e) {
      // 此前异常裸抛穿过 finally：用户得不到任何失败提示（SFTP 拒绝/隧道
      // 半断时表现为进度框一闪消失、石沉大海），现在统一兜底播报。
      uploadError = e;
      debugPrint('[DSH] uploadRemoteFile failed: $e');
    } finally {
      // 精确移除**本进度框**路由：期间若又 push 了别的页、或系统返回先关了
      // 对话框，用提前捕获的 navigator.pop() 会弹掉当时的栈顶（如用户刚打开
      // 的设置页）。两个进度 Notifier 随本次上传终止一并释放。
      final r = dialogRoute;
      if (r != null && r.isActive) r.navigator?.removeRoute(r);
      progress.dispose();
      progressText.dispose();
    }

    if (!mounted) return;
    if (uploadError != null) {
      _snack('上传失败：$uploadError');
      return;
    }
    if (remotePath == null || remotePath.isEmpty) {
      _snack('上传失败：隧道可能已断开或服务器拒绝写入');
      return;
    }

    // 注入远程路径文本到消息输入框，用户补充指令后发送
    final js = "window.__dshComposerBridge.insertText(${jsonEncode(remotePath)})";
    final inject = await c.evaluateJavascript(source: js) as Object?;
    if (!mounted) return;
    if (inject is Map && inject['ok'] == false) {
      _snack('路径注入失败：${inject['error'] ?? '未知错误'}');
      return;
    }
    _snack('已上传：$remotePath\n路径已注入消息框，请补充指令后发送');
  }

  /// 页面加载完成后注入成果监听脚本（每次导航 DOM 重建后重新绑定）。
  void _injectArtifactBridge() {
    final c = _controller;
    if (c == null) return;
    c.evaluateJavascript(source: artifactBridgeJs);
  }

  /// 打开原生成果查看器：以全屏路由叠在对话之上，关闭即返回对话。
  Future<void> _openArtifact(ArtifactHit hit) async {
    // path 只有文件名时（chips 被隐藏场景），先用候选目录拼接定位云端路径。
    // 注意：这一步现在受 TunnelService.resolveBudget（8 秒）硬性约束。以前它
    // 对每个候选目录做「2 种分隔符 × 3 种路径形态」的逐个 SFTP open 且**没有
    // 超时**，链路一半开时这里就把整个点击吊死——用户看到的是"点了完全没反应"，
    // 只能杀 App。
    final resolved = await _resolveHitPath(hit);
    if (!mounted) return;
    hit = resolved;
    // 反查后仍是相对地址（`var-real\k40_lib.png` 这类）：SFTP 候选只会从家目录
    // 开，硬开 viewer/下载就是伪造的「云端不存在该文件」错误页（2026-11-24 真机
    // 复现）。资源查看/下载原理下只有**完整地址**才取得到内容：这里直接放弃劫持，
    // 把查阅让给 WebView 自身；链接型（有 http(s) url）则清空 path 交给 viewer
    // 走 URL 方式（图片直显 / 网页兜底），复用 WebView 的同源登录态。
    if (hit.path.isNotEmpty && !ArtifactRules.isFullRemoteAddress(hit.path)) {
      final linkUsable =
          hit.url.startsWith('http://') || hit.url.startsWith('https://');
      if (!linkUsable && hit.content.isEmpty) return; // 无名可查：当这次没点
      hit = ArtifactHit(
        type: hit.type,
        url: hit.url,
        language: hit.language,
        content: hit.content,
        path: '',
        dirs: hit.dirs,
        error: hit.error,
      );
    }
    // 资源型成果（apk/压缩包等）：转下载页（含断点续传 + 另存为）。
    // 工具开关：资源下载关闭时不触发下载能力。
    if (hit.type == ArtifactType.resource) {
      // 图片类资源：先给"看"，再给"存"。以前 png/jpg 只能整包下载——
      // 想确认一张截图长什么样也得先存到本机再去文件管理器打开。
      final imageKey = hit.path.isNotEmpty ? hit.path : hit.url;
      if (imageKey.toLowerCase().contains('.svg')) {
        // SVG 是文本：读内容交给网页渲染（Flutter 的 Image.memory 不认 SVG，
        // 而归进"图片"就只会得到"图片解码失败"）。
        if (!_resourceViewEnabled) {
          _toastToolDisabled('资源查看', '已在设置中关闭，重新打开后可预览');
          return;
        }
        final path = hit.path;
        Navigator.of(context).push(
          MaterialPageRoute(
            fullscreenDialog: true,
            builder: (_) => ArtifactViewerScreen(
              type: ArtifactType.html,
              url: hit.url,
              language: '',
              content: hit.content,
              fileName: path.isNotEmpty ? _basename(path) : _basename(hit.url),
              path: path,
              loader: path.isEmpty
                  ? null
                  : () => TunnelService.instance.readRemoteFile(path),
              rawBytesLoader: path.isEmpty
                  ? null
                  : () => TunnelService.instance.readRemoteFileBytes(path),
              initialError: hit.error,
            ),
          ),
        );
        return;
      }
      if (imageKey.isNotEmpty && ArtifactRules.isImageSuffix(imageKey)) {
        final viaUrl =
            hit.url.startsWith('http://') || hit.url.startsWith('https://');
        if ((hit.path.isEmpty && !viaUrl) || !_resourceViewEnabled) {
          // 既拿不到云端路径又没有可打开的链接：退回下载（至少还能用/有明确提示）；
          // 查看开关关闭时同样退回下载。
          if (_resourceDownloadEnabled) {
            _openResourceDownload(hit);
          } else {
            _toastToolDisabled('资源查看', '已在设置中关闭，重新打开后可预览');
          }
          return;
        }
        final path = hit.path; // 可为空：链接型图片由 viewer 直接用 URL 显示
        Navigator.of(context).push(
          MaterialPageRoute(
            fullscreenDialog: true,
            builder: (_) => ArtifactViewerScreen(
              type: ArtifactType.resource,
              url: hit.url,
              language: '',
              content: '',
              fileName:
                  path.isNotEmpty ? _basename(path) : _basename(hit.url),
              path: path,
              // 读原始字节交 Image.memory：绝不能再走一遍文本解码。
              // 无云端路径时不传 loader：viewer 会在字节为空时改用 WebView
              // 按链接直接显示图片（_canShowImageViaUrl，复用同源登录态）。
              rawBytesLoader: path.isEmpty
                  ? null
                  : () => TunnelService.instance.readRemoteFileBytes(path),
            ),
          ),
        );
        return;
      }
      if (_resourceDownloadEnabled) {
        _openResourceDownload(hit);
      } else {
        // 开关关闭时原来是裸 `return`：点了没任何反应，与"App 坏了"无法区分。
        _toastToolDisabled('资源下载', '已在设置中关闭，重新打开后可下载');
      }
      return;
    }
    // 工具开关：资源查看关闭时不打开查看器。
    if (!_resourceViewEnabled) {
      _toastToolDisabled('资源查看', '已在设置中关闭，重新打开后可预览');
      return;
    }
    // 文件型成果：内容经 SSH 读取云端文件（复用隧道会话），打开后异步加载。
    final loader = hit.type == ArtifactType.file && hit.path.isNotEmpty
        ? () => TunnelService.instance.readRemoteFile(hit.path)
        : null;
    // 另存为时读取原始字节（保留原始编码，如 GBK）。
    final rawBytesLoader = hit.type == ArtifactType.file && hit.path.isNotEmpty
        ? () => TunnelService.instance.readRemoteFileBytes(hit.path)
        : null;
    Navigator.of(context).push(
      MaterialPageRoute(
        fullscreenDialog: true,
        builder: (_) => ArtifactViewerScreen(
          type: hit.type,
          url: hit.url,
          language: hit.language,
          content: hit.content,
          loader: loader,
          fileName: hit.path.isNotEmpty ? _basename(hit.path) : null,
          // 出错时要能看见"试过哪条路径"：没有 adb 的现场，这是唯一线索。
          path: hit.path,
          rawBytesLoader: rawBytesLoader,
          // JS 侧取内容失败时回传的原因：让界面说"为什么没内容"，
          // 而不是笼统一句"无内容可查看"。
          initialError: hit.error,
        ),
      ),
    );
  }

  /// 工具开关关闭时的提示（原来是无提示 `return`）。
  void _toastToolDisabled(String toolName, String detail) {
    if (!mounted) return;
    ScaffoldMessenger.of(context)
      ..clearSnackBars()
      ..showSnackBar(SnackBar(content: Text('$toolName$detail')));
  }

  /// 解析成果云端路径：path 已含路径分隔符视为完整路径；否则用候选目录
  /// （[ArtifactHit.dirs]）逐个拼接并经 SFTP 验证，返回首个可打开的路径。
  ///
  /// 链接型资源（path 为空、url 非空，如 `/api/files/xxx.apk`）时，
  /// 用 URL 文件名 + 候选目录拼接定位，避免"不支持直接下载"。
  Future<ArtifactHit> _resolveHitPath(ArtifactHit hit) async {
    if (!_looksLikeBareName(hit.path)) return hit;
    var base = hit.path;
    if (base.isEmpty && hit.url.isNotEmpty) {
      base = _basename(hit.url); // 链接型资源兜底：从 URL 提取文件名
    }
    if (base.isEmpty || hit.dirs.isEmpty) return hit;
    final resolved =
        await TunnelService.instance.resolveRemotePath(base, hit.dirs);
    if (resolved == null || resolved.isEmpty) return hit;
    return ArtifactHit(
      type: hit.type,
      url: hit.url,
      language: hit.language,
      content: hit.content,
      path: resolved,
      dirs: hit.dirs, // 旧实现在这里把 dirs 丢了：解析失败后无从二次补救
      error: hit.error,
    );
  }

  /// 是否"只是个文件名"（值得用候选目录去反查）。
  ///
  /// 旧判据是"含 `/` 或 `\` 就当完整路径直接早退"，于是 `./report.md`、
  /// `out/app.apk`、`~/x.md` 这类**相对路径**永远得不到目录反查的救机。
  /// 注意：反查**失败**后不再拿相对路径硬开查看器/下载——相对地址只可能从
  /// 家目录开出来，硬开就是伪造的"云端不存在该文件"（守卫见
  /// [ArtifactRules.isFullRemoteAddress] 在 `_openArtifact` 的用法）。
  static bool _looksLikeBareName(String path) {
    if (path.trim().isEmpty) return true;
    final p = path.trim();
    // 绝对路径：Linux `/x`、Windows `C:\x` 或 `\\server\share`（UNC）。
    // 除此之外一律值得反查——真机上 `outputs/报告.md`、`build/app.apk` 这类
    // **相对路径**此前因为含 `/` 被当完整路径直接放行，SFTP 从家目录打开
    // 必然 noSuchFile → 用户看到"云端不存在该文件"，而 chips 的目录其实就在手里。
    final absolute = p.startsWith('/') ||
        p.startsWith(r'\') ||
        p.startsWith(r'\\') ||
        RegExp(r'^[a-zA-Z]:[\\/]').hasMatch(p);
    return !absolute;
  }

  /// 资源型成果：经 SSH 下载（复用隧道会话），打开下载页。
  ///
  /// 仅当云端路径可用（文件成果按钮的 title/aria-label）时经 SFTP 下载；
  /// 仅含链接地址的资源无法取得远端路径，提示不支持直接下载。
  /// 立即打开下载页（任务后台启动），避免等待 SFTP 打开导致"点开灰屏/无反应"。
  void _openResourceDownload(ArtifactHit hit) {
    if (!mounted) return;
    if (hit.path.isEmpty) {
      ScaffoldMessenger.of(context)
        ..clearSnackBars()
        ..showSnackBar(const SnackBar(
            content: Text('该资源只有链接、拿不到云端路径，无法直接下载')));
      return;
    }
    // 相对路径（`var-real\k40_lib.png`）从家目录开必然 noSuchFile：不下发一个
    // 注定失败的下载任务，直接说清楚定位不了。
    if (!ArtifactRules.isFullRemoteAddress(hit.path)) {
      ScaffoldMessenger.of(context)
        ..clearSnackBars()
        ..showSnackBar(const SnackBar(
            content:
                Text('云端路径是相对地址，无法定位到云端文件，不支持直接下载')));
      return;
    }
    final task = DownloadManager.instance.start(hit.path);
    Navigator.of(context).push(
      MaterialPageRoute(
        fullscreenDialog: true,
        builder: (_) => DownloadScreen(task: task),
      ),
    );
  }

  /// 取路径最后一段（兼容 `/` 与 `\` 分隔，并去掉 `?query`/`#fragment`），
  /// 用于查看器/下载页的保存文件名。
  static String _basename(String p) => DownloadManager.basename(p);

  // ================= WebView 加载回调 =================
  //
  // 降噪总原则：**页面失败 ≠ 立刻报错**，先问一句"链路健康吗"。
  //  - 不健康 → 这不是页面问题，是链路问题：不弹红色错误页、不烧页面重试次数，
  //    只记下 `_pageNeedsReload` 并请监督器核实链路（它会判定假死并当场重建，
  //    恢复后由 [_onTunnelState] 自动补载）。历史版本就是在隧道不在位时照样
  //    弹全屏错误页 + 连试 3 次，用户看到的"无法加载远程界面"大多是这么来的。
  //  - 健康 → 才是真正的页面问题：有限次自动重试，仍失败才给一张轻量错误卡。

  /// 主文档加载的代数。**只在 WebView 真正的 `onLoadStart` 回调里递增**：
  /// `_retryLoad` 等处也会手动补一次 [_onPageLoadStart]（保证遮罩一定亮起来），
  /// 若在那里递增，同一次导航就会被打两次、把随后 `onLoadStop` 的结论判成过期。
  ///
  /// 用途：`onLoadStop` 要 await 一次 JS 读正文，期间可能已经有新一轮加载起来了
  /// （自愈重试 / 用户刷新 / 端口搬运），异步回来的结论必须认领到**自己那一次**加载上，
  /// 否则会把上一轮的鉴权结论记到新加载的账上。
  int _loadSeq = 0;

  /// WebView `onLoadStart` 回调入口。
  void _onWebViewLoadStart() {
    _loadSeq++;
    _onPageLoadStart();
  }

  void _onPageLoadStart() {
    _loadTimeoutTimer?.cancel();
    if (!mounted) return;
    _mainFrameHttpError = false;
    _jarHasDshAuthCookie = null;
    // 只解锁"同一次加载只按 401 处理一次"，**不动任何自愈预算**：预算若在这里清零，
    // 401 失败页就等于自己给自己发重试券（2026-12-03 K90 真机 ≈20 次/秒的成因）。
    _auth.onLoadStart();
    setState(() {
      _pageLoading = true;
      _authError = false;
      _pageError = null;
      _loadProgress = 0;
    });
    // 超时保护：长时间卡住时提示用户，避免无限黑屏。
    _loadTimeoutTimer = Timer(_loadTimeout, () {
      if (!mounted || !_pageLoading) return;
      setState(() {
        _pageLoading = false;
        _pageError = _appendQosHintIfTimeout(
            '加载超时（${_loadTimeout.inSeconds} 秒未完成）。\n'
            '请检查服务器状态、网络连接，或在设置中调大超时后重试。');
      });
      _pageNeedsReload = true;
      // 无论隧道自称什么状态都请监督器复核：自称 connected 却拉不出页面，
      // 正是"半开假死"最常见的现场。
      TunnelService.instance.reportPageFailureAndAsk('timeout');
      if (_tunnel.healthy) _schedulePageRetry();
    });
  }

  void _onPageProgress(int progress) {
    if (!mounted || !_pageLoading) return;
    setState(() => _loadProgress = progress);
  }

  /// 主文档加载收尾：**先认正文，再记鉴权账**——顺序就是这一层的要害。
  ///
  /// 401 的鉴权失败页在 Chromium 眼里同样是"正常文档落地"，`onLoadStop` 照触发；
  /// 而 `onReceivedHttpError` 对主文档**未必回调**（命中缓存、错误页复用、部分 ROM 的
  /// WebView 实现都会漏掉它）。旧实现在这里先记账、后异步认正文，等于把失败页当
  /// "鉴权链走通"：`_lastAuthorizedPort` 记成漂过去的端口、自愈预算每轮重新发放
  /// →「带 Token 重试」的闸门恒为 0 → loadUrl→秒回缓存错误页→onLoadStop→认正文→再重试，
  /// 一圈 50ms、≈20 次/秒，而且 [_retryLoad] 在同一帧里把刚要显示的鉴权卡清空，
  /// 用户永远看不到"Token 已失效，请重填"（2026-12-03 K90 真机实录）。
  ///
  /// 现在：**鉴权结论出来之前，一个预算字段都不许动**。
  Future<void> _onPageLoadStop({
    required InAppWebViewController controller,
    String? url,
  }) async {
    _loadTimeoutTimer?.cancel();
    final seq = _loadSeq;
    final bool reportedByCallback = _mainFrameHttpError;
    // 回调没报，就认正文——正文是唯一不会说谎的证据。
    final bool authPage = !reportedByCallback &&
        await _readMainFrameAuthFailure(controller, url: url);
    if (!mounted || seq != _loadSeq) return; // 已被新一轮加载取代：结论作废
    // 读正文期间 onReceivedHttpError 可能才姗姗到，一并采信。
    final bool mainFrameFailed = reportedByCallback || _mainFrameHttpError;
    _mainFrameHttpError = false;
    _pageRetryCount = 0;
    _pageNeedsReload = false;
    setState(() {
      _pageLoading = false;
      _loadProgress = 100;
    });
    if (mainFrameFailed) return; // 主文档吃到 HTTP 错误：这次不算"鉴权成功"
    if (authPage) {
      // 刚才这次可能被记成了"成功鉴权端口"——撤回来，否则下一次自愈会往这个错的端口上搬
      // （cookie 恰恰不在那儿）。
      if (_lastAuthorizedPort == TunnelService.instance.activeLocalPort) {
        _lastAuthorizedPort = null;
      }
      debugPrint('[DSH] 主文档正文是 DSH 鉴权失败文本 → 按 401 处理'
          '（连续第 ${_auth.consecutiveFailures + 1} 次，'
          'token 重试 ${_auth.tokenRetries}/${_auth.maxTokenRetries}，'
          '端口搬运 ${_auth.portRestores}/${_auth.maxPortRestores}）');
      _onAuthError(401);
      return;
    }
    final uri = Uri.tryParse(url ?? '');
    if (uri != null &&
        uri.scheme == 'http' &&
        (uri.host == '127.0.0.1' || uri.host == 'localhost') &&
        uri.hasPort) {
      // 这里**不比对当前生效端口**：端口刚漂过时按新端口比，会把刚加载成功的页面
      // 判成第三方页，_lastAuthorizedPort 就永远记不上。
      _lastAuthorizedPort = uri.port;
    }
    // **正文干净落地才算鉴权链走通**，此时才重新发放自愈预算。
    _auth.verifiedCleanLoad();
  }

  /// 读主文档正文，判断它是不是 DSH 的鉴权失败页（见 [looksLikeDshAuthRequired]）。
  ///
  /// 读不到（controller 失效、JS 卡住）一律返回 false：**宁可放过也不误判**——误判会
  /// 白烧一次自愈预算；真 401 还有 `onReceivedHttpError` 这条主路，以及 [_auth] 的
  /// 总量闸门兜着。超时是必须的：这个 await 卡在 `onLoadStop` 的收尾上，不能把
  /// 进度遮罩拖成永久转圈。
  Future<bool> _readMainFrameAuthFailure(InAppWebViewController controller,
      {required String? url}) async {
    if (!_isTunnelOrigin(url)) return false; // 第三方页的正文不归我们管
    try {
      final raw = await controller
          .evaluateJavascript(source: '''
            (function () {
              try { return (document.body && document.body.innerText || '').slice(0, 160); }
              catch (e) { return ''; }
            })();
          ''')
          .timeout(const Duration(milliseconds: 250));
      final text = raw is String ? raw : raw?.toString();
      return mounted && looksLikeDshAuthRequired(text);
    } catch (_) {
      return false; // controller 已失效 / JS 超时：这次不判，下次加载再判
    }
  }

  int _pageRetryCount = 0;

  /// 错误卡片的技术细节是否展开（默认折叠，避免一屏技术噪音）。
  bool _pageErrorExpanded = false;

  void _onPageError(String message) {
    _loadTimeoutTimer?.cancel();
    if (!mounted) return;
    _pageNeedsReload = true;
    if (!_tunnel.healthy) {
      // 链路问题，不是页面问题：错误文案只留作技术细节（界面不渲染它），
      // 交给监督器判定假死并重建，恢复后自动补载。
      setState(() {
        _pageLoading = false;
        _pageError = message;
      });
      TunnelService.instance.reportPageFailureAndAsk('onError');
      return;
    }
    setState(() {
      _pageLoading = false;
      _authError = false;
      _pageError = _appendQosHintIfTimeout(message);
    });
    // 隧道在位但页面偶发失败（HTTP 5xx / 资源超时）：有限次自动重试可自愈
    _schedulePageRetry();
  }

  Future<void> _clearTunnelAuthCookies() async {
    final controller = _controller;
    if (controller == null || _config.activeModeToken.trim().isEmpty) return;
    try {
      final origin = Uri.parse(_targetUrl).origin;
      await CookieManager.instance().deleteCookies(
            url: WebUri(origin),
            webViewController: controller,
          );
      debugPrint('[DSH] 已清除当前隧道源的旧鉴权 cookie，准备重新鉴权');
    } catch (e) {
      debugPrint('[DSH] 清除旧鉴权 cookie 失败（继续重载）：$e');
    }
  }

  Future<void> _reloadAfterRecovery({required bool resetAuthCookies}) async {
    if (!mounted || _controller == null) return;
    if (resetAuthCookies) await _clearTunnelAuthCookies();
    if (!mounted) return;
    await _retryLoad();
  }

  /// Token 鉴权失败（HTTP 401/403）。
  ///
  /// **先排除"本地端口漂了"**——这是回前台最常见、也最容易被误判成"Token 失效"的一种：
  /// DSH 的登录 cookie 名字里带着 `127.0.0.1:<端口>`，隧道重建时借了别的端口，那颗 cookie
  /// 就查不到；此时若保存的 Token 已随服务端重启而轮换（进程启动时生成），主文档必然 401。
  /// 拿同一个废 Token 重试一万次也不会变好，唯一真正管用的是**把本地入口搬回上次成功鉴权
  /// 的那个端口**（正是用户手动杀进程所做的事，见 [TunnelService.rebindLocalPort]）。
  ///
  /// 端口没问题才按"鉴权本身失败"处理：先**自动带已保存的 Token 重试一次**再下结论
  /// （服务端刚重启、30 天签名 cookie 尚未续上都可能瞬时 401，一上来就喊"你的 Token
  /// 已失效"是误报式打扰；[_loadTargetUrl] 带 `Cache-Control: no-cache`，重试会真正重跑
  /// token → 303 → Set-Cookie 鉴权链）。仍然 401 才展示内嵌 Token 输入框。
  void _onAuthError(int statusCode) {
    _loadTimeoutTimer?.cancel();
    if (!mounted) return;
    // 同一次加载只按鉴权失败处理一次：`onReceivedHttpError` 与"认正文"兜底可能对同一次
    // 401 各报一遍（旧实现就是这条双触发路径），重复处理就是重复自愈 = 加倍刷页。
    if (!_auth.claimThisLoad()) return;
    final current = TunnelService.instance.activeLocalPort;
    // 0) **先问 cookie jar**。冷启动（新进程）时 `_lastAuthorizedPort` 是空的，光靠内存
    //    账本认不出"该搬回哪个端口"——2026-11-27 真机就是这么又炸了一次：上一个世代还没
    //    退干净、占着配置端口 :3081，新进程借了随机端口 3094，于是主文档 401，而 App 只
    //    好劝用户"重填 Token"（填了也没用）。cookie 是**跨进程、跨重启都还在**的那份证据：
    //    它的名字唯一决定了自己是在哪个端口签发的（浏览器发 cookie 不看端口）。
    //    预算闸门（同一个 from 只搬一次 + 总量上限）挡在异步读 jar 之前，
    //    免得两个端口来回搬时无限轮转地去跨原生层。
    if (!_authPortRecovering &&
        current != null &&
        _auth.canTryPortRestore(from: current)) {
      _authPortRecovering = true;
      unawaited(_recoverPortByCookie(statusCode, current));
      return;
    }
    _authErrorWithoutPortRecovery(statusCode);
  }

  /// 从 cookie jar 里认出"活 cookie 属于哪个端口"，能把本地入口搬回去就搬。
  ///
  /// 搬不动（端口被第三方或上一世代的僵尸监听占着）、或 jar 里根本没有 DSH 鉴权
  /// cookie（= 真的从没鉴权成功过 / Token 确实失效），才落到 [_authErrorWithoutPortRecovery]
  /// 那套"重试一次 → 要用户填 Token"的流程。
  Future<void> _recoverPortByCookie(int statusCode, int current) async {
    int? fromCookie;
    try {
      fromCookie = await _cookieAuthorizedPort(current);
    } catch (e) {
      // 读不到 jar 就退回旧的内存账本，绝不因为原生层抽风而什么都不做。
      debugPrint('[DSH] 读 cookie jar 失败（按"无 cookie"处理）：$e');
    } finally {
      _authPortRecovering = false;
    }
    if (!mounted) return;
    final expected = _lastAuthorizedPort;
    final target = fromCookie ??
        (expected != null && expected != current ? expected : null);
    // 闸门用 [_auth] 的记账而不是单格字段：来回搬的两次 `from` 不同，单格记忆每轮被
    // 覆写，永远放行（这正是两个端口能一直来回抖的原因）。
    if (target == null ||
        target == current ||
        !_auth.canRestorePort(from: current, to: target)) {
      _authErrorWithoutPortRecovery(statusCode);
      return;
    }
    _auth.didRestorePort(from: current, to: target);
    _snackThrottled(fromCookie != null
        ? '本地端口漂到 $current，正在按已登录的 Cookie 搬回 :$target…'
        : '本地端口漂到 $current，正在搬回 $target 以延用已登录的会话…');
    await _restoreAuthorizedPort(target, driftedFrom: current);
  }

  /// 隧道 origin 在 cookie jar 里那批 cookie 的**名字**，反查哪一颗 DSH 登录 cookie 是活的。
  ///
  /// `getCookies` 按 URL 取，但 cookie 的存取**不看端口**（同主机共享 jar），所以拿当前
  /// 端口去查也能捞到别的端口签发的 `dsh-auth-*`——这正是我们要的。
  Future<int?> _cookieAuthorizedPort(int current) async {
    final configPort = TunnelService.instance.configLocalPort;
    final expected = _lastAuthorizedPort;
    const host = '127.0.0.1';
    final cookies = await CookieManager.instance()
        .getCookies(url: WebUri('http://$host:${configPort ?? current}/'));
    // 记一笔"jar 里到底有没有 DSH 登录 cookie"：鉴权卡要据此把"Token 失效"和
    // "连那颗 30 天 Cookie 也没了"分开讲清楚——两者都失效时唯一出路就是重填 Token。
    _jarHasDshAuthCookie =
        cookies.any((c) => c.name.startsWith(dshAuthCookiePrefix));
    return findAuthorizedPort(
      cookies.map((c) => c.name),
      host: host,
      // 顺序 = 可信度：配置端口（cookie 最常签在这儿）→ 本次会话成功鉴权过的端口 →
      // 当前端口 → 整个保留池（历史上借过的都可能留过名字）。
      candidatePorts: <int>[
        if (configPort != null) configPort,
        if (expected != null) expected,
        current,
        for (var p = tunnelFallbackPoolMin; p <= tunnelFallbackPoolMax; p++) p,
      ],
    );
  }

  /// 端口层面无解时的鉴权处理：先带已保存的 Token 自动重试一次，仍然 401 才要用户填。
  void _authErrorWithoutPortRecovery(int statusCode) {
    if (!mounted) return;
    if (_auth.canRetryWithToken(
        hasSavedToken: _config.activeModeToken.isNotEmpty)) {
      _auth.didRetryWithToken();
      _authPortDrift = false;
      _snackThrottled('鉴权未通过，正在用已保存的 Token 重试…');
      unawaited(_reloadAfterRecovery(resetAuthCookies: true));
      return;
    }
    // 预算烧完：**明确报错，不再自愈**。这是用户唯一能看到"到底哪儿不行"的时刻——
    // 旧实现在这里被无限重试抢先（[_retryLoad] 同一帧就把这张卡清掉了），于是 Token
    // 与 Cookie 双双失效这种"只能重填 Token"的死局，表现出来的却是进度条疯狂闪。
    // 文案要把 Token 与 Cookie 各自的状态分开讲清：[_jarHasDshAuthCookie] 是刚从
    // cookie jar 里问出来的实据，不是猜的。
    final cookieState = switch (_jarHasDshAuthCookie) {
      false => 'WebView 里连 DSH 的登录 Cookie 都没有（从没签发过，或已过期被清）。',
      true => 'WebView 里那颗按端口签发的 DSH 登录 Cookie 也已对这个端口失效'
          '（签名密钥随服务端重启而换，搬端口也救不回来）。',
      _ => 'WebView 里的 DSH 登录 Cookie 也已失效或不可用。',
    };
    debugPrint('[DSH] 鉴权自愈预算用尽 → 停在鉴权卡，等用户重填 Token'
        '（连续失败 ${_auth.consecutiveFailures} 次，'
        'token 重试 ${_auth.tokenRetries}/${_auth.maxTokenRetries}，'
        '端口搬运 ${_auth.portRestores}/${_auth.maxPortRestores}，'
        'HTTP $statusCode，jarDshCookie=$_jarHasDshAuthCookie）');
    setState(() {
      _pageLoading = false;
      _authError = true;
      _authPortDrift = false;
      // 说清"去哪拿 Token"：它是 `dsh web` 启动时打印的入口 URL 上 `?token=` 那段，
      // 只存在于那次进程运行期间（进程一重启就换）。只说"Token 已失效"等于让用户
      // 自己去猜去哪儿找。
      _pageError = '访问被拒绝（HTTP $statusCode）：远程服务已启用 Token 鉴权，'
          '当前保存的 Token 已失效（DSH 进程每次启动都会换一个 Token）。'
          '$cookieState\n'
          '两者都已作废，自动重试到此为止——只能重填 Token：'
          '在服务器上运行 `dsh web`，把打印的「dsh web: http://…?token=XXXX」里 '
          'token= 后面那段贴到下方，保存后自动重连。';
    });
  }

  /// 换服务端 / 换实例 / 换 Token 时清掉鉴权账本。
  ///
  /// `_lastAuthorizedPort` 记的是"**那个服务端**在哪个端口上给这台 WebView 签过 cookie"：
  /// 换实例就是换签名密钥，端口对上也没用，留着它会让 401 自愈去搬一个毫无意义的端口。
  void _resetAuthBookkeeping() {
    _lastAuthorizedPort = null;
    _authPortDrift = false;
    _mainFrameHttpError = false;
    _authPortRecovering = false;
    _jarHasDshAuthCookie = null;
    // 换服务端 / 换 Token 是人发起的新账：自愈预算一并重新发放。
    _auth.reset();
  }

  /// 把本地入口搬回上次成功鉴权的端口，让那枚 DSH 登录 cookie 重新被认出来。
  ///
  /// 搬得回去就静默重载（用户只会看到一条"正在搬回…"的短提示）；搬不回去——那个端口
  /// 正被别的程序、或上一世代 isolate 的僵尸监听占着——就把**真实原因**写进错误卡，
  /// 并把「重启应用」摆成能真正解决它的动作（用户今天本来就在手动杀进程）。
  Future<void> _restoreAuthorizedPort(int port,
      {required int driftedFrom}) async {
    final ok = await TunnelService.instance
        .rebindLocalPort(port, reason: '主文档 401：登录 cookie 按端口签发');
    if (!mounted) return;
    if (ok) {
      await _retryLoad();
      return;
    }
    // **搬失败不许把这条路锁死**。端口占用常常是瞬时的（上一世代 isolate 的僵尸监听
    // 还没退干净），而用户正是那个会去把占用者关掉、然后点「重试」的人。所以只释放
    // 这个 `from` 的"只搬一次"资格，总量仍由 [_auth] 的 maxPortRestores / 连续失败上限
    // 兜住——不会因为一次瞬时占用就和我们永别，也不会被它骗着无限来回搬。
    _auth.restorePortFailed(from: driftedFrom, to: port);
    setState(() {
      _pageLoading = false;
      _authError = true;
      _authPortDrift = true;
      _pageError = '本地入口从 :$port 漂到了 :$driftedFrom，而且搬不回去——那个端口正被'
          '别的程序或上一世代残留的监听占着。\n'
          'DSH 的登录 Cookie 按端口签发，端口一换就必须重新鉴权，而保存的 Token 已随'
          '服务端重启失效。\n'
          '两个办法：①「重启应用」找回原端口（推荐，不用重填 Token）；'
          '②在下方填入最新的访问 Token。';
    });
  }

  /// 保存内嵌输入的新 Token 到当前实例配置（按模式存对应字段），并重载页面。
  Future<void> _saveTokenAndReload() async {
    final token = _tokenCtrl.text.trim();
    if (token.isEmpty) return;
    final updated = switch (_config.mode) {
      SSHConfig.modeZcode => _config.copyWith(zcodeToken: token),
      SSHConfig.modeSvc2 => _config.copyWith(svc2Token: token),
      _ => _config.copyWith(accessToken: token),
    };
    await SSHConfig.saveProfile(_activeIndex, updated);
    if (!mounted) return;
    setState(() {
      _profiles[_activeIndex] = updated;
      _config = updated;
      _authError = false;
      _pageError = null;
      _pageLoading = true;
      _loadProgress = 0;
    });
    // 换了 Token 就是重新开始一段鉴权：旧的"成功端口"属于废 Token 时代，不作数。
    _resetAuthBookkeeping();
    await _loadTargetUrl();
    _onPageLoadStart();
  }

  /// 页面加载失败后的有限自动重试（最多 3 次，间隔递增 3s/6s/9s）。
  ///
  /// 到点时若链路已不健康，**不烧**页面重试次数——那是链路的事，交给监督器；
  /// 页面重试只负责处理"链路好着但页面偶发抽风"。
  void _schedulePageRetry() {
    if (_pageRetryCount >= 3) return;
    _pageRetryCount++;
    final delay = Duration(seconds: 3 * _pageRetryCount);
    Future<void>.delayed(delay, () {
      if (!mounted || _pageError == null) return;
      if (!_tunnel.healthy) {
        TunnelService.instance.reportPageFailureAndAsk('retry');
        return;
      }
      _retryLoad();
    });
  }

  Future<void> _retryLoad() async {
    setState(() {
      _authError = false;
      _pageError = null;
      _pageLoading = true;
      _loadProgress = 0;
    });
    await _loadTargetUrl();
    _onPageLoadStart();
  }

  // ================= UI =================

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      // 边缘到边缘：顶栏延伸到系统状态栏区域（无 SafeArea 顶部留白）
      body: Column(
        children: [
          _buildTopBar(context),
          Expanded(child: _buildBody()),
        ],
      ),
    );
  }

  /// 自定义全屏顶栏：背景延伸到状态栏区域（边缘到边缘），内容用 SafeArea 避让状态图标。
  ///
  /// 启用主机监控且已连接时，趋势曲线叠加在左侧"DSH-Phone"标题区域内
  /// （左侧最老、右侧最新，纵轴高度即百分比），顶栏整体保持简洁；
  /// 点击该标题区域弹出资源监控仪表盘（最新值详情 + 时间/百分比刻度曲线）。
  Widget _buildTopBar(BuildContext context) {
    final theme = Theme.of(context);
    // 曲线数据来自"默认主机资源监控"实例（独立采集隧道），
    // 与当前连接实例/隧道状态无关：任一实例连接时都显示监控实例的值。
    final showTrend = _hostMonitorEnabled &&
        TunnelService.instance.monitorProfileIndex != null;
    // 顶栏图标一律紧凑密度：默认 IconButton 触摸目标 48dp，五个图标就吃掉
    // 240dp，窄屏手机上（开 Unsloth + GitHub + 长实例别名时）会把最右边的
    // "设置"整个挤出屏幕，谁都点不到。IconButton 的密度取
    // visualDensity 参数，缺省落到 Theme.of(context).visualDensity，故在此
    // 包一层 Theme 统一收小（只作用于图标簇与设置按钮这一小撮子树）。
    final compactIconTheme = theme.copyWith(
      visualDensity: VisualDensity.compact,
    );
    return Container(
      color: theme.colorScheme.surface,
      child: SafeArea(
        bottom: false,
        child: Row(
          children: [
            const SizedBox(width: 12),
            // DSH-Phone 标题区域：背景叠加趋势曲线（仅此区域，不铺满整条顶栏）。
            // 监控可用时点击该区域弹出资源监控仪表盘（最新值详情 + 刻度曲线）；
            // 未开监控/未设监控实例（showTrend=false）时不响应点击。
            GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: showTrend ? () => showHostMonitorDashboard(context) : null,
              child: Container(
                padding: const EdgeInsets.symmetric(vertical: 4, horizontal: 8),
                child: Stack(
                children: [
                  if (showTrend)
                    Positioned.fill(
                      child: ListenableBuilder(
                        listenable: HostMonitor.instance,
                        builder: (context, _) => CustomPaint(
                          painter: HostTrendPainter(
                            samples: HostMonitor.instance.samples,
                          ),
                        ),
                      ),
                    ),
                  // 文字半透明底：曲线透出时仍清晰。
                  // 顶栏名称跟随当前连接模式：Zcode 模式显示 ZCode-Phone。
                  Container(
                    color: theme.colorScheme.surface.withValues(alpha: 0.7),
                    padding: const EdgeInsets.symmetric(vertical: 2),
                    child: Text(
                      _config.isZcodeMode ? 'ZCode-Phone' : 'DSH-Phone',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: theme.textTheme.titleMedium,
                    ),
                  ),
                ],
              ),
              ),
            ),
            // 图标簇占满剩余宽度并右对齐（等价于"标题靠左 + 图标靠右"），
            // 但多到放不下时改为横向滚动，而不是 RenderFlex overflow 把右边
            // 按钮推出屏幕。这里刻意不用 Spacer + Flexible：两者都带权重会
            // 平分剩余空间，图标明明放得下也得横着滑。
            Expanded(
              child: Align(
                alignment: Alignment.centerRight,
                child: Theme(
                  data: compactIconTheme,
                  child: SingleChildScrollView(
                    scrollDirection: Axis.horizontal,
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        // 模式切换：只有 DSH 时不显示（见 _buildModeSwitcher）
                        _buildModeSwitcher(),
                        // 连接状态 / 主动刷新：旧版顶栏**没有任何重连入口**，隧道假死时
                        // 用户只能杀 App。现在状态点一眼看出健康与否，点一下 = 立即端到端
                        // 探活（探不通当场强制重建），并把结果一句话告诉用户。
                        // 该图标占一格顶栏宽度，默认隐藏（设置页「顶栏连接刷新按钮」可开）；
                        // 隐藏期间连接健康仍由实例标签的状态点体现，链路真出问题时
                        // _buildTunnelBanner 上另有「立即重试」走同一条 _refreshConnection。
                        if (_topbarRefreshEnabled) _buildConnectionButton(context),
                        _buildInstanceSwitcher(context),
                        // 测试机设备面板：只有 DSH 模式有意义（Zcode 模式页面不是 DSH，
                        // 没有 /adb-devices 这条路由，点了只会报错）。
                        if (!_config.isZcodeMode && _devicePanelEnabled)
                          IconButton(
                            tooltip: '测试机设备',
                            icon: const Icon(Icons.devices_other_outlined),
                            onPressed: _openDevicePanel,
                          ),
                        // Unsloth 入口：全部实例未启用时隐藏（首页无意义）
                        if (_unslothAvailable)
                          IconButton(
                            tooltip: 'Unsloth Studio',
                            icon: const Icon(Icons.science_outlined),
                            onPressed: _openUnsloth,
                          ),
                        // GitHub 入口：全局开关启用时显示
                        if (_githubAvailable)
                          IconButton(
                            tooltip: 'GitHub',
                            icon: const Icon(Icons.code_outlined),
                            onPressed: _openGithub,
                          ),
                      ],
                    ),
                  ),
                ),
              ),
            ),
            // 设置永远钉在最右侧、不参与滚动：它是唯一退出/改配置的入口，
            // 被挤出屏幕等于把 App 锁死。
            Theme(
              data: compactIconTheme,
              child: IconButton(
                tooltip: '设置',
                icon: const Icon(Icons.settings),
                onPressed: _openSettings,
              ),
            ),
            const SizedBox(width: 4),
          ],
        ),
      ),
    );
  }

  /// 顶栏模式切换入口，形态由本实例可用模式数（[SSHConfig.availableModes]）决定：
  ///
  ///  - **只有 DSH**：不显示。Zcode / Svc2 都关掉时，场上只有一个模式，
  ///    摆一个"自己切自己"的图标既白占一格（还把"设置"挤下屏幕），又误导
  ///    用户以为有隐藏模式；
  ///  - **两个模式**：一键翻转到另一个；
  ///  - **三个模式**：下拉直接选，省得连点两下才绕回来。
  Widget _buildModeSwitcher() {
    final modes = _config.availableModes;
    if (modes.length < 2) return const SizedBox.shrink();
    if (modes.length == 2) {
      final other = modes.firstWhere((m) => m != _config.mode);
      return IconButton(
        tooltip: '切换到 ${_modeLabel(other)} 模式',
        icon: const Icon(Icons.swap_horiz, color: Colors.green),
        onPressed: () => _switchMode(other),
      );
    }
    return PopupMenuButton<String>(
      tooltip: '切换服务模式',
      initialValue: _config.mode,
      onSelected: _switchMode,
      icon: const Icon(Icons.swap_horiz, color: Colors.green),
      itemBuilder: (context) => [
        for (final m in modes)
          PopupMenuItem<String>(
            value: m,
            child: Row(
              children: [
                Icon(
                  m == _config.mode ? Icons.check_circle : Icons.radio_button_unchecked,
                  size: 18,
                ),
                const SizedBox(width: 8),
                Text('${_modeLabel(m)} 模式'),
              ],
            ),
          ),
      ],
    );
  }

  /// 顶栏连接状态按钮：图标即状态，点击即"主动刷新"。
  Widget _buildConnectionButton(BuildContext context) {
    final (icon, color, tip) = switch (_tunnel) {
      TunnelState(
        status: TunnelStatus.connected,
        probeOk: true
      ) =>
        (Icons.cloud_done_outlined, Colors.green, '连接正常 · 点击刷新'),
      TunnelState(status: TunnelStatus.connected) =>
        (Icons.cloud_sync_outlined, Colors.orange, '${_tunnel.userMessage} · 点击立即检测'),
      TunnelState(status: TunnelStatus.connecting) =>
        (Icons.sync, Colors.orange, '${_tunnel.userMessage} · 点击立即重试'),
      TunnelState(status: TunnelStatus.failed) =>
        (Icons.cloud_off_outlined, Colors.red, '${_tunnel.userMessage} · 点击重试'),
      TunnelState(status: TunnelStatus.disconnected) =>
        (Icons.cloud_off_outlined, Colors.grey, '${_tunnel.userMessage} · 点击立即重试'),
      _ => (Icons.cloud_outlined, Colors.grey, '未连接 · 点击连接'),
    };
    return IconButton(
      tooltip: '$tip\n${_tunnelSubText()}',
      icon: Icon(icon, color: color),
      onPressed: () => unawaited(_refreshConnection()),
    );
  }

  /// 顶部实例切换器：当前实例标签 + 状态点，点击弹出菜单切换。
  Widget _buildInstanceSwitcher(BuildContext context) {
    return PopupMenuButton<int>(
      tooltip: '切换连接实例',
      onSelected: _switchInstance,
      child: _InstanceChip(
        label: _config.label,
        status: _tunnelStatus,
        healthy: _tunnel.healthy,
      ),
      itemBuilder: (context) => [
        for (var i = 0; i < SSHConfig.maxProfiles; i++)
          PopupMenuItem<int>(
            value: i,
            child: Row(
              children: [
                Icon(
                  i == _activeIndex
                      ? Icons.check_circle
                      : Icons.radio_button_unchecked,
                  size: 18,
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(_profiles[i].label),
                ),
              ],
            ),
          ),
      ],
    );
  }

  /// 主体：WebView **常驻**，链路状态用非阻塞横幅叠加在页面之上。
  ///
  /// 旧结构按 `_tunnelStatus` 切分支、`InAppWebView` 只存在于 connected 分支，
  /// 于是每次闪断（以及每次连接过程中 idle→connecting→connected 的连续广播）
  /// 都会 dispose 整棵 WebView：SPA 状态全丢、重连后整站重载——移动网络与
  /// Tailscale 的瞬时抖动被放大成"页面老是重新加载 / 老是连不上"。
  Widget _buildBody() {
    // 从未成功连上过：没有页面可保留，整屏显示连接进度或硬错误指引。
    if (!_webViewAlive) return _buildInitialScreen();

    // 用 LayoutBuilder 拿到对话区 Stack 的实际高度（顶栏之下），用于
    // 浮动控件的定位与拖拽 clamp；并在此首次布局时设定控件默认位置。
    return LayoutBuilder(
      builder: (context, constraints) {
        final stackHeight = constraints.maxHeight;
        final stackWidth = constraints.maxWidth;
        if (_bodyHeight == 0) {
          _bodyHeight = stackHeight;
          _zoomControlsTop = stackHeight * 0.5; // 默认屏幕中央
          // 相机默认：底部往上约六分之一、再整体上移约 1 厘米；
          // 用户拖动过则按上次保存的比例位置恢复（含吸附侧）。
          _photoControlsTop = _savedPhotoTopRatio != null
              ? (_savedPhotoTopRatio! * stackHeight)
                  .clamp(0.0, stackHeight - _photoControlHeight)
              : stackHeight * (1 - 1 / 6) - _photoDefaultRaise;
          _photoControlsOnLeft = _savedPhotoOnLeft ?? true;
          // 语音按钮默认吸附右侧、比相机入口略高一点（视觉上不对齐成一
          // 条线，也避免与月相/天气动效拥挤）；可拖到左/右边缘吸附。
          _voiceControlsTop =
              (_photoControlsTop - 16).clamp(0.0, stackHeight);
        } else if ((stackHeight - _bodyHeight).abs() > 1) {
          // 容器高度变化（键盘弹出/收起、旋转等）：按高度比例上推/下拉
          // 浮动控件，让相机/语音/缩放按钮跟随页面内容一起移动——键盘
          // 上推页面时相机不会留在原地被键盘遮挡，天气动效锚定相机故
          // 一并移动。
          final ratio = stackHeight / _bodyHeight;
          _zoomControlsTop = _zoomControlsTop * ratio;
          _photoControlsTop = _photoControlsTop * ratio;
          _voiceControlsTop = _voiceControlsTop * ratio;
          _bodyHeight = stackHeight;
        }
        return Stack(
          fit: StackFit.expand,
          children: [
            InAppWebView(
              // 首帧就要带 `Cache-Control: no-cache`：主文档命中旧缓存会整段跳过
              // 「token → 303 → Set-Cookie」鉴权链（_loadTargetUrl 早就带了这个头，
              // 只有冷启动这条路漏了——"杀进程重启就好了"里，重启走的正是这条路）。
              initialUrlRequest: URLRequest(
                url: WebUri(_targetUrl),
                headers: const {'Cache-Control': 'no-cache'},
              ),
              initialSettings: InAppWebViewSettings(
                // 缓存策略：LOAD_DEFAULT 尊重 HTTP 缓存头——zcode-phone-server
                // 对 HTML 发 no-store，保证页面代码始终最新。曾因
                // LOAD_CACHE_ELSE_NETWORK（哪怕过期也吃缓存）长期加载旧页面，
                // 服务端修复全部无法到达手机；DSH 静态资源仍按其缓存头命中
                cacheMode: CacheMode.LOAD_DEFAULT,
                // DSH 是含 WebSocket 的 SPA
                javaScriptEnabled: true,
                transparentBackground: false,
                // 原生双指缩放（保留手势），但禁用原生右下角缩放控件
                // （原生控件位置固定、常覆盖发送按钮），改用自定义
                // 左侧中央竖排浮动控件（_buildZoomControls）。
                supportZoom: true,
                displayZoomControls: false,
                // 页面内语音输入（dsh 自带 mic 按钮，getUserMedia 采集
                // 音频 → host 端 SenseVoice 转写）：自动播放策略放宽，
                // 权限授予见 onPermissionRequest。
                mediaPlaybackRequiresUserGesture: false,
              ),
              // 页面申请麦克风/摄像头（getUserMedia）时授予——但**只给隧道页**：
              // 应用层的 RECORD_AUDIO 运行时权限在语音入口先申请，那是用户
              // 主动动作；这里若对外部 origin 也 GRANT，任意被外链/重定向带进
              // WebView 的第三方页面都能静默拿到麦克风/摄像头。
              onPermissionRequest: (controller, request) async {
                debugPrint('[DSH] webview permission: '
                    '${request.resources} from ${request.origin}');
                if (!_isTunnelOrigin(request.origin.toString())) {
                  debugPrint('[DSH] webview permission DENIED（非隧道 origin）');
                  return PermissionResponse(
                    resources: request.resources,
                    action: PermissionResponseAction.DENY,
                  );
                }
                return PermissionResponse(
                  resources: request.resources,
                  action: PermissionResponseAction.GRANT,
                );
              },
              onWebViewCreated: (controller) {
                _controller = controller;
                _setupArtifactBridge(controller);
                _setupPhotoBridge(controller);
                _setupMediaPickBridge(controller);
                _setupComposerBridge(controller);
                _setupTaskBridge(controller);
                _setupTerminalBridge(controller);
              },
              onLoadStart: (controller, url) => _onWebViewLoadStart(),
              onProgressChanged: (controller, progress) =>
                  _onPageProgress(progress),
              onLoadStop: (controller, url) async {
                // Android 上回调自带的 url 常为 null：回退查 controller，否则
                // _lastAuthorizedPort 记不上，端口漂移时就没人知道该搬回哪里。
                var loaded = url?.toString();
                if (loaded == null || loaded.isEmpty) {
                  try {
                    loaded = (await controller.getUrl())?.toString();
                  } catch (_) {
                    loaded = null;
                  }
                }
                // **必须 await**：这条 await 是刻意的——它把"这次落地是不是 401 鉴权页"
                // 的结论钉在鉴权记账之前。旧实现这里是"先同步记账、再 unawaited 地异步
                // 嗅一次正文"，等于让失败页按"加载成功"给自己发重试券 → ≈20 次/秒无限刷页
                // （见 [_onPageLoadStop] 与 test/auth_retry_guard_test.dart）。
                await _onPageLoadStop(controller: controller, url: loaded);
                // 页面就绪后应用持久化的缩放比例
                _applyZoom();
                // 桥只服务隧道 loopback origin：被外链/重定向带去的第三方页
                // 不注入监听脚本、不消费分享内容——桥注入本身就是攻击面
                // （见 _isTunnelOrigin）。回到隧道页的 onLoadStop 会照常注入。
                if (!await _bridgeOriginOk(controller,
                    url: url?.toString())) {
                  debugPrint('[DSH] onLoadStop：非隧道 origin（${url ?? 'null'}'
                      '），跳过桥注入与分享消费');
                  return;
                }
                // 每次页面导航后重新注入成果监听脚本
                _injectArtifactBridge();
                // 每次页面导航后重新注入图片直传桥
                _injectPhotoBridge();
                // 每次页面导航后重新注入文本注入桥
                _injectComposerBridge();
                // 每次页面导航后重新注入任务状态桥，并复位可能残留的
                // 「任务进行中」通知（桥会对齐当前状态，运行中会重新上报）。
                _injectTaskBridge();
                TaskNotifier.instance.reset();
                // 每次页面导航后重新注入终端按键桥
                _injectTerminalBridge();
                // 页面就绪：消费冷启动/排队中的分享内容
                _processPendingShares();
              },
              onReceivedError: (controller, request, error) {
                // 只有主框架加载失败才升级为整页错误。子资源/XHR/SSE 的
                // 瞬时失败（EventSource 断开重连、切会话关闭旧流、轮询
                // 抖动等）在长连接页面里是常态，整页报错会反复打断使用
                // （表现为一点会话切换就「无法加载远程界面 net::ERR_FAILED」）。
                if (request.isForMainFrame != true) return;
                _mainFrameHttpError = true;
                _onPageError(
                  '加载失败：${error.description}\n'
                  '（${error.type}）',
                );
              },
              onReceivedHttpError: (controller, request, errorResponse) {
                // 只处理主文档响应；子资源（图标等）的 401/404 不打扰页面
                if (request.isForMainFrame != true) return;
                final code = errorResponse.statusCode ?? 0;
                // 主文档吃到了 HTTP 错误响应：这次的 onLoadStop 不能算"鉴权成功"
                _mainFrameHttpError = true;
                if (code == 401 || code == 403) {
                  // Token 鉴权未通过：停掉自动重试，错误页内嵌 Token 输入
                  _onAuthError(code);
                } else if (code >= 400) {
                  _onPageError('服务器返回错误（HTTP $code），'
                      '请确认远程服务正常运行后重试。');
                }
              },
            ),
            // 页面加载中：进度遮罩（不透明白底，避免黑屏观感）。
            // 链路不健康时不显示——那时该看的是横幅上的"正在自动重连"，
            // 而不是一圈和链路状态无关的进度条。
            if (_pageLoading && _pageError == null && _tunnel.healthy)
              _buildPageLoading(context),
            // 页面加载失败/超时：错误界面。链路不健康时**不弹**——隧道没在
            // 位时页面必然失败，弹出来的只是误导性的红色死错误页（历史 bug），
            // 恢复后 _onTunnelState 会自动补载。
            if (_pageError != null && _tunnel.healthy)
              _buildPageError(context),
            // 自定义缩放控件：左侧、竖排，可拖拽上下移动，避开右下角发送按钮。
            // 默认关闭，仅在设置页开启后显示。
            if (_zoomControlsEnabled && !_pageLoading && _pageError == null)
              _buildZoomControls(context, stackHeight),
            // 相机入口浮动按钮：默认对话区左侧靠屏幕边，可拖拽上下/左右
            // 移动并吸附到最近边缘（方便左右手操作），默认开启。
            if (_photoControlsEnabled &&
                !_pageLoading &&
                _pageError == null)
              _buildPhotoControls(context, stackHeight, stackWidth),
            // 语音输入浮动按钮：对话区右侧靠屏幕边（与相机入口对称），
            // 可拖拽上下移动，长按按住说话，默认开启。
            // 语音并入相机开启时隐藏右侧麦克风按钮（相机按钮承担语音）。
            if (_voiceControlsEnabled &&
                !_voiceMergeToCamera &&
                !_pageLoading &&
                _pageError == null)
              _buildVoiceControls(context, stackHeight, stackWidth),
            // 天气动效：云/雨/雪/雾/雷锚定相机按钮当前位置（拖拽上下/左右
            // 均跟随），绘制在按钮上层、低不透明度且不拦截触摸；相机入口
            // 隐藏时一并隐藏。
            if (_photoControlsEnabled &&
                _weatherEffectsEnabled &&
                !_pageLoading &&
                _pageError == null)
              _buildWeatherOverlay(context, stackWidth),
            // 侧边栏终端按键条：xterm 面板可见时显示在底部中央
            //（手机软键盘没有 Esc/Ctrl/方向键，这些是终端刚需）
            if (_terminalVisible && !_pageLoading && _pageError == null)
              _buildTerminalKeyBar(context),
            // 链路状态横幅：非阻塞、不弹全屏、不出现异常原文（降噪核心）。
            if (!_tunnel.healthy) _buildTunnelBanner(context),
          ],
        );
      },
    );
  }

  // ==================== 链路状态呈现（降噪后的唯一出口）====================
  //
  // 设计约束（本次专项整改的落点）：
  //  1. 链路类问题**永远不出现红色全屏**，也绝不把异常原文糊上主界面；
  //  2. 必须始终告诉用户"系统正在自己恢复"（第几次、大约多久），
  //     否则用户只能靠重启 App 来表达不耐烦——这正是"重试也不成功"的体验来源；
  //  3. 必须提供一个**真的能刷新**的入口（横幅按钮 / 顶栏按钮）；
  //  4. 技术细节收进「连接诊断」页，不进主界面。

  /// 「重启应用」：端口被本进程**上一世代 isolate 的僵尸监听**占死时，这是唯一
  /// 能收回文件描述符的动作——那些 `ServerSocket` 已不属于当前 isolate，Dart 侧
  /// 任何回收都碰不到，只有进程退出才会被内核收走。用户今天本来就在手动做这件事
  /// （杀进程再拉起），这里只是把它变成一键。
  void _restartAppForPorts() {
    unawaited(TunnelService.instance.restartProcessToReleasePorts());
  }

  /// 首次连接（从未成功连上）时的整屏引导。
  Widget _buildInitialScreen() {
    final hard = _tunnel.alertLevel == TunnelAlertLevel.hard;
    final portStuck = _tunnel.kind == TunnelFailureKind.localPort;
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(hard ? Icons.error_outline : Icons.dns_outlined,
                size: 48, color: hard ? Colors.red : Colors.indigo),
            const SizedBox(height: 16),
            if (!hard) const CircularProgressIndicator(),
            if (!hard) const SizedBox(height: 16),
            Text(_tunnel.userMessage, textAlign: TextAlign.center),
            const SizedBox(height: 8),
            Text(_tunnelSubText(),
                textAlign: TextAlign.center,
                style: const TextStyle(color: Colors.grey, fontSize: 12)),
            const SizedBox(height: 16),
            FilledButton.icon(
              onPressed: _manualConnect,
              icon: const Icon(Icons.refresh),
              label: const Text('立即重试'),
            ),
            // 端口彻底起不来：给它一个真正能解的动作。「重启应用」在怀疑是自家
            // 僵尸监听时提为主按钮——那种占用用户既看不见也关不掉，让他去找
            // "其它占用该端口的程序"纯属误导。
            if (portStuck) ...[
              const SizedBox(height: 8),
              FilledButton.tonalIcon(
                onPressed: _restartAppForPorts,
                icon: const Icon(Icons.power_settings_new),
                label: Text(TunnelService.instance.localPortSelfZombieSuspected
                    ? '重启应用（清掉残留端口，推荐）'
                    : '重启应用'),
              ),
            ],
            const SizedBox(height: 8),
            Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                TextButton(
                  onPressed: _openSettings,
                  child: const Text('修改设置'),
                ),
                TextButton(
                  onPressed: _openTunnelDiagnostics,
                  child: const Text('连接诊断'),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }

  /// 非阻塞状态横幅：贴在对话区顶部，**不遮挡内容、不弹全屏、无异常原文**。
  ///
  /// 这是"不要频繁弹没用的报错"的落点：链路抖动期间用户看到的是一行可解释、
  /// 可操作的状态 + 一个能按的按钮，而不是反复弹出的红色"连接失败"整屏。
  Widget _buildTunnelBanner(BuildContext context) {
    final level = _tunnel.alertLevel;
    final scheme = Theme.of(context).colorScheme;
    final hard = level == TunnelAlertLevel.hard;
    final bg = hard ? scheme.errorContainer : scheme.tertiaryContainer;
    final fg = hard ? scheme.onErrorContainer : scheme.onTertiaryContainer;
    return Positioned(
      left: 0,
      right: 0,
      top: 0,
      child: Material(
        color: bg,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(12, 8, 4, 8),
          child: Row(
            children: [
              Icon(hard ? Icons.error_outline : Icons.sync,
                  size: 18, color: fg),
              const SizedBox(width: 8),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(_tunnel.userMessage,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(color: fg, fontSize: 13)),
                    Text(_tunnelSubText(),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                            color: fg.withValues(alpha: 0.75), fontSize: 11)),
                  ],
                ),
              ),
              TextButton(
                onPressed: () => unawaited(_refreshConnection()),
                child: Text(hard ? '重试' : '立即重试',
                    style: TextStyle(color: fg)),
              ),
              // 配置类错误（认证/主机密钥/私钥/本地端口）：重试不会让它变好，
              // 直接把"改设置"摆出来，别让用户在死路上反复按同一个按钮。
              if (hard)
                TextButton(
                  onPressed: _openSettings,
                  child: Text('改设置', style: TextStyle(color: fg)),
                ),
              // 端口占用还有一条改设置解决不了的路：占着端口的是本进程上一世代
              // isolate 的僵尸监听（用户既看不见也关不掉）。把「重启应用」直接摆
              // 在横幅上，别逼用户去诊断页里找线索、再手动杀进程。
              if (hard && _tunnel.kind == TunnelFailureKind.localPort)
                TextButton(
                  style: TextButton.styleFrom(
                    padding: const EdgeInsets.symmetric(horizontal: 8),
                    minimumSize: const Size(0, 36),
                    tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                  ),
                  onPressed: _restartAppForPorts,
                  child: Text('重启应用', style: TextStyle(color: fg)),
                ),
              IconButton(
                tooltip: '连接诊断',
                iconSize: 18,
                visualDensity: VisualDensity.compact,
                icon: Icon(Icons.info_outline, color: fg),
                onPressed: _openTunnelDiagnostics,
              ),
            ],
          ),
        ),
      ),
    );
  }

  /// 横幅/整屏共用的第二行小字：让"自动恢复"这件事变得可见。
  ///
  /// 例：`第 4 次尝试 · 约 12 秒后自动重试 · 127.0.0.1:3081`。用户知道系统在
  /// 自己试、且知道大概多久，就不会反复手点，也不会以为 App 卡死了。
  String _tunnelSubText() {
    final parts = <String>[];
    if (_tunnel.attempt > 0) {
      parts.add('第 ${_tunnel.attempt} 次尝试');
    }
    final next = _tunnel.nextRetryAt;
    if (next != null) {
      final secs = next.difference(DateTime.now()).inSeconds;
      parts.add(secs > 0 ? '约 $secs 秒后自动重试' : '正在重试…');
    }
    final port = TunnelService.instance.activeLocalPort ?? _config.localPort;
    if (port > 0) {
      // 临时端口要如实说出来：用户以为自己在用 3081、实际是 4xxxx，
      // 不说清下次他对着 3081 抓包会一头雾水。
      parts.add(TunnelService.instance.usingFallbackLocalPort
          ? '127.0.0.1:$port（配置端口被占，临时借用保留池）'
          : '127.0.0.1:$port');
    }
    final since = _tunnel.connectedSince;
    if (_tunnel.healthy && since != null) {
      parts.add('已连接 ${_humanDuration(DateTime.now().difference(since))}');
    }
    return parts.join(' · ');
  }

  static String _humanDuration(Duration d) {
    if (d.inMinutes < 1) return '${d.inSeconds} 秒';
    if (d.inHours < 1) return '${d.inMinutes} 分钟';
    return '${d.inHours} 小时 ${d.inMinutes % 60} 分';
  }

  /// WebView 加载中的进度遮罩。
  Widget _buildPageLoading(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return ColoredBox(
      color: scheme.surface,
      child: Padding(
        padding: const EdgeInsets.all(32),
        child: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            const Icon(Icons.dns_outlined, size: 56, color: Colors.indigo),
            const SizedBox(height: 24),
            Text('隧道已连接，正在加载远程界面…',
                style: Theme.of(context).textTheme.titleMedium),
            const SizedBox(height: 12),
            Text(
              _loadingHint,
              textAlign: TextAlign.center,
              style: const TextStyle(color: Colors.grey),
            ),
            const SizedBox(height: 24),
            LinearProgressIndicator(value: _loadProgress / 100),
            const SizedBox(height: 12),
            Text('$_loadProgress%',
                style: const TextStyle(fontSize: 13, color: Colors.grey)),
          ],
        ),
      ),
    );
  }

  /// WebView 加载失败/超时界面。鉴权失败（401/403）时额外内嵌 Token 输入框，
  /// 保存后立即重载，免去跳转设置页再返回的流程。
  Widget _buildPageError(BuildContext context) {
    final theme = Theme.of(context);
    return ColoredBox(
      color: theme.colorScheme.surface,
      child: Center(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(_authError ? Icons.lock_outline : Icons.cloud_off,
                  size: 56, color: _authError ? Colors.orange : Colors.red),
              const SizedBox(height: 16),
              Text(
                  _authError
                      ? (_authPortDrift
                          ? '本地端口漂移，登录 Cookie 失效'
                          : '需要更新访问 Token')
                      : '无法加载远程界面',
                  style: theme.textTheme.titleMedium),
              const SizedBox(height: 12),
              ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 320),
                child: Column(
                  children: [
                    Text(
                      '$_pageError',
                      textAlign: TextAlign.center,
                      // 鉴权卡的正文就是"该干什么"（去哪拿 Token / 为什么端口漂了），
                      // 折叠成 3 行等于把解法藏起来；只有链路类长排查文才默认折叠。
                      maxLines: _pageErrorExpanded || _authError
                          ? null
                          : 3,
                      overflow: _pageErrorExpanded || _authError
                          ? TextOverflow.visible
                          : TextOverflow.ellipsis,
                      style:
                          const TextStyle(color: Colors.grey, fontSize: 13),
                    ),
                    // 长文（VPN/QoS 排查提示）默认折叠：主界面只给结论，
                    // 技术细节想看再展开，别一上来糊一屏。
                    if ('$_pageError'.length > 60 && !_authError)
                      TextButton(
                        onPressed: () => setState(
                            () => _pageErrorExpanded = !_pageErrorExpanded),
                        child: Text(_pageErrorExpanded
                            ? '收起详情'
                            : '展开详情（含网络排查提示）'),
                      ),
                    TextButton(
                      onPressed: _openTunnelDiagnostics,
                      child: const Text('连接诊断'),
                    ),
                  ],
                ),
              ),
              if (_authError) ...[
                const SizedBox(height: 16),
                ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 320),
                  child: TextField(
                    controller: _tokenCtrl,
                    obscureText: true,
                    autofillHints: null,
                    decoration: const InputDecoration(
                      labelText: '服务访问 Token',
                      border: OutlineInputBorder(),
                      isDense: true,
                    ),
                    onSubmitted: (_) => _saveTokenAndReload(),
                  ),
                ),
                const SizedBox(height: 12),
                FilledButton.icon(
                  onPressed: _saveTokenAndReload,
                  icon: const Icon(Icons.key),
                  label: const Text('保存 Token 并重连'),
                ),
                // 端口漂移把登录 cookie 一起作废时，真正能解决的是**找回原端口**：
                // 进程重开会释放上一世代 isolate 的僵尸监听，配置端口腾回来，那颗
                // 30 天 cookie 立刻重新管用——不用重填 Token。用户今天本来就在手动
                // 杀进程，这里把它变成一键。
                const SizedBox(height: 4),
                TextButton.icon(
                  onPressed: _restartAppForPorts,
                  icon: const Icon(Icons.power_settings_new),
                  label: Text(_authPortDrift
                      ? '重启应用（找回原端口，推荐）'
                      : '重启应用（找回原端口）'),
                ),
              ],
              const SizedBox(height: 20),
              FilledButton.icon(
                onPressed: _retryLoad,
                icon: const Icon(Icons.refresh),
                label: const Text('重试加载'),
              ),
              const SizedBox(height: 8),
              TextButton(
                onPressed: _openSettings,
                child: const Text('修改设置'),
              ),
            ],
          ),
        ),
      ),
    );
  }

  /// 自定义浮动缩放控件：定位在**左侧**、竖排，替代原生右下角
  /// 缩放控件（后者固定右下、常覆盖发送按钮）。
  ///
  /// 位置可拖拽自由上下移动（顶边像素坐标，默认屏幕中央）；按钮背景透明，
  /// 尽量少遮挡页面内容。stackHeight 为对话区 Stack 实际高度。
  Widget _buildZoomControls(BuildContext context, double stackHeight) {
    return Positioned(
      left: 6,
      top: _zoomControlsTop,
      child: GestureDetector(
        // opaque：占满命中区域以便捕获拖拽；纯点击仍透传给内部按钮
        behavior: HitTestBehavior.opaque,
        onPanStart: (details) => _onZoomControlsPanStart(details, stackHeight),
        onPanUpdate: (details) =>
            _onZoomControlsPanUpdate(details, stackHeight),
        child: Material(
          color: Colors.transparent,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              IconButton(
                tooltip: '放大',
                icon: const Icon(Icons.add),
                iconSize: 20,
                visualDensity: VisualDensity.compact,
                onPressed: () => _adjustZoom(_zoomStep),
              ),
              const Divider(height: 1, thickness: 1),
              IconButton(
                tooltip: '缩小',
                icon: const Icon(Icons.remove),
                iconSize: 20,
                visualDensity: VisualDensity.compact,
                onPressed: () => _adjustZoom(-_zoomStep),
              ),
              const Divider(height: 1, thickness: 1),
              IconButton(
                tooltip: '重置缩放',
                icon: const Icon(Icons.refresh),
                iconSize: 18,
                visualDensity: VisualDensity.compact,
                onPressed: _resetZoom,
              ),
            ],
          ),
        ),
      ),
    );
  }

  /// 相机入口浮动按钮：对话区左侧、屏幕底部往上约六分之一处（避开底部安全区与
  /// 键盘、缩放控件）。按钮呈现为**真实观测的月相**（夜间）或**全亮日光模式**
  /// （白天，日出日落联动开启时）——细节见 [_MoonCameraButton]。
  Widget _buildPhotoControls(BuildContext context, double stackHeight,
      double stackWidth) {
    final mergeVoice = _voiceMergeToCamera;
    final dragLeft = _photoControlsDragLeft;
    return Positioned(
      top: _photoControlsTop,
      // 可拖拽左右移动并吸附到左/右边缘（方便左右手操作）：
      // 拖拽中用临时左侧 X，非拖拽时按吸附侧用 left/right 固定边距。
      left: dragLeft ?? (_photoControlsOnLeft ? _edgeGap : null),
      right: (dragLeft == null && !_photoControlsOnLeft) ? _edgeGap : null,
      // 占满命中区域捕获拖拽，点击透传给内部相机按钮。
      // 语音并入相机开启时：长按 = 按住说话（端侧识别，同右侧麦克风按钮），
      // 短按仍为相机（拍照/传图）；关闭时相机按钮不承担长按说话。
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onPanStart: (details) =>
            _onPhotoControlsPanStart(details, stackHeight, stackWidth),
        onPanUpdate: (details) =>
            _onPhotoControlsPanUpdate(details, stackHeight, stackWidth),
        onPanEnd: (_) => _onPhotoControlsPanEnd(stackWidth),
        onLongPressStart:
            mergeVoice ? (_) => _onVoiceLongPressStart() : null,
        onLongPressMoveUpdate: mergeVoice ? _onVoiceLongPressMoveUpdate : null,
        onLongPressEnd: mergeVoice ? (_) => _onVoiceLongPressEnd() : null,
        onLongPressCancel:
            mergeVoice ? () => _onVoiceLongPressEnd(cancelled: true) : null,
        child: _MoonCameraButton(
          sunSwitchEnabled: _sunSwitchEnabled,
          showMicBadge: mergeVoice,
          onPressed: _pickAndSendImage,
        ),
      ),
    );
  }

  /// 语音输入浮动按钮：默认吸附**右侧**（比相机入口略高一点），可拖拽到
  /// 左/右屏幕边缘吸附（松手按水平位置吸附最近边缘，方便左右手操作），
  /// 也可上下移动。长按按住说话（端侧流式识别，微信式交互）：上滑取消、
  /// 松手把转写文本注入消息输入框并自动发送；点击无动作（拖拽/长按两个
  /// 手势，避免与注入动作误触）。
  ///
  /// 视觉上**只画麦克风图标本身**（无圆圈底/边框，用户要求：小一点也知道是
  /// 干什么）；命中区域仍占满 48×48，保证拖拽与长按好按。按住说话期间图标
  /// 播放声纹扩散动效（[_VoiceMicButton]），上滑取消时变红——让用户一眼
  /// 知道正在监听。
  Widget _buildVoiceControls(BuildContext context, double stackHeight,
      double stackWidth) {
    // 拖拽中用临时左侧 X；非拖拽时按吸附侧用 left/right 固定边距。
    final dragLeft = _voiceControlsDragLeft;
    return Positioned(
      top: _voiceControlsTop,
      left: dragLeft ?? (_voiceControlsOnLeft ? _edgeGap : null),
      right: (dragLeft == null && !_voiceControlsOnLeft) ? _edgeGap : null,
      // 占满命中区域捕获拖拽与长按；无内部按钮，点击不产生动作
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onPanStart: (details) =>
            _onVoiceControlsPanStart(details, stackHeight, stackWidth),
        onPanUpdate: (details) =>
            _onVoiceControlsPanUpdate(details, stackHeight, stackWidth),
        onPanEnd: (_) => _onVoiceControlsPanEnd(stackWidth),
        onLongPressStart: (_) => _onVoiceLongPressStart(),
        onLongPressMoveUpdate: _onVoiceLongPressMoveUpdate,
        onLongPressEnd: (_) => _onVoiceLongPressEnd(),
        onLongPressCancel: () => _onVoiceLongPressEnd(cancelled: true),
        child: _VoiceMicButton(session: _holdSession),
      ),
    );
  }

  /// 天气动效层：锚定相机按钮当前位置（拖拽跟随移动），宽度约 120dp 的
  /// 左侧窄条——不大面积遮挡对话区；整层 IgnorePointer 不拦截触摸。
  /// 天气未知（未查到/已关闭）或晴朗时不绘制任何内容。
  Widget _buildWeatherOverlay(BuildContext context, double stackWidth) {
    return ValueListenableBuilder<WeatherInfo?>(
      valueListenable: WeatherService.current,
      builder: (context, weather, _) {
        if (weather == null || weather.kind == WeatherKind.clear) {
          return const SizedBox.shrink();
        }
        const width = 120.0;
        const height = 200.0;
        // 垂直锚定：按钮中心对齐动效区约 45% 高度处（云在上、雨落到底部），
        // 并 clamp 在对话区内，按钮拖到顶部/底部时动效区不滑出屏幕。
        final maxTop =
            (_bodyHeight - height).clamp(0.0, double.infinity);
        final top = (_photoControlsTop + _photoControlHeight / 2 - height * 0.45)
            .clamp(0.0, maxTop);
        // 水平锚定：天气正对相机正上方——动效区中心对齐相机按钮中心，跟随按钮
        // 左右拖拽/边缘吸附。相机吸附到左/右边缘时动效区宽度收窄（最多收窄到
        // 约按钮宽度），使动效区保持居中且不越出屏幕，避免旧代码把动效区推向
        // 屏幕中心导致天气偏左/偏右偏离相机。
        final photoLeft = _currentPhotoLeft(stackWidth);
        final centerX = photoLeft + _photoControlWidth / 2;
        final effectiveWidth = math.min(
            width, math.min(2 * centerX, 2 * (stackWidth - centerX)));
        final left = centerX - effectiveWidth / 2;
        return Positioned(
          left: left,
          top: top,
          width: effectiveWidth,
          height: height,
          child: IgnorePointer(
            child: WeatherOverlay(kind: weather.kind),
          ),
        );
      },
    );
  }
}

/// 顶部实例切换器的展示 Chip：实例标签 + 连接状态点。
class _InstanceChip extends StatelessWidget {
  const _InstanceChip({
    required this.label,
    required this.status,
    this.healthy = true,
  });

  final String label;
  final TunnelStatus status;

  /// 端到端探活是否通过。自称 connected 但探活失败时显示橙色而不是绿色——
  /// "顶栏一片绿、页面却打不开"是最消耗信任的误导（用户会以为是自己网差）。
  final bool healthy;

  @override
  Widget build(BuildContext context) {
    final (color) = switch ((status, healthy)) {
      (TunnelStatus.connected, false) => Colors.orange,
      (TunnelStatus.idle, _) => Colors.grey,
      (TunnelStatus.connecting, _) => Colors.orange,
      (TunnelStatus.connected, _) => Colors.green,
      // 红色只留给真正的配置类错误：链路抖动是 disconnected（灰），不是失败。
      (TunnelStatus.failed, _) => Colors.red,
      (TunnelStatus.disconnected, _) => Colors.grey,
    };
    return Padding(
      padding: const EdgeInsets.only(right: 4),
      // 别名是用户自填的，长度不设上限就会把右边图标整排挤下屏幕；
      // 封顶 120dp，超出走省略号（完整名在弹出菜单里看）。
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 120),
        child: Chip(
          // 服务器图标标识"实例/主机"，避免与顶栏绿色模式切换图标撞脸
          avatar: Icon(Icons.dns_outlined, size: 16, color: color),
          label: Text(
            label,
            style: const TextStyle(fontSize: 12),
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
          ),
          backgroundColor: color.withValues(alpha: 0.15),
          visualDensity: VisualDensity.compact,
        ),
      ),
    );
  }
}

/// 月相相机按钮（48×48 圆形）：相机入口的视觉本体。
///
/// - **夜间**（默认）：呈现真实观测的月相——太阳/月球实际位置计算照明度
///   （小时级连续的朔望周期 29.53 天）与盘面朝向（亮缘位置角 + 观测者
///   纬度/经度/时角决定的旋转），满月最亮、新月留微光。
/// - **白天**（日出日落联动开启时）：显示**全亮**月亮（日光模式，月相
///   特效暂停），日出后全亮、日落后恢复真实月相；开关关闭则始终真实月相。
///
/// 独立 State 持有 30 秒时钟分粒度刷新（照明度/昼转夜切换），避免整屏
/// setState 重建 WebView 子树。
class _MoonCameraButton extends StatefulWidget {
  const _MoonCameraButton({
    required this.sunSwitchEnabled,
    required this.onPressed,
    this.showMicBadge = false,
  });

  /// 日出日落联动开关（设置页可关；关闭 = 始终真实月相）。
  final bool sunSwitchEnabled;

  final VoidCallback onPressed;

  /// 是否显示麦克风图标（语音并入相机开启时显示，放在相机图标正下方，
  /// 提示该按钮支持长按说话）。
  final bool showMicBadge;

  @override
  State<_MoonCameraButton> createState() => _MoonCameraButtonState();
}

class _MoonCameraButtonState extends State<_MoonCameraButton> {
  Timer? _tick;

  @override
  void initState() {
    super.initState();
    _tick = Timer.periodic(const Duration(seconds: 30), (_) {
      if (mounted) setState(() {});
    });
  }

  @override
  void dispose() {
    _tick?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final now = DateTime.now();
    final nowUtc = now.toUtc();
    // 真实月球观测：绝对时间（UTC）+ 当前生效的观测位置（默认北京/手动/GPS，
    // 设置页可改；observer 变化会触发重建）。
    final obs = MoonAstronomy.compute(nowUtc, MoonLocation.observer.value);
    // 日出日落联动：白天（太阳高度 > −0.833°，即日出~日落）显示全亮月亮
    // （月相暂停），夜间恢复真实月相。
    final dayMode =
        widget.sunSwitchEnabled && SunTimes.isDaytimeAt(nowUtc, MoonLocation.observer.value);
    final lit = dayMode ? 1.0 : obs.illumination;
    final phase = dayMode ? 0.5 : obs.phase01;
    final tilt = dayMode ? 0.0 : obs.tiltDeg;
    final borderColor = const Color(0xFF64B5F6);
    // 有日出日落信息时在提示里展示今日时刻（极昼/极夜无事件则省略）。
    final sun = widget.sunSwitchEnabled
        ? SunTimes.compute(nowUtc, MoonLocation.observer.value)
        : null;
    // 月相/日照提示文案；语音并入相机开启时禁用 tooltip（长按=语音），
    // 避免长按弹出月相提示干扰按住说话。
    final tooltip = dayMode
        ? '添加图片/拍照（视觉工具）·白天·日光模式'
            '${_hm(sun?.sunriseUtc)}~${_hm(sun?.sunsetUtc)}'
            '·观测${MoonLocation.observerLabel}'
        : '添加图片/拍照（视觉工具）·${obs.name}'
            '·照明 ${(obs.illumination * 100).round()}%'
            '·农历${_lunarDayOf(now)}'
            '·观测${MoonLocation.observerLabel}';
    return SizedBox(
      width: 48,
      height: 48,
      child: DecoratedBox(
        decoration: BoxDecoration(
          shape: BoxShape.circle,
          border: Border.all(color: borderColor, width: 2), // 圆形边框
          boxShadow: [
            // 发光随月相变化：满月/白天最亮，新月留微光保持入口可见。
            BoxShadow(
              color: borderColor.withValues(alpha: 0.12 + 0.55 * lit),
              blurRadius: 6 + 12 * lit,
              spreadRadius: 1 + 2 * lit,
            ),
            BoxShadow(
              color: const Color(0xFF81D4FA)
                  .withValues(alpha: 0.08 + 0.35 * lit),
              blurRadius: 16 + 12 * lit,
              spreadRadius: 2 + 3 * lit,
            ),
          ],
        ),
        child: CustomPaint(
          painter: MoonPhasePainter(phase, tilt),
          // 相机图标居中；语音并入相机时麦克风放在相机图标正下方，
          // 不加彩色圆底、颜色与相机图标一致（随月相亮暗切换），合二为一。
          child: Center(
            child: SizedBox(
              width: 48,
              height: 48,
              child: Stack(
                clipBehavior: Clip.none,
                alignment: Alignment.center,
                children: [
                  IconButton(
                    // 语音并入相机时禁用 tooltip：长按留给语音，不弹月相提示。
                    tooltip: widget.showMicBadge ? null : tooltip,
                    icon: Icon(
                      Icons.camera_alt_outlined,
                      color: lit >= 0.5
                          ? const Color(0xFF1565C0) // 亮面：深蓝图标
                          : Colors.white, // 暗面：白色图标
                    ),
                    iconSize: 22,
                    visualDensity: VisualDensity.compact,
                    onPressed: widget.onPressed,
                  ),
                  // 麦克风直接放在相机图标正下方：只画图标本身（无彩色圆底），
                  // 颜色与相机图标一致、随月相亮暗切换，与相机合二为一。
                  if (widget.showMicBadge)
                    Positioned(
                      top: 35,
                      child: Icon(
                        Icons.mic,
                        size: 12,
                        color: lit >= 0.5
                            ? const Color(0xFF1565C0)
                            : Colors.white,
                      ),
                    ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  /// 本地时刻 HH:mm（日出日落提示用）；null（极昼/极夜）返回占位符。
  static String _hm(DateTime? utc) {
    if (utc == null) return '--:--';
    final local = utc.toLocal();
    final hh = local.hour.toString().padLeft(2, '0');
    final mm = local.minute.toString().padLeft(2, '0');
    return '$hh:$mm';
  }
}

/// 农历日（1~29/30）。统一按北京时间（UTC+8）推算农历，避免设备时区差异
/// 导致月相差一天；异常时退回 15（满月，最亮最显眼）。
int _lunarDayOf(DateTime date) {
  try {
    // 本地时间 → UTC → +8h 得到北京日历字段；lunar 只取年月日，忽略时分。
    final beijing = date.toUtc().add(const Duration(hours: 8));
    return Solar.fromDate(beijing).getLunar().getDay();
  } catch (_) {
    return 15;
  }
}

/// 麦克风语音按钮（右侧语音入口的视觉本体）：平时只是图标本身，按住说话
/// 期间播放**声纹扩散动效**——三层声波环从麦克风向外扩散、图标随呼吸微
/// 放大，上滑取消时整体变红——让用户一眼知道正在监听说话。
///
/// 无圆圈底/边框（用户要求）；48×48 命中区由外层 GestureDetector 提供。
class _VoiceMicButton extends StatefulWidget {
  const _VoiceMicButton({required this.session});

  /// 按住说话会话；null = 空闲（静态图标），非 null = 录音中（播放动效）。
  final HoldToTalkSession? session;

  @override
  State<_VoiceMicButton> createState() => _VoiceMicButtonState();
}

class _VoiceMicButtonState extends State<_VoiceMicButton>
    with SingleTickerProviderStateMixin {
  /// 声纹扩散周期：三层环相位各差 1/3，视觉上连续向外推出。
  late final AnimationController _ctrl = AnimationController(
      vsync: this, duration: const Duration(milliseconds: 1400));

  /// 空闲时 cancelMode 的占位监听对象（避免可空 listenable 分支）。
  static final ValueNotifier<bool> _notCancelling = ValueNotifier(false);

  @override
  void initState() {
    super.initState();
    _syncAnimation();
  }

  @override
  void didUpdateWidget(_VoiceMicButton oldWidget) {
    super.didUpdateWidget(oldWidget);
    _syncAnimation();
  }

  /// 会话开始 → 循环播放；结束 → 停止并复位。
  void _syncAnimation() {
    if (widget.session != null) {
      if (!_ctrl.isAnimating) _ctrl.repeat();
    } else {
      _ctrl.stop();
      _ctrl.value = 0;
    }
  }

  @override
  void dispose() {
    _ctrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final session = widget.session;
    final idleColor = Theme.of(context).colorScheme.onSurfaceVariant;
    return ValueListenableBuilder<bool>(
      valueListenable: session?.cancelMode ?? _notCancelling,
      builder: (context, cancelling, _) {
        final active = session != null;
        final color = active
            ? (cancelling
                ? Colors.redAccent
                : Theme.of(context).colorScheme.primary)
            : idleColor;
        return AnimatedBuilder(
          animation: _ctrl,
          builder: (context, _) {
            final t = active ? _ctrl.value : 0.0;
            // 图标呼吸：0.9→1.12 缓放，随取消态直接切色即可（动效短暂）。
            final scale = active ? 0.9 + 0.22 * (1 - (2 * t - 1).abs()) : 1.0;
            return CustomPaint(
              painter: _MicWavePainter(t: t, color: color),
              child: Center(
                child: Transform.scale(
                  scale: scale,
                  child: Icon(Icons.mic, size: 24, color: color),
                ),
              ),
            );
          },
        );
      },
    );
  }
}

/// 声纹扩散环画笔：三层圆环从麦克风（中心）向外扩散并渐隐。
class _MicWavePainter extends CustomPainter {
  const _MicWavePainter({required this.t, required this.color});

  /// 动画相位 0..1。
  final double t;

  /// 声波颜色（随取消态切换）。
  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    final center = size.center(Offset.zero);
    final paint = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 2;
    for (var i = 0; i < 3; i++) {
      final p = (t + i / 3) % 1.0;
      paint.color = color.withValues(alpha: (1 - p) * 0.45);
      canvas.drawCircle(center, 13 + 15 * p, paint);
    }
  }

  @override
  bool shouldRepaint(_MicWavePainter oldDelegate) =>
      oldDelegate.t != t || oldDelegate.color != color;
}
