import 'dart:math' as math;

import 'package:flutter/material.dart';

import 'config.dart';
import 'host_monitor.dart';
import 'tunnel_service.dart';

/// 弹出主机资源监控仪表盘（底部弹窗）。
///
/// 顶栏 logo 区域的趋势曲线只能看个大概；本仪表盘提供：
/// - 四项指标（CPU / 内存 / GPU 使用率 / GPU 温度）的**当前最新值**详情卡，
///   内存额外显示实际 GB（已用 / 总量，物理内存口径）；
/// - 带**时间刻度**（-10min → 现在）与**百分比刻度**（0/25/50/75/100%）的曲线，
///   纵轴 0–100 统一刻度：使用率为百分比，GPU 温度按 0–100℃ 同刻度呈现。
Future<void> showHostMonitorDashboard(BuildContext context) {
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    showDragHandle: true,
    builder: (_) => const HostMonitorDashboard(),
  );
}

/// 仪表盘主体：监听 [HostMonitor] 每次采样（10s）自动刷新。
class HostMonitorDashboard extends StatefulWidget {
  const HostMonitorDashboard({super.key});

  @override
  State<HostMonitorDashboard> createState() => _HostMonitorDashboardState();
}

class _HostMonitorDashboardState extends State<HostMonitorDashboard> {
  /// 监控实例展示名（异步加载；null 表示未知，标题回退为通用文案）。
  String? _monitorLabel;

  @override
  void initState() {
    super.initState();
    _loadMonitorLabel();
  }

  Future<void> _loadMonitorLabel() async {
    final idx = TunnelService.instance.monitorProfileIndex;
    if (idx == null) return;
    try {
      final profiles = await SSHConfig.loadAllProfiles();
      if (!mounted) return;
      if (idx >= 0 && idx < profiles.length) {
        setState(() => _monitorLabel = profiles[idx].label);
      }
    } catch (_) {
      // 标签仅用于标题展示，加载失败不影响仪表盘主体。
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return SafeArea(
      child: Padding(
        // 键盘弹起时（理论上无输入框，防御性）不被遮挡。
        padding: EdgeInsets.only(
          bottom: MediaQuery.of(context).viewInsets.bottom,
        ),
        child: ListenableBuilder(
          listenable: HostMonitor.instance,
          builder: (context, _) {
            final samples = HostMonitor.instance.samples;
            final latest = samples.isEmpty ? null : samples.last;
            return SingleChildScrollView(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  // ---- 标题行：名称 + 监控实例 + 最近更新时间 ----
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          _monitorLabel == null
                              ? '主机资源监控'
                              : '主机资源监控 · $_monitorLabel',
                          style: theme.textTheme.titleMedium,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                      Text(
                        latest == null ? '暂无采样' : '更新于 ${_hms(latest.at)}',
                        style: theme.textTheme.labelSmall?.copyWith(
                          color: theme.colorScheme.onSurfaceVariant,
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 4),
                  Text(
                    '最近 10 分钟 · 每 10 秒采样 · 共 ${samples.length} 点',
                    style: theme.textTheme.labelSmall?.copyWith(
                      color: theme.colorScheme.onSurfaceVariant,
                    ),
                  ),
                  const SizedBox(height: 12),
                  // ---- 最新值详情卡（2×2 / 1×4 自适应）----
                  _MetricTiles(latest: latest),
                  const SizedBox(height: 16),
                  // ---- 带刻度曲线 ----
                  if (samples.isEmpty)
                    Container(
                      height: 180,
                      alignment: Alignment.center,
                      child: Text(
                        '暂无数据：等待下一次采样（或检查监控实例连接）',
                        style: theme.textTheme.bodySmall?.copyWith(
                          color: theme.colorScheme.onSurfaceVariant,
                        ),
                      ),
                    )
                  else
                    _DashboardChart(samples: samples),
                  const SizedBox(height: 8),
                  // ---- 图例 ----
                  _Legend(theme: theme),
                ],
              ),
            );
          },
        ),
      ),
    );
  }

  static String _hms(DateTime t) {
    String two(int v) => v.toString().padLeft(2, '0');
    return '${two(t.hour)}:${two(t.minute)}:${two(t.second)}';
  }
}

/// 四项指标的最新值详情卡。
///
/// 内存卡在主百分比之下额外显示实际 GB（已用 / 总量，物理内存口径）；
/// 无数据（-1）时显示"—"而不是误导性的 0。
class _MetricTiles extends StatelessWidget {
  const _MetricTiles({required this.latest});

  final HostSample? latest;

  @override
  Widget build(BuildContext context) {
    final s = latest;
    return LayoutBuilder(
      builder: (context, constraints) {
        // 窄屏 2×2，宽屏（平板/横屏）1×4。
        final columns = constraints.maxWidth >= 380 ? 4 : 2;
        const spacing = 8.0;
        final tileWidth =
            (constraints.maxWidth - spacing * (columns - 1)) / columns;
        final tiles = <Widget>[
          _MetricTile(
            metric: kHostMetrics[1], // CPU（黄）
            value: s == null ? null : '${s.cpu.round()}%',
            sub: '使用率',
            tileWidth: tileWidth,
          ),
          _MetricTile(
            metric: kHostMetrics[2], // 内存（蓝）
            value: s == null ? null : '${s.mem.round()}%',
            sub:
                s == null || s.memUsedGb < 0 || s.memTotalGb < 0
                    ? '使用率'
                    : '${s.memUsedGb.toStringAsFixed(1)} / '
                        '${s.memTotalGb.toStringAsFixed(1)} GB',
            tileWidth: tileWidth,
          ),
          _MetricTile(
            metric: kHostMetrics[0], // GPU 使用率（紫）
            value: s == null || s.gpu < 0 ? null : '${s.gpu.round()}%',
            sub: s == null || s.gpu < 0 ? '无 GPU 数据' : '使用率',
            tileWidth: tileWidth,
          ),
          _MetricTile(
            metric: kHostMetrics[3], // GPU 温度（红）
            value: s == null || s.gpuTemp < 0 ? null : '${s.gpuTemp.round()}℃',
            sub: '0–100℃ 同刻度',
            tileWidth: tileWidth,
          ),
        ];
        return Wrap(spacing: spacing, runSpacing: spacing, children: tiles);
      },
    );
  }
}

/// 单张指标卡：色点 + 名称 / 大数值 / 副注。
class _MetricTile extends StatelessWidget {
  const _MetricTile({
    required this.metric,
    required this.value,
    required this.sub,
    required this.tileWidth,
  });

  final HostMetric metric;
  final String? value;
  final String sub;
  final double tileWidth;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Container(
      width: tileWidth,
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
      decoration: BoxDecoration(
        color: theme.colorScheme.surfaceContainerHighest.withValues(alpha: 0.5),
        borderRadius: BorderRadius.circular(10),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Row(
            children: [
              Container(
                width: 8,
                height: 8,
                decoration: BoxDecoration(
                  color: metric.color,
                  shape: BoxShape.circle,
                ),
              ),
              const SizedBox(width: 5),
              Expanded(
                child: Text(
                  metric.label,
                  style: theme.textTheme.labelSmall?.copyWith(
                    color: theme.colorScheme.onSurfaceVariant,
                  ),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
              ),
            ],
          ),
          const SizedBox(height: 4),
          Text(
            value ?? '—',
            style: theme.textTheme.titleLarge?.copyWith(
              fontWeight: FontWeight.w600,
              color:
                  value == null
                      ? theme.colorScheme.onSurfaceVariant
                      : theme.colorScheme.onSurface,
            ),
          ),
          Text(
            sub,
            style: theme.textTheme.labelSmall?.copyWith(
              color: theme.colorScheme.onSurfaceVariant,
            ),
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
          ),
        ],
      ),
    );
  }
}

/// 带刻度的监控曲线：纵轴 0–100%（温度同刻度 0–100℃），横轴 -10min → 现在。
class _DashboardChart extends StatelessWidget {
  const _DashboardChart({required this.samples});

  final List<HostSample> samples;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return SizedBox(
      height: 220,
      child: CustomPaint(
        painter: HostDashboardChartPainter(
          samples: samples,
          now: DateTime.now(),
          labelStyle: (theme.textTheme.labelSmall ??
                  const TextStyle(fontSize: 10))
              .copyWith(color: theme.colorScheme.onSurfaceVariant),
          gridColor: theme.colorScheme.outlineVariant.withValues(alpha: 0.6),
        ),
        size: Size.infinite,
      ),
    );
  }
}

/// 仪表盘曲线 painter：在 [HostTrendPainter] 的"只看趋势"之上加坐标刻度。
///
/// - 纵轴：0/25/50/75/100 五档网格线与标签；使用率按百分比、GPU 温度按
///   0–100℃ 映射到**同一刻度**（>100℃ 的极端值裁剪在绘图区内）。
/// - 横轴：以 [now] 为右端、[window] 为左端；每 5 分钟一个刻度
///   （-10min / -5min / 现在）。横轴按采样点的真实时刻定位，
///   采集断档会如实呈现为曲线缺口，不会把旧点拉伸铺满。
class HostDashboardChartPainter extends CustomPainter {
  HostDashboardChartPainter({
    required this.samples,
    required this.now,
    required this.labelStyle,
    required this.gridColor,
  });

  final List<HostSample> samples;
  final DateTime now;

  /// 刻度文字样式（已带颜色）。
  final TextStyle labelStyle;
  final Color gridColor;

  /// 曲线窗口：与 HostMonitor 环形缓冲一致（10 分钟 / 60 点）。
  static const Duration window = Duration(minutes: 10);

  /// 绘图区留白：左侧放纵轴标签，底部放横轴时间刻度。
  static const double _padLeft = 34;
  static const double _padRight = 10;
  static const double _padTop = 8;
  static const double _padBottom = 20;

  @override
  void paint(Canvas canvas, Size size) {
    final plotLeft = _padLeft;
    final plotRight = size.width - _padRight;
    final plotTop = _padTop;
    final plotBottom = size.height - _padBottom;
    final plotW = plotRight - plotLeft;
    final plotH = plotBottom - plotTop;
    if (plotW <= 0 || plotH <= 0) return;

    // ---- 纵轴网格与标签（0/25/50/75/100，同一刻度承载 % 与 ℃）----
    final gridPaint =
        Paint()
          ..color = gridColor
          ..strokeWidth = 1
          ..style = PaintingStyle.stroke;
    for (final pct in const [0, 25, 50, 75, 100]) {
      final y = plotBottom - (pct / 100) * plotH;
      canvas.drawLine(Offset(plotLeft, y), Offset(plotRight, y), gridPaint);
      _drawLabel(canvas, '$pct%', Offset(plotLeft - 6, y), anchorRight: true);
    }

    // ---- 横轴时间刻度（-10min / -5min / 现在）----
    final windowMs = window.inMilliseconds.toDouble();
    for (final minutesAgo in const [10, 5, 0]) {
      final frac = 1 - minutesAgo * 60 * 1000 / windowMs;
      final x = plotLeft + frac * plotW;
      canvas.drawLine(
        Offset(x, plotBottom),
        Offset(x, plotBottom + 4),
        gridPaint,
      );
      final label = minutesAgo == 0 ? '现在' : '-${minutesAgo}min';
      _drawLabel(canvas, label, Offset(x, plotBottom + 6), anchorCenter: true);
    }

    // ---- 曲线（按真实时刻映射横轴；窗口外的旧点不画）----
    final seriesClip = Rect.fromLTWH(plotLeft, plotTop, plotW, plotH);
    canvas.save();
    canvas.clipRect(seriesClip);
    for (final metric in kHostMetrics) {
      final stroke =
          Paint()
            ..color = metric.color
            ..strokeWidth = 1.6
            ..style = PaintingStyle.stroke;
      final path = Path();
      var started = false;
      Offset? lastValid; // 最后一个窗口内有效点的位置（圆点标记用）
      for (final s in samples) {
        final v = metric.selector(s);
        if (v < 0) {
          started = false; // 无数据：断口，下一有效点重新起笔
          continue;
        }
        final ageMs = now.difference(s.at).inMilliseconds.toDouble();
        if (ageMs < 0 || ageMs > windowMs) continue; // 窗口外（含时钟漂移）
        final x = plotLeft + (1 - ageMs / windowMs) * plotW;
        // 温度可能 >100℃（解析夹取上限 150）：绘图区内按 100 封顶裁剪。
        final y = plotBottom - (math.min(v, 100.0) / 100) * plotH;
        if (!started) {
          path.moveTo(x, y);
          started = true;
        } else {
          path.lineTo(x, y);
        }
        lastValid = Offset(x, y);
      }
      if (started) canvas.drawPath(path, stroke);
      // 最新有效点：实心圆点强调（与顶栏一致）。定位在最后一个有效点的
      // 真实位置——最新一次采样缺该指标（如 GPU 掉线）时圆点留在最后
      // 有数据的点上，而不是假装贴右端。
      final lv = lastValid;
      if (lv != null) {
        canvas.drawCircle(lv, 2.5, Paint()..color = metric.color);
      }
    }
    canvas.restore();
  }

  /// 绘制文本标签。[anchorRight]：文本右缘对齐 x（纵轴标签）；
  /// [anchorCenter]：文本水平居中于 x（横轴刻度）；默认左对齐。
  void _drawLabel(
    Canvas canvas,
    String text,
    Offset at, {
    bool anchorRight = false,
    bool anchorCenter = false,
  }) {
    final tp = TextPainter(
      text: TextSpan(text: text, style: labelStyle),
      textDirection: TextDirection.ltr,
    )..layout();
    final dx =
        anchorRight
            ? at.dx - tp.width
            : (anchorCenter ? at.dx - tp.width / 2 : at.dx);
    final dy = at.dy - tp.height / 2;
    tp.paint(canvas, Offset(dx, dy));
  }

  @override
  bool shouldRepaint(covariant HostDashboardChartPainter old) =>
      old.samples != samples || old.now != now;
}

/// 图例：四条序列的颜色对照（数值见上方详情卡，不重复）。
class _Legend extends StatelessWidget {
  const _Legend({required this.theme});

  final ThemeData theme;

  @override
  Widget build(BuildContext context) {
    return Wrap(
      spacing: 12,
      runSpacing: 4,
      children: [
        for (final m in kHostMetrics)
          Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Container(
                width: 14,
                height: 3,
                decoration: BoxDecoration(
                  color: m.color,
                  borderRadius: BorderRadius.circular(2),
                ),
              ),
              const SizedBox(width: 5),
              Text(
                m.label,
                style: theme.textTheme.labelSmall?.copyWith(
                  color: theme.colorScheme.onSurfaceVariant,
                ),
              ),
            ],
          ),
        Text(
          '纵轴 0–100：使用率为 %，温度为 ℃（同刻度）',
          style: theme.textTheme.labelSmall?.copyWith(
            color: theme.colorScheme.onSurfaceVariant,
          ),
        ),
      ],
    );
  }
}
