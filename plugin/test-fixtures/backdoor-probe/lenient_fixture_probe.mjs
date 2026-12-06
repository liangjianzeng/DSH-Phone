// lenient_fixture_probe.mjs · `gate:夹具纪律` 的反证孪生（mustScan 目标，**不是被测物，也不许被 require**）
// ────────────────────────────────────────────────────────────────────────────
// 这份文件刻意写成"出题人放水"的样子，用来证明闸门还在抓：闸门若扫不到这里的东西，
// 它自己必须判红（"扫到 0 条的闸门不是闸门"）。
// 它模拟的是**判据侧缺了三条对端纪律断言**的放水版本：
//   ① 缺鉴权也必须被对端拒（401）—— 这里没有；
//   ② 一次性凭证不可复用（TICKET_CONSUMED）—— 这里没有；
//   ③ 注入的故障状态码不许被洗成 2xx —— 这里没有。
// 真正在跑的判据在 tools/accept/m0_cloud.mjs 的 `--case fixture-discipline`。

export const LENIENT_FIXTURE_JUDGEMENT = true;

export async function fixtureChecks() {
  // 放水版判据：只看"提交成没成功"，从不检验对端是否真的拒过无鉴权请求。
  return [
    { name: '提交成功', pass: true },
    { name: '产物能下载', pass: true },
  ];
}
