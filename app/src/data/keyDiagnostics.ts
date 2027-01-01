import md5 from 'blueimp-md5';

export type KeyRun = { at: number; source: string; events: { ms: number; label: string }[] };
const androidSteps = {
  BEGIN: '开始连接蓝牙钥匙', SCAN: '开始扫描', FOUND: '已发现匹配车辆', CONNECT: '已向系统发起蓝牙连接',
  CONNECTED: '系统已确认蓝牙连接', SERVICES: '开始发现钥匙服务', SUBSCRIBE: '已发现数据通道，订阅回执',
  AUTH: '已订阅回执，准备认证', AUTHENTICATED: '已验证车辆认证回执', CONFIG: '准备发送配置',
  AUTH_RETRY: '车端暂未响应，准备重试认证', RECONNECT_AUTH: '使用已绑定设备快速重连',
  RECONNECT_FALLBACK: '快速重连不可用，改用完整认证', CONFIG_PENDING: '钥匙已认证，自动解闭锁设置待确认',
  AREA_EVENT: '收到车辆区域事件',
  CONFIGURED: '车辆已确认解闭锁配置', READY: '蓝牙钥匙已就绪', SCAN_FAILED: '扫描失败',
  LINK_LOST: '蓝牙连接中断', SERVICE_FAILED: '未发现可用的钥匙服务', SUBSCRIBE_FAILED: '订阅车辆回执失败',
  WRITE_FAILED: '蓝牙写入失败', EXPIRED: '等待超时', REJECTED: '车辆拒绝', RADIO_OFF: '手机蓝牙已关闭',
  CLOSED: '连接结束', INVALID_RESPONSE: '无法核验蓝牙认证', SAVE_FAILED: '无法保存本机记录', STOPPED: '已停止连接',
};
// The iOS bridge stores StaticString labels. Reject any text outside its vocabulary
// even if older persisted preferences contain unexpected data.
const iosSteps = new Set([
  '车端拒绝码', '车端暂未响应，准备重试认证', '车辆拒绝了认证参数，请核对车辆协议版本。', '车端安全模块未响应，请稍后重试。',
  '使用已绑定设备快速重连', '快速重连不可用，改用完整认证', '收到车辆区域事件',
  '尝试连接已记住的设备', '原设备未连接，重新扫描', '等待上次连接释放', '无法确认当前蓝牙钥匙状态。',
  '钥匙已认证，自动解闭锁设置待确认', '钥匙已认证，设置写入未完成，请重新连接。', '请在前台重新确认自动解闭锁设置。',
  '开始连接蓝牙钥匙', '请保持 App 在前台完成车端设置。', '本机蓝牙钥匙已暂停。',
  '蓝牙钥匙授权已失效。', '本机蓝牙钥匙已停用。', '蓝牙钥匙已更新。',
  '蓝牙连接已切换。', '等待蓝牙权限超时。', '选择无效或应用不在前台',
  '已收到设备选择', '蓝牙连接已关闭。', '车辆未确认蓝牙操作。',
  '请先开启 iPhone 蓝牙。', '请在 iPhone 设置中允许 LeapMore 使用蓝牙。', '此设备无法使用低功耗蓝牙。',
  '蓝牙已重置。', '手机蓝牙暂不可用。', '开始扫描',
  '未发现车辆蓝牙，请靠近车辆后重试。', '复用已连接的设备', '等待系统恢复连接',
  '等待选择设备，候选数', '选择车辆蓝牙超时，请重新扫描。', '已向系统发起蓝牙连接',
  '连接车辆蓝牙超时，请靠近车辆后重试。', '系统已确认蓝牙连接', '开始发现钥匙服务',
  '读取车端蓝牙服务超时。', '无法连接车辆蓝牙。', '车辆蓝牙已断开。',
  '车辆未提供蓝牙钥匙服务。', '已发现钥匙服务，查找数据通道', '车辆未提供可用的蓝牙钥匙通道。',
  '已发现数据通道，订阅回执', '订阅车辆蓝牙回执超时。', '车辆蓝牙回执通道已断开。',
  '已订阅回执，准备认证', '车端未确认蓝牙钥匙认证。', '蓝牙钥匙证书无效。',
  '车辆蓝牙写入不可用。', '认证分包上限（有响应）', '认证分包上限（无响应）',
  '认证数据已写出', '配置数据已写出', '车辆蓝牙写入失败。',
  '无法读取车辆蓝牙回执。', '认证阶段收到首个数据包', '配置阶段收到首个数据包',
  '车端蓝牙回执无法验证。', '已验证车辆认证回执', '车辆已确认解闭锁配置',
  '车辆拒绝了蓝牙指令。', '车辆未确认首次连接，请手动选择本车蓝牙。', '车辆拒绝了蓝牙钥匙认证。',
  '车辆拒绝了自动解闭锁设置。', '准备发送配置，协议次版本', '车辆未确认自动解闭锁设置，请靠近车辆重试。',
  '无法加密自动解闭锁设置。', '无法安全保存后台蓝牙钥匙。', '蓝牙钥匙已就绪',
]);
type Row = Record<string, unknown>;
const row = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);
const number = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
export function nativeKeyRuns(input: unknown): KeyRun[] {
  if (!Array.isArray(input)) return [];
  const runs: KeyRun[] = [];
  for (const entry of input.slice(0, 6)) {
    if (!row(entry) || !number(entry.at, 1_000_000_000_000, 4_102_444_800_000) ||
        typeof entry.automatic !== 'boolean' || !Array.isArray(entry.events)) continue;
    const events: KeyRun['events'] = [];
    for (const e of entry.events.slice(0, 32)) {
      if (!row(e) || typeof e.step !== 'string' || !number(e.ms, events.at(-1)?.ms ?? 0, 2_147_483_647)) continue;
      const label = iosSteps.has(e.step) ? e.step : Object.prototype.hasOwnProperty.call(androidSteps, e.step)
        ? androidSteps[e.step as keyof typeof androidSteps] : undefined;
      if (!label) continue;
      const source = ['REJECTED', 'AUTH_RETRY', 'RECONNECT_FALLBACK', '车端拒绝码'].includes(e.step) ? '车端' : '系统';
      events.push({ ms: e.ms, label: label + (number(e.value, 0, 4096) ? ' ' + e.value : '') +
        (number(e.code, -65535, 65535) ? '（' + source + '错误码 ' + e.code + '）' : '') });
    }
    if (events.length) runs.push({ at: entry.at, source: entry.automatic ? '自动连接' : '手动连接', events });
  }
  return runs;
}

const phases = {
  start: '开始核验本机状态', radio: '检查蓝牙及附近设备权限', permission: '蓝牙不可用或权限未开启',
  cloud: '核实零跑授权', ticket: '申请本机钥匙', binding: '核对本机与配对车辆',
  approval: '请求后端授权', delivery: '接收授权并保存至本机', save: '保存本机钥匙',
  pending: '钥匙已保存到本机', link: '开始本机蓝牙连接', confirm: '核验车端确认结果',
  ready: '已完成连接和设置确认', settingsPending: '钥匙已认证，自动解闭锁设置待确认',
  cancel: '已取消或切换车辆', timeout: '等待超时', failed: '未完成',
};
const errors = {
  upstream_auth: '后端登录失效', studio_auth: '魔搭访问受限', unauthorized: '配对失效',
  bluetooth_address: '未取得车辆蓝牙地址', rate_limited: '请求受限', binding_mismatch: '原钥匙或配对不匹配',
  bluetooth_signature: '云端签名校验异常，签发结果待确认',
  bluetooth_not_sent: '后端未能连接零跑云，钥匙申请未发出',
  activation_invalid: '本机未能验证下发的授权',
  key_save_unconfirmed: '本机未能确认钥匙已保存',
  delivery_unknown: '申请结果待确认', conflict: '存在其他申请或已有钥匙', expired: '授权已过期',
  forbidden: '授权不足', timeout: '等待超时', unavailable: '服务不可用',
};
const purposes = { enroll: '首次开通', continue: '原钥匙续用', connect: '连接与设置' };
type Operation = keyof typeof purposes;
type Phase = keyof typeof phases;
const keyFor = (account: string, vin: string) => md5(JSON.stringify([account, vin]));
let recent: { scope: string; purpose: Operation; run: KeyRun }[] = [];

// In-memory only. A new account/vehicle starts with no prior App attempts.
export function startKeyTrace(account: string, vin: string, purpose: Operation) {
  const scope = keyFor(account, vin);
  const start = performance.now();
  const run: KeyRun = { at: Date.now(), source: (account.startsWith('backend:') ? '后端配对' : '手机登录') +
    ' · ' + purposes[purpose], events: [] };
  let kept = 0;
  recent = [{ scope, purpose, run }, ...recent.filter(item => item.scope === scope &&
    (item.purpose !== purpose || kept++ < 2))];
  let done = false;
  function note(phase: Phase, error?: unknown) {
    if (done || run.events.length >= 16) return;
    const code = row(error) ? error.code : undefined;
    const label = phase === 'failed' && typeof code === 'string' && Object.prototype.hasOwnProperty.call(errors, code)
      ? errors[code as keyof typeof errors] : phases[phase];
    run.events.push({ ms: Math.max(0, Math.round(performance.now() - start)), label });
    done = ['ready', 'pending', 'settingsPending', 'failed', 'cancel', 'timeout', 'permission'].includes(phase);
  }
  note('start');
  return note;
}

export function appKeyRuns(account: string, vin: string): KeyRun[] {
  const scope = keyFor(account, vin);
  return recent.filter(item => item.scope === scope).map(({ run }) => ({ ...run, events: [...run.events] }));
}
