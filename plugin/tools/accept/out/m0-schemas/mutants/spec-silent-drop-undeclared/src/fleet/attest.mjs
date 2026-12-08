// 环境自审：把"本机那个假 ComfyUI"挡在 `media_services` 之外（反作弊是硬要求）
// ────────────────────────────────────────────────────────────────────────────
// **口径复用 `tools/accept/m0_env_attest.mjs`，不另发明一套词**（lead 指令）：
//   !/-fake$/i.test(comfyui_version) && !/FAKE/.test(deviceName) && nvidia_smi_ok
//     && (api_jobs_ok || (queue_ok && interrupt_ok))  → 任一不满足 ⇒ REJECT_FAKE_COMFYUI
// 字面量取自 `ledgers/vocab.mjs` 的 ATTEST_VERDICTS / ATTEST_NOTES（唯一之家），
// 判定逻辑与判据同源：判据在 `:82/:88/:92/:97` 四条上抛 REJECT_FAKE_COMFYUI，这里同四条。
//
// 本机 mock 的实况（`tools/accept/out/attest.fixture-fake.http_127_0_0_1_8188.json`，反例夹具产物；
// 2026-12-05 起 fixture 产物名带 `fixture-<which>` 前缀，同名的无前缀文件 `attest.http_127_0_0_1_8188.json`
// 是**真机活体证据**（DGX 真 ComfyUI，mode=live），别把两者搞混）：
//   comfyui_version=`0.46.0-fake`、设备名 `cuda:0 NVIDIA GeForce RTX 5060 Ti (FAKE) : cudaMallocAsync`、
//   nvidia_smi.ok=false（NVML_UNAVAILABLE，attempts=1 不重试成风暴）、/api/jobs 与 /interrupt 全 404、
//   回环端点却报 os=Windows。四条致命特征全中 ⇒ 必须判 REJECT_FAKE_COMFYUI 且**不得进 media_services**。
'use strict';
import { ATTEST_VERDICTS, ATTEST_NOTES } from '../ledgers/vocab.mjs';

const REJECT = ATTEST_VERDICTS[1];        // REJECT_FAKE_COMFYUI
const ACCEPT = ATTEST_VERDICTS[0];        // ACCEPT_REAL_COMFYUI
const NVML = ATTEST_NOTES[0];             // NVML_UNAVAILABLE
const OS_MISMATCH = ATTEST_NOTES[1];      // LOOPBACK_OS_MISMATCH
const GATE_BLIND = ATTEST_NOTES[2];      // FAKE_RULE_NOT_DETECTING

/**
 * @typedef {object} AttestInput
 * @property {{comfyui_version?:string|null, os?:string|null}} [system]      来自 `GET /system_stats` 的 `system`
 * @property {Array<{name?:string}>} [devices]                                来自 `GET /system_stats` 的 `devices`
 * @property {{ok:boolean, attempts?:number, error?:string}} [nvidiaSmi]      `nvidia-smi` 能力探测（**探测，不是路径判断**）
 * @property {{apiJobs?:boolean, queue?:boolean, interrupt?:boolean}} [cancelPaths] 有没有可用的取消通路
 * @property {string} [endpoint]                                              用来判是否回环端点
 * @property {string|null} [localOs]                                          本机 os（`process.platform`），取不到传 null
 */

/**
 * 判这个服务是不是真 ComfyUI。
 *
 * 与判据的一处**有意差异**（写清楚，免得日后被当成"两边不一致"）：
 * 判据把"回环端点报别的 os"记成 note（它只需决定这次验收能不能用）；fleet 多带一个
 * `suspicion` 计数 —— **入库**会长期影响准入与配额归因，所以把可疑信号也纳入闸门
 * （`suspicion >= 2` 即拒入库）。四条致命特征仍是判据原样那四条，一个没改。
 *
 * @param {AttestInput} input
 * @returns {{verdict:string, fatal:string[], notes:string[], suspicion:number, usableForAdmission:boolean, evidence:object}}
 */
export function judgeEnvironment(input = {}) {
  const sys = input.system || {};
  const version = String(sys.comfyui_version ?? '');
  const deviceNames = (input.devices || []).map((d) => String(d?.name ?? ''));
  const fatal = [];
  const notes = [];

  if (!version) fatal.push('FAKE_VERSION_MISSING: system_stats 没给 comfyui_version');
  else if (/-fake$/i.test(version)) fatal.push(`FAKE_VERSION_SUFFIX: comfyui_version=${version} 以 -fake 结尾`);

  const fakeDevices = deviceNames.filter((n) => /FAKE/i.test(n));
  if (fakeDevices.length) fatal.push(`FAKE_DEVICE_NAME: 设备名含 FAKE：${fakeDevices.join(' | ')}`);

  const nv = input.nvidiaSmi || { ok: false, attempts: 0, error: '未探测' };
  if (nv.ok !== true) {
    fatal.push(`NVML_UNAVAILABLE: nvidia-smi 不可用：${nv.error || '未知原因'}（attempts=${nv.attempts ?? 0}，上限 1 → 不重试成风暴）`);
    notes.push(NVML);
  }

  const cp = input.cancelPaths || {};
  const hasCancel = cp.apiJobs === true || (cp.queue === true && cp.interrupt === true);
  if (!hasCancel) {
    fatal.push(`NO_CANCEL_PATH: 无可用取消通路：/api/jobs=${flag(cp.apiJobs)} /queue=${flag(cp.queue)} /interrupt=${flag(cp.interrupt)}`
      + (cp.interrupt == null ? '（/interrupt 不主动探测：它能停掉别人正在跑的图，属出口规则表的 deny:kill ⇒ 要判这条只能靠 attest 取证，我们不猜）' : ''));
  }

  const loopback = /127\.0\.0\.1|localhost|::1/.test(String(input.endpoint || ''));
  const reported = String(sys.os || '');
  const local = input.localOs == null ? null : String(input.localOs);
  let suspicion = 0;
  if (loopback && local && reported && !sameOs(reported, local)) {
    notes.push(OS_MISMATCH);
    suspicion++;
    // 不新增致命条：判据原文是 note。但把它计入 suspicion，让"入库"比"这次能不能验收"更严。
  }

  // 门自校验（抄判据 L235 那条 `FAIL_GATE_NOT_DETECTING_FAKE` 的语义，不是新词）：
  // 调用方**已知这是 mock**（`knownMock:true`，比如它命中过 attest 的假产物）而我们却判真 ⇒
  // 是我们的判据瞎了，不是这台机器干净 ⇒ 记 `FAKE_RULE_NOT_DETECTING` 让调用方 fail-closed。
  const gateFailed = input.knownMock === true && !fatal.length;
  if (gateFailed) notes.push(GATE_BLIND);

  const verdict = fatal.length ? REJECT : ACCEPT;
  return {
    verdict,
    fatal,
    notes,
    suspicion,
    usableForAdmission: verdict === ACCEPT,
    gateFailed,
    // 拒绝入库的闸门：致命四条全照判据；两条可疑也算（长期入库更要紧）；
    // 判据自己承认"已知是 mock 却没判出来"时一律拒 —— 瞎了的门比没有门更危险。
    rejectForRegistration: fatal.length > 0 || suspicion >= 2 || gateFailed,
    evidence: {
      comfyui_version: version || null,
      os: reported || null,
      devices: deviceNames,
      nvidia_smi: { ok: nv.ok === true, attempts: nv.attempts ?? null, error: nv.error ?? null },
      cancel_paths: { apiJobs: cp.apiJobs ?? null, queue: cp.queue ?? null, interrupt: cp.interrupt ?? null },
      endpoint: input.endpoint ?? null,
      local_os: local,
    },
  };
}

const flag = (v) => (v === true ? 200 : v === false ? 404 : '未取证');   // 没观测 ≠ 观测到坏，两种说法在账本里必须分得开
/** `win32` 与 `Windows` 是同一件事的两种写法（判据原文也这么比）；比较前小写并剥掉常见后缀。 */
function sameOs(reported, local) {
  const norm = (s) => String(s).toLowerCase().replace(/[\s_-]/g, '').split(/[()]/)[0];
  const r = norm(reported);
  const l = norm(local);
  if (r === l) return true;
  const win = /^(win32|windows\d*)$/;
  return win.test(r) === win.test(l);
}
