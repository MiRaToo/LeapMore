/** Only fixed labels, bounded numbers and booleans may enter a shareable report. */
const operations = {
  state: '读取车况', history: '同步记录', submit: '提交指令', receipt: '查询指令结果',
  eligibility: '查询蓝牙资格', approval: '蓝牙授权', delivery: '下发蓝牙授权',
};
const stages = {
  access: '配对权限', profile: '核验车辆授权', service: '服务处理', configuration: '获取蓝牙配置',
  issue: '云端申请钥匙', envelope: '封装授权', response: '返回结果',
};
const results = {
  ok: '成功', cancelled: '已取消', invalid_format: '请求格式不符', forbidden: '权限不足',
  expired: '已过期', conflict: '存在办理中的申请或已有记录', rate_limited: '请求受限',
  unauthorized: '配对失效', upstream_auth: '后端账号需重新认证', vehicle_unavailable: '未匹配本车',
  upstream_unavailable: '云端暂不可用', unavailable: '暂不可用', archive_unavailable: '归档不可用',
  unsupported: '后端暂不支持，请检查版本', delivery_unknown: '结果待确认，请勿重复操作',
  bluetooth_signature: '云端签名校验异常，签发结果待确认',
  bluetooth_not_sent: '后端未能连接零跑云，钥匙申请未发出',
  bluetooth_address: '未取得车辆蓝牙地址', pairing_scope_required: '缺少钥匙申请权限',
  phone_binding_required: '未登记本机', account_unavailable: '后端登录不可用',
  phone_already_bound: '已有其他手机绑定', device_binding_unverified: '无法核实设备绑定',
  stale_state: '车况待刷新', pin_rejected: '操作密码验证未通过', pin_unset: '未设置操作密码',
  pin_locked: '操作密码已锁定', timeout: '请求超时', ha_auth: 'HA 登录需更新',
  studio_auth: '魔搭访问令牌需更新', invalid: '响应格式不兼容',
};
type Status = keyof typeof results;
type Row = Record<string, unknown>;
type Event = { at: number; label: string; detail: string; ms: number };
export type BackendReport = { message: string; fields: Record<string, string>; events: Event[] };
const row = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);
const known = <T extends object>(v: unknown, table: T): v is keyof T & string =>
  typeof v === 'string' && Object.prototype.hasOwnProperty.call(table, v);
const integer = (v: unknown, max: number, min = 0): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
const timestamp = (v: unknown): v is number => integer(v, 4_102_444_800_000, 1_000_000_000_000);
const iso = (v: unknown) => timestamp(v) ? new Date(v).toISOString() : 'unknown';
const bool = (v: unknown) => typeof v === 'boolean' ? String(v) : 'unknown';
function failed(code: Status): BackendReport {
  return { message: '未取得后端诊断，' + results[code] + '。仍可导出手机记录。',
    fields: { 'service.check': code }, events: [] };
}
function event(raw: unknown, history: boolean): Event | undefined {
  if (!row(raw) || !known(raw.kind, operations) || (history && raw.kind !== 'history') ||
      !known(raw.stage, stages) || !known(raw.result, results) || !timestamp(raw.at) ||
      !integer(raw.ms, 3_600_000) || !Array.isArray(raw.steps) || raw.steps.length > 8) return;
  const parts: string[] = [];
  let previous = 0;
  for (const item of [...raw.steps, raw]) {
    if (!row(item) || !known(item.stage, stages) || !integer(item.ms, raw.ms, previous)) return;
    parts.push(stages[item.stage] + ' ' + (item.ms - previous) + ' ms');
    previous = item.ms;
  }
  if (raw.kind === 'delivery' && raw.purpose === 'enroll' && (raw.route === 'center' || raw.route === 'gateway'))
    parts.push(raw.route === 'center' ? '车辆区域服务' : '零跑公共网关');
  if (raw.result === 'bluetooth_signature' && (raw.field === 'code' || raw.field === 'status' || raw.field === 'result'))
    parts.push('异常字段 ' + raw.field);
  const purpose = raw.purpose === 'continue' ? '续用' : raw.purpose === 'enroll' ? '开通' : '';
  return { at: raw.at, ms: raw.ms, label: operations[raw.kind] + (purpose && !history ? ' · ' + purpose : '') +
    ' · ' + results[raw.result], detail: parts.join(' → ') };
}

export function backendReport(raw: unknown, history: boolean): BackendReport {
  if (!row(raw) || raw.version !== 1 || raw.historyOnly !== history || !timestamp(raw.at) ||
      !known(raw.check, results) || !Array.isArray(raw.recent) || raw.recent.length > 17) return failed('invalid');
  const fields: Record<string, string> = { 'service.check': raw.check, 'service.at': iso(raw.at),
    'service.scope': history ? 'history' : 'full' };
  const events: Event[] = [];
  const notes: string[] = [raw.check === 'ok' ? history ? '记录服务已核验' : '本车授权已核验' : results[raw.check]];
  if (raw.check === 'ok' && !history && row(raw.polling)) {
    const p = raw.polling;
    fields['service.viewActive'] = bool(p.viewActive);
    fields['service.inFlight'] = bool(p.inFlight);
    fields['service.receivedAt'] = iso(p.receivedAt);
    fields['service.reportedAt'] = iso(p.reportedAt);
    fields['service.pollProblem'] = known(p.problem, results) ? p.problem : 'unknown';
    if (integer(p.intervalSeconds, 86400, 1)) {
      fields['service.intervalSeconds'] = String(p.intervalSeconds);
      notes.push('轮询间隔 ' + p.intervalSeconds + ' 秒');
    }
    if (timestamp(p.receivedAt) && timestamp(p.reportedAt) && p.receivedAt >= p.reportedAt) {
      const lag = Math.floor((p.receivedAt - p.reportedAt) / 1000);
      fields['service.reportLagSeconds'] = String(lag);
      notes.push('收到车况时距车辆上报 ' + lag + ' 秒');
    }
    if (known(p.problem, results) && p.problem !== 'ok') notes.push(results[p.problem]);
  }
  if (raw.check === 'ok' && !history) {
    fields['service.bluetooth.statusGranted'] = String(row(raw.bluetooth));
    if (!row(raw.bluetooth)) notes.push('本设备未获蓝牙资格查询权限');
  }
  if (raw.check === 'ok' && !history && row(raw.bluetooth)) {
    for (const key of ['controlGranted', 'keyGranted', 'installationRegistered', 'doorAllowed'])
      fields['service.bluetooth.' + key] = bool(raw.bluetooth[key]);
    if (raw.bluetooth.keyGranted === false) notes.push('未授予蓝牙钥匙申请权限');
    else if (raw.bluetooth.installationRegistered === false) notes.push('尚未登记本机');
    if (raw.bluetooth.doorAllowed === false) notes.push('缺少车门授权');
  }
  if (raw.check === 'ok' && row(raw.recording)) {
    const r = raw.recording;
    for (const key of ['enabled', 'collecting', 'archiveReady']) fields['service.recording.' + key] = bool(r[key]);
    fields['service.recording.lastSampleAt'] = iso(r.lastSampleAt);
    fields['service.recording.gaps'] = integer(r.gapCount, Number.MAX_SAFE_INTEGER) ? String(r.gapCount) : 'unknown';
    fields['service.recording.problem'] = r.problem === null ? 'none' : known(r.problem, results) ? r.problem : 'unknown';
    if (known(r.problem, results) && r.problem !== 'ok') notes.push(results[r.problem]);
    else if (typeof r.collecting === 'boolean') notes.push(r.collecting ? '正在采样' : '当前未采样');
    if (integer(r.gapCount, Number.MAX_SAFE_INTEGER, 1)) notes.push('记录中断 ' + r.gapCount + ' 次');
  }
  for (const item of raw.recent) {
    const e = event(item, history);
    if (!e) continue;
    events.push(e);
    fields['service.request.' + events.length] = iso(e.at) + ' · ' + e.label + ' · ' + e.ms + ' ms · ' + e.detail;
  }
  fields['service.requests'] = String(events.length);
  return { fields, events, message: notes.join('，') + '。' };
}

// Bound even native HTTP bridges which cannot interrupt an in-flight request.
// No normal session recovery, token mutation, retry, key or control side effects.
export async function readServiceReport(history: boolean, fetch: (signal: AbortSignal) => Promise<unknown>,
  timeout = 4_500): Promise<BackendReport> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const started = performance.now();
  let report: BackendReport;
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new Error()); }, timeout);
    });
    report = backendReport(await Promise.race([fetch(controller.signal), deadline]), history);
  } catch (error) {
    const code = row(error) ? error.code : undefined;
    report = failed(controller.signal.aborted ? 'timeout' :
      code === 'unknown_command' || code === 'not_found' ? 'unsupported' :
      known(code, results) && code !== 'ok' ? code : 'unavailable');
  } finally { clearTimeout(timer); }
  report.fields['service.roundTripMs'] = String(Math.max(0, Math.round(performance.now() - started)));
  report.fields['service.summary'] = report.message;
  return report;
}
