/// 鉴权自愈环的止损预算——纯计算，零依赖，可单测。
///
/// **为什么需要这个文件**：主文档 401 时 App 有三条自愈路（按 cookie 把本地入口搬回原
/// 端口 / 带已保存的 Token 重试 / 落到鉴权卡让用户填），每条各自有个"只试一次"的闸门。
/// 历史上这些闸门是散在 State 里的裸字段（`_authRetryCount` / `_portRestoreTriedFor`），
/// 于是 2026-12-03 K90 真机炸出**约 20 次/秒**的无限刷页：
///
/// * 401 的鉴权失败页在 Chromium 眼里是**正常文档落地**——`onLoadStop` 照样触发，而这条
///   路径上 `onReceivedHttpError` 根本没为主文档回调（错误页复用）；
/// * `onLoadStop` 里"记账"排在"认正文"之前，于是这页被当成"鉴权链走通"，
///   `_authRetryCount` 被清零 → **带 Token 重试的预算每轮重新发放**；
/// * 闸门恒为 0 → `loadUrl` → Chromium 秒回缓存错误页 → `onLoadStop` → 认正文 → 再重试，
///   一圈 50ms，且 `_retryLoad()` 在同一帧里把刚要显示的鉴权卡 `_authError/_pageError`
///   清空——**用户永远看不到"Token 已失效，请重填"那张卡**，只看到进度条疯狂闪。
///
/// 单格记忆也拦不住端口来回搬：A→B 失败后 B→A，两次的 `from` 不同，`_portRestoreTriedFor`
/// 每轮被覆写，永远放行。
///
/// 这里把三条路的预算收进一个对象，钉死两条纪律：
/// **① 预算只有"正文验证过不是鉴权失败页"才重新发放**（[verifiedCleanLoad]）；
/// **② 连续失败有总量上限**（[exhausted]），任何一条路单独失效都不会退化成无退避的自旋。
library;

class AuthRetryGuard {
  AuthRetryGuard({
    this.maxTokenRetries = 1,
    this.maxPortRestores = 2,
    this.maxConsecutiveFailures = 3,
  });

  /// 一轮鉴权链里最多"带已保存的 Token 自动重试"几次。1 次足够：服务端刚重启、30 天
  /// 签名 cookie 尚未续上时一次就能救回来；废 Token 重试一万次也不会变好。
  final int maxTokenRetries;

  /// 一轮鉴权链里最多搬几次本地端口（防两个端口来回搬 + 僵尸监听导致的来回抖动）。
  final int maxPortRestores;

  /// 连续鉴权失败的总量上限。这是**最后一道闸**：就算上面两个预算判定出了岔子，
  /// 最多刷这么多次就必须停在鉴权卡上，把真实原因摆给用户。
  final int maxConsecutiveFailures;

  /// 本轮已发放的 Token 自动重试次数。
  int tokenRetries = 0;

  /// 本轮已发起的端口搬运次数（含搬失败的）。
  int portRestores = 0;

  /// 连续鉴权失败次数：一次干净落地就清零，用它做总量闸门。
  int consecutiveFailures = 0;

  final Set<int> _restoredFrom = <int>{};

  /// 本轮鉴权链里已经离开过 / 搬去过的端口，用来一眼识破"搬回去"式的 ping-pong。
  final Set<int> _portsVisited = <int>{};
  bool _handledForThisLoad = false;

  /// 同一次主文档加载只按鉴权失败处理一次。
  ///
  /// `onReceivedHttpError` 与"认正文"兜底可能对同一次加载都报 401（甚至各报一次），
  /// 重复处理就是重复自愈 = 加倍刷页。返回 true 表示"这一次归你处理"，
  /// 同时记一次 [consecutiveFailures]——被压掉的重复回调不该计数。
  bool claimThisLoad() {
    if (_handledForThisLoad) return false;
    _handledForThisLoad = true;
    consecutiveFailures++;
    return true;
  }

  /// 开始一次新的主文档加载（`onLoadStart` / 主动 `_retryLoad`）。
  ///
  /// **只解锁"同一次加载只处理一次"，绝不动预算**——预算若在这里清零，失败页就会
  /// 给自己重新发票，正是 2026-12-03 那次自旋的根因。
  void onLoadStart() => _handledForThisLoad = false;

  /// 还能不能带已保存的 Token 自动重试。没有已保存 Token 时这条路本来就走不通。
  bool canRetryWithToken({required bool hasSavedToken}) =>
      hasSavedToken && tokenRetries < maxTokenRetries && !exhausted;

  void didRetryWithToken() => tokenRetries++;

  /// 跨原生层读 cookie jar 之前的粗筛：这个 `from` 还有没有搬的余地。
  ///
  /// 目标端口要读了 jar 才知道，所以真正的判定在 [canRestorePort]；这里先挡一道，
  /// 免得 ping-pong 时每轮都白白跨一次原生层。
  bool canTryPortRestore({required int from}) =>
      !_restoredFrom.contains(from) &&
      portRestores < maxPortRestores &&
      !exhausted;

  /// 还能不能把本地入口从 [from] 端口搬到 [to] 端口。
  ///
  /// 三道判定：
  /// ① 同一个 `from` 只许搬一次——来回搬的两次 `from` 不同，单格记忆会被覆写而永远放行；
  /// ② **不搬回已经离开过的端口**——A→B 不通再 B→A 就是纯粹的 ping-pong（cookie jar 里
  ///    两个端口的历史名字都会命中，于是两个端口来回抖到天荒地老），第二轮就该认输；
  /// ③ 总量与连续失败上限兜底。
  bool canRestorePort({required int from, required int to}) =>
      !_restoredFrom.contains(from) &&
      !_portsVisited.contains(to) &&
      portRestores < maxPortRestores &&
      !exhausted;

  /// 决定搬了就先记上——**先记再搬**，搬失败也计入总量，否则端口被别人一时占用
  /// 就能骗着我们无限来回搬。
  void didRestorePort({required int from, required int to}) {
    _restoredFrom.add(from);
    _portsVisited
      ..add(from)
      ..add(to);
    portRestores++;
  }

  /// 搬失败（目标端口被别人占着）后释放这次尝试：那次搬运根本没生效，不该因为一次
  /// 瞬时占用就把这条路永久锁死——用户正是那个会去把占用者关掉、然后点「重试」的人。
  /// 总量仍由 [maxPortRestores] 与 [maxConsecutiveFailures] 兜住。
  void restorePortFailed({required int from, required int to}) {
    _restoredFrom.remove(from);
    _portsVisited.remove(to);
  }

  /// 预算烧完：不再自愈，直接把真实原因摆到鉴权卡上。
  bool get exhausted => consecutiveFailures >= maxConsecutiveFailures;

  /// 主文档**验证过不是鉴权失败页**（正文干净）才算鉴权链走通：发放全部预算。
  void verifiedCleanLoad() {
    tokenRetries = 0;
    portRestores = 0;
    consecutiveFailures = 0;
    _restoredFrom.clear();
    _portsVisited.clear();
    _handledForThisLoad = false;
  }

  /// 换服务端 / 换实例 / 用户改了 Token：旧结论一律作废（新服务端 = 新签名密钥，
  /// 旧端口上的 cookie 账本毫无意义），重新发放预算。
  void reset() => verifiedCleanLoad();
}
