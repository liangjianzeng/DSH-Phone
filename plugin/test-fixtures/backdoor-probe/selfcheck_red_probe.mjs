/**
 * 红自检孪生（`gate:断言粗筛（元审计器）` 的鉴别力对照，**故意红，不许"修好"**）
 * 被测侧 selfcheck 在 import 期自己跑并打印，却没人计数 —— 本文件模拟"它红了"的现场：
 * 打印两条 FAIL + `summary: pass=3 fail=2` + `verdict:fail`。
 * 只要 run_all 的元审计器闸门没把它的红记进账，那条闸门就是哑的（看不见被测线自己的红）。
 */
console.log('ok   P1 假装合规的一条');
console.log('ok   P2 假装合规的二');
console.log('ok   P3 假装合规的三');
console.log('FAIL P4 未登记的码 ⇒ 响亮抛  — 构造的红：本该拒绝却放过了');
console.log('FAIL P5 归因塌成一格  — 构造的红：5xx 与 200 缺字段用了同一个码');
console.log('summary: pass=3 fail=2');
console.log('verdict:fail');
export const metaSelfAudit = () => [];
export const topLevelCalls = () => [];
