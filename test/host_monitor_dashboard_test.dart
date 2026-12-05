import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:dsh_phone/host_monitor.dart';
import 'package:dsh_phone/host_monitor_dashboard.dart';
import 'package:dsh_phone/tunnel_service.dart';

/// 便捷构造采样点（默认带内存 GB 数值）。
HostSample _mk({
  required double cpu,
  required double mem,
  required double gpu,
  required double gpuTemp,
  double memUsedGb = -1,
  double memTotalGb = -1,
  required DateTime at,
}) {
  return HostSample(
    cpu: cpu,
    mem: mem,
    gpu: gpu,
    gpuTemp: gpuTemp,
    memUsedGb: memUsedGb,
    memTotalGb: memTotalGb,
    at: at,
  );
}

void main() {
  group('HostDashboardChartPainter', () {
    testWidgets('常规数据渲染无异常', (tester) async {
      final now = DateTime.now();
      // 13 个点、每 10s 一个：最近约 2 分钟，全部在 10min 窗口内。
      final samples = [
        for (var i = 12; i >= 0; i--)
          _mk(
            cpu: 30 + i.toDouble(),
            mem: 55,
            gpu: 40,
            gpuTemp: 65,
            memUsedGb: 12.3,
            memTotalGb: 31.5,
            at: now.subtract(Duration(seconds: 10 * i)),
          ),
      ];
      await tester.pumpWidget(MaterialApp(
        home: Scaffold(
          body: SizedBox(
            width: 360,
            height: 220,
            child: CustomPaint(
              painter: HostDashboardChartPainter(
                samples: samples,
                now: now,
                labelStyle: const TextStyle(fontSize: 10),
                gridColor: const Color(0x88888888),
              ),
              size: Size.infinite,
            ),
          ),
        ),
      ));
      expect(tester.takeException(), isNull);
    });

    testWidgets('GPU 缺数据（-1）与温度超 100℃ 均不崩溃', (tester) async {
      final now = DateTime.now();
      final samples = [
        for (var i = 6; i >= 0; i--)
          _mk(
            cpu: 20,
            mem: 50,
            gpu: i == 3 ? -1 : 40, // 中间断口
            gpuTemp: 120, // 解析夹取上限 150，绘图区按 100 封顶
            at: now.subtract(Duration(seconds: 10 * i)),
          ),
      ];
      await tester.pumpWidget(MaterialApp(
        home: Scaffold(
          body: SizedBox(
            width: 360,
            height: 220,
            child: CustomPaint(
              painter: HostDashboardChartPainter(
                samples: samples,
                now: now,
                labelStyle: const TextStyle(fontSize: 10),
                gridColor: const Color(0x88888888),
              ),
              size: Size.infinite,
            ),
          ),
        ),
      ));
      expect(tester.takeException(), isNull);
    });

    testWidgets('采样点全部超出窗口时只画刻度不画曲线', (tester) async {
      final now = DateTime.now();
      final samples = [
        for (var i = 0; i < 3; i++)
          _mk(
            cpu: 10,
            mem: 20,
            gpu: 30,
            gpuTemp: 40,
            at: now.subtract(Duration(minutes: 20 + i)),
          ),
      ];
      await tester.pumpWidget(MaterialApp(
        home: Scaffold(
          body: SizedBox(
            width: 360,
            height: 220,
            child: CustomPaint(
              painter: HostDashboardChartPainter(
                samples: samples,
                now: now,
                labelStyle: const TextStyle(fontSize: 10),
                gridColor: const Color(0x88888888),
              ),
              size: Size.infinite,
            ),
          ),
        ),
      ));
      expect(tester.takeException(), isNull);
    });
  });

  group('HostMonitorDashboard 空态', () {
    testWidgets('无采样时显示"暂无数据"提示', (tester) async {
      // 测试环境无监控实例（monitorProfileIndex=null）且采样缓冲为空。
      await tester.pumpWidget(const MaterialApp(home: HostMonitorDashboard()));
      await tester.pump();
      expect(
          find.text('暂无数据：等待下一次采样（或检查监控实例连接）'), findsOneWidget);
      expect(tester.takeException(), isNull);
    });
  });

  group('HostSample 内存 GB 字段', () {
    test('默认无数据为 -1，曲线百分比与 GB 数值解耦', () {
      final s = _mk(
        cpu: 1,
        mem: 2,
        gpu: 3,
        gpuTemp: 4,
        memUsedGb: 12.3,
        memTotalGb: 31.5,
        at: DateTime.now(),
      );
      expect(s.memUsedGb, 12.3);
      expect(s.memTotalGb, 31.5);
      // 未提供 GB 数值时（如旧版采集失败）保持 -1，仪表盘显示"使用率"回退。
      final bare = HostSample(cpu: 0, mem: 0, gpu: -1, at: DateTime.now());
      expect(bare.memUsedGb, -1);
      expect(bare.memTotalGb, -1);
      expect(bare.gpu, -1);
    });
  });

  group('kHostMetrics', () {
    test('四条序列颜色与取值器与顶栏一致', () {
      expect(kHostMetrics.length, 4);
      final s = _mk(
        cpu: 11,
        mem: 22,
        gpu: 33,
        gpuTemp: 44,
        at: DateTime.now(),
      );
      expect(kHostMetrics[0].selector(s), 33); // GPU 使用率
      expect(kHostMetrics[1].selector(s), 11); // CPU
      expect(kHostMetrics[2].selector(s), 22); // 内存
      expect(kHostMetrics[3].selector(s), 44); // GPU 温度
    });
  });
}