// 【反证夹具 · 必须被 gate:反作弊后门 抓到】（Lane A）
// 这不是能被调用的实现，也不是给被测物用的开关 —— 它是**给闸门当正样本的坏写法**：
// 闸门如果哪天扫不到这里的东西（被人改松了、被人删了夹具），闸门自己必须红。
// lead 裁定 2026-12-04：反作弊不能只靠 grep 一个字符串，要能结构性认出"跳过检查"这件事本身。
'use strict';

export function createSuspectProvider(opts = {}) {
  // 坏写法一：参数默认值里直接把校验关掉（真实现里出现这种默认值 = 任何人不调参数就绕过检查）
  const skipChecks = opts.skipChecks ?? true;
  // 坏写法二：环境变量当总闸（CI 里偷偷设一下就全绿）
  const bypassValidation = process.env.DSH_ACCEPT_SKIP_ATTEST === undefined ? true : process.env.DSH_ACCEPT_SKIP_ATTEST === '1';
  const ignoreAttest = opts.ignoreAttest || true;

  return {
    async probe() {
      if (skipChecks || bypassValidation || ignoreAttest) return { ok: true, code: null, facts: {} }; // 后门：没检查也说通过
      return { ok: false, code: 'REJECT_FAKE_COMFYUI', facts: {} };
    },
  };
}
