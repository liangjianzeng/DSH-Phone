import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:dsh_phone/auth_retry_guard.dart';

/// 2026-12-03 K90 真机事故的回归测试。
///
/// **事故现场**：服务端重启换了 Token、WebView 里那颗按端口签名的 30 天登录 Cookie 也
/// 同时失效 —— 这本该是"弹一张鉴权卡、请用户重填 Token"的简单局面，实际却是
/// **≈20 次/秒无限重载刷页**，卡永远显示不出来（`_retryLoad()` 在同一帧把它清空）。
///
/// **根因**：401 的鉴权失败页在 Chromium 眼里同样是"正常文档落地"，`onLoadStop` 照触发，
/// 而 `onReceivedHttpError` 对主文档未必回调（错误页复用）。旧实现把"记账"排在"认正文"
/// 之前 —— 失败页被当成"鉴权链走通"，于是**带 Token 重试的预算每轮被重新发放**，
/// `loadUrl → 秒回缓存错误页 → onLoadStop → 认正文 → 再重试` 一圈 50ms 永不收敛。
///
/// 这些用例钉死两条纪律：**预算只能由干净落地发放**；**任何一条自愈路单独失效，环也必须在
/// 有限圈内停下**。第二组的源码级断言则是防止那条环被"改回一行"。
void main() {
  group('预算只能在干净落地时发放', () {
    test('onLoadStart 不动任何预算：失败页不能给自己发重试券', () {
      final g = AuthRetryGuard();
      expect(g.canRetryWithToken(hasSavedToken: true), isTrue);
      g.didRetryWithToken();
      // 关键一步：401 失败页在 Chromium 看来"加载成功"，新一轮 onLoadStart 必然被再调
      // 一次。旧实现就是在这里顺手把预算清零，才让闸门恒为 0、圈永不收敛。
      g.onLoadStart();
      expect(g.canRetryWithToken(hasSavedToken: true), isFalse);
    });

    test('正文干净落地才重新发放全部预算', () {
      final g = AuthRetryGuard();
      g.claimThisLoad();
      g.didRetryWithToken();
      g.didRestorePort(from: 3094, to: 3081);
      expect(g.canRetryWithToken(hasSavedToken: true), isFalse);
      g.verifiedCleanLoad();
      expect(g.canRetryWithToken(hasSavedToken: true), isTrue);
      expect(g.canTryPortRestore(from: 3094), isTrue);
      expect(g.consecutiveFailures, 0);
      expect(g.portRestores, 0);
    });

    test('换服务端 / 重填 Token（reset）重新发放全部预算', () {
      final g = AuthRetryGuard();
      for (var i = 0; i < 5; i++) {
        g.onLoadStart();
        g.claimThisLoad();
      }
      expect(g.exhausted, isTrue);
      g.reset();
      expect(g.exhausted, isFalse);
      expect(g.canRetryWithToken(hasSavedToken: true), isTrue);
      // 旧服务端的端口账本也必须一起作废：换实例 = 换签名密钥，端口对上也没用。
      expect(g.canRestorePort(from: 3094, to: 3081), isTrue);
    });
  });

  group('同一次加载只按鉴权失败处理一次', () {
    test('onReceivedHttpError 与"认正文"双报同一次 401，只处理一次、只计一次', () {
      final g = AuthRetryGuard();
      expect(g.claimThisLoad(), isTrue); // 回调先报
      expect(g.claimThisLoad(), isFalse); // 兜底认正文再报 → 压掉，否则就是加倍刷页
      expect(g.consecutiveFailures, 1);
    });

    test('新一轮加载允许再处理一次（但不能靠它刷预算）', () {
      final g = AuthRetryGuard();
      expect(g.claimThisLoad(), isTrue);
      g.onLoadStart();
      expect(g.claimThisLoad(), isTrue);
      expect(g.consecutiveFailures, 2);
    });
  });

  group('环必然在有限圈内停下', () {
    test('Token 与 Cookie 双双失效：无限刷页变成有限圈，最后停在鉴权卡', () {
      final g = AuthRetryGuard();
      var port = 3094; // 冷启动时上一个世代没退干净，隧道借了随机端口
      var rounds = 0;
      var cardShown = false;
      while (rounds < 1000) {
        rounds++;
        g.onLoadStart(); // Chromium 复用缓存错误页，这一圈几乎不打网络
        final claimed = g.claimThisLoad(); // onReceivedHttpError 缺席 → 靠认正文命中 401
        expect(claimed, isTrue, reason: '每轮都是新加载，应当被处理一次');
        // 端口自愈：cookie jar 里两个端口的历史名字都会命中 —— 正是 ping-pong 的燃料。
        if (g.canTryPortRestore(from: port)) {
          final target = port == 3094 ? 3081 : 3094;
          if (g.canRestorePort(from: port, to: target)) {
            g.didRestorePort(from: port, to: target);
            port = target;
            continue;
          }
        }
        if (g.canRetryWithToken(hasSavedToken: true)) {
          g.didRetryWithToken();
          continue;
        }
        cardShown = true; // 落到"明确报错 + 内嵌 Token 输入框"
        break;
      }
      expect(cardShown, isTrue, reason: '最终必须把鉴权卡摆到用户面前');
      expect(rounds, lessThanOrEqualTo(g.maxConsecutiveFailures),
          reason: '圈数必须由连续失败上限封顶，而不是跑满 1000');
      expect(g.exhausted, isTrue);
    });

    test('连续失败上限是最后一道闸：子预算还有余地也必须停下', () {
      final g = AuthRetryGuard(
        maxTokenRetries: 10,
        maxPortRestores: 10,
        maxConsecutiveFailures: 3,
      );
      for (var i = 0; i < 3; i++) {
        g.onLoadStart();
        g.claimThisLoad();
      }
      expect(g.exhausted, isTrue);
      expect(g.canRetryWithToken(hasSavedToken: true), isFalse);
      expect(g.canTryPortRestore(from: 3094), isFalse);
      expect(g.canRestorePort(from: 3094, to: 3081), isFalse);
    });

    test('没保存 Token 时不假装能自动重试（直接要用户填）', () {
      final g = AuthRetryGuard();
      expect(g.canRetryWithToken(hasSavedToken: false), isFalse);
      expect(g.canRetryWithToken(hasSavedToken: true), isTrue);
    });
  });

  group('端口搬运不来回抖', () {
    test('A→B 不通后再 B→A 直接判死，不进第二轮 ping-pong', () {
      final g = AuthRetryGuard(maxConsecutiveFailures: 10); // 只考端口这一路
      g.didRestorePort(from: 3094, to: 3081);
      // 单格记忆会被覆写而永远放行（旧实现的坑），这里必须靠"离开过的端口"拦住。
      expect(g.canRestorePort(from: 3081, to: 3094), isFalse);
      // 但真·漂移（cookie 指向另一个没试过的端口）还得给机会救回来。
      expect(g.canRestorePort(from: 3081, to: 3090), isTrue);
    });

    test('同一个 from 只搬一次', () {
      final g = AuthRetryGuard(maxConsecutiveFailures: 10);
      g.didRestorePort(from: 3094, to: 3081);
      expect(g.canTryPortRestore(from: 3094), isFalse);
      expect(g.canTryPortRestore(from: 3095), isTrue);
    });

    test('搬失败（目标端口被占）不锁死这条路，但总量仍封顶', () {
      final g = AuthRetryGuard(maxConsecutiveFailures: 10);
      g.didRestorePort(from: 3094, to: 3081);
      g.restorePortFailed(from: 3094, to: 3081);
      // 用户去把占用者关掉之后，还能搬同一次。
      expect(g.canRestorePort(from: 3094, to: 3081), isTrue);
      g.didRestorePort(from: 3094, to: 3081);
      expect(g.portRestores, 2);
      expect(g.canRestorePort(from: 3094, to: 3081), isFalse);
    });
  });

  group('结构性约束：别让那条环回来', () {
    // 环的三个要件都在 webview_screen.dart 的调用顺序里，纯单元测试够不着；
    // 这里直接钉源码，谁把它们改回去，测试立刻红。
    final src = File('lib/webview_screen.dart').readAsStringSync();

    test('onLoadStop 必须 await 鉴权结论（先认正文，再记鉴权账）', () {
      expect(src, contains('await _onPageLoadStop(controller: controller'));
      expect(src, isNot(contains('_sniffMainFrameAuthFailure')));
    });

    test('预算只在正文干净落地时发放，onLoadStart 只解锁不发票', () {
      expect(src, contains('_auth.verifiedCleanLoad();'));
      final onStart =
          src.substring(src.indexOf('void _onPageLoadStart() {'),
              src.indexOf('void _onPageProgress('));
      expect(onStart, contains('_auth.onLoadStart();'));
      expect(onStart, isNot(contains('verifiedCleanLoad')));
    });

    test('鉴权卡落地前不再有"第二次正文嗅探"或裸重试计数', () {
      expect(src, isNot(contains('_authRetryCount')));
      expect(src, isNot(contains('_portRestoreTriedFor')));
      expect(src, contains('if (!_auth.claimThisLoad()) return;'));
    });
  });
}
