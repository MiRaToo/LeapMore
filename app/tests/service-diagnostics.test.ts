import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appKeyRuns, nativeKeyRuns, startKeyTrace } from '../src/data/keyDiagnostics.ts';
import { backendReport, readServiceReport } from '../src/data/backend/diagnostics.ts';
import { diagnosticCsv, diagnosticText } from '../src/data/modelDiagnostics.ts';

const at = 1_800_000_000_000;
const secret = 'token-private-TEST0000000000001-02:11:22:33:44:55';
const remote = { version: 1, at, historyOnly: false, check: 'ok', device: secret,
  polling: { intervalSeconds: 6, viewActive: true, receivedAt: at - 50, reportedAt: at - 12050, problem: secret },
  recording: { collecting: true, archiveReady: true, lastSampleAt: at, gapCount: 2, problem: secret },
  bluetooth: { installationRegistered: true, keyGranted: true, doorAllowed: false, reason: secret },
  recent: [{ kind: 'delivery', purpose: 'continue', at, ms: 1520, result: 'bluetooth_address',
    stage: 'configuration', steps: [{ stage: 'profile', ms: 200 }], comment: secret },
    { kind: 'history', at, ms: 25, result: 'ok', stage: 'response', steps: [] }] };

test('a pending phone key records only the known outcome field, never a backend value', () => {
  for (const field of ['result', 'status', 'code', secret]) {
    const entry = { ...remote.recent[0], stage: 'issue', purpose: 'enroll', field, result: 'bluetooth_signature' };
    const report = backendReport({ ...remote, recent: [entry] }, false);
    const text = diagnosticText(report.fields, []);
    assert.match(text, /签名校验异常.*待确认/);
    assert.equal(text.includes('异常字段 ' + field), field !== secret);
    assert.doesNotMatch(text, /token-private|TEST000|02:11/);
  }
});

test('phone enrollment reports only the two known service routes', () => {
  for (const [route, label] of [['center', '车辆区域服务'], ['gateway', '零跑公共网关'], [secret, '']]) {
    const entry = { ...remote.recent[0], purpose: 'enroll', stage: 'issue', result: 'delivery_unknown', route };
    const report = backendReport({ ...remote, recent: [entry] }, false);
    const text = diagnosticText(report.fields, []);
    assert.equal(text.includes('车辆区域服务'), label === '车辆区域服务');
    assert.equal(text.includes('零跑公共网关'), label === '零跑公共网关');
    assert.ok(!text.includes(secret));
  }
});

test('synced diagnostics show authorized timing, not server-provided strings or sensitive fields', () => {
  const report = backendReport(remote, false);
  assert.equal(report.fields['service.reportLagSeconds'], '12');
  assert.equal(report.events[0].detail, '核验车辆授权 200 ms → 获取蓝牙配置 1320 ms');
  assert.match(report.message, /6 秒.*车门授权/);
  for (const serialize of [diagnosticCsv, diagnosticText]) {
    const text = serialize(report.fields, []);
    assert.match(text, /续用.*未取得车辆蓝牙地址.*1520 ms/);
    assert.doesNotMatch(text, /token-private|TEST000|02:11|comment/);
  }
  const limited = backendReport({ ...remote, historyOnly: true }, true);
  assert.equal(limited.events.length, 1);
  assert.equal(limited.fields['service.recording.gaps'], '2');
  assert.doesNotMatch(JSON.stringify(limited), /bluetooth|viewActive|polling|车门|钥匙|token-private/);
  assert.equal(backendReport(remote, true).fields['service.check'], 'invalid');
  const missing = backendReport({ ...remote, bluetooth: undefined }, false);
  assert.match(missing.message, /未获蓝牙资格查询权限/);
  assert.equal(missing.fields['service.bluetooth.statusGranted'], 'false');
});

test('bad, unsupported and stalled diagnostic requests keep export available, expire and never retry', async () => {
  const raw = remote.recent[0];
  for (const patch of [{ kind: secret }, { kind: '__proto__' }, { stage: 'toString' }, { result: secret },
    { steps: [{ stage: 'profile', ms: 1800 }] }, { ms: NaN }, { ms: -1 }, { at: Infinity }]) {
    const report = backendReport({ ...remote, recent: [{ ...raw, ...patch }] }, false);
    assert.equal(report.events.length, 0);
  }
  for (const code of ['not_found', 'unknown_command', 'unsupported', 'unauthorized', secret]) {
    const result = await readServiceReport(false, async () => { throw { code, message: secret }; });
    assert.equal(result.fields['service.check'], code === secret ? 'unavailable' : code === 'unauthorized' ? code : 'unsupported');
    assert.ok(!JSON.stringify(result).includes(secret));
  }
  let calls = 0, stopped = false;
  const result = await readServiceReport(false, signal => {
    calls++;
    signal.addEventListener('abort', () => { stopped = true; });
    return new Promise(() => {});
  }, 12);
  assert.equal(calls, 1);
  assert.ok(stopped);
  assert.equal(result.fields['service.check'], 'timeout');
  assert.match(result.fields['service.summary'], /请求超时/);
});

test('Android and iOS native trace labels and numbers are selected from a closed vocabulary', () => {
  const trace = { at, automatic: true, vin: secret, events: [{ step: 'SCAN', ms: 0, value: secret },
    { step: 'FOUND', ms: 1, id: secret }, { step: '无法连接车辆蓝牙。', code: 7, ms: 123 },
    { step: secret, ms: 124 }, { step: 'LINK_LOST', ms: 200, code: 133, error: secret },
    { step: 'READY', ms: 100 }, { step: 'toString', ms: 201 }] };
  const runs = nativeKeyRuns([null, { ...trace, at: Infinity }, trace]);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].events.length, 4);
  assert.match(JSON.stringify(runs), /自动连接.*开始扫描.*系统错误码 7.*系统错误码 133/);
  assert.ok(!JSON.stringify(runs).includes(secret));
  assert.equal(nativeKeyRuns(Array(10).fill(trace)).length, 6);
});

test('local App attempts are isolated by current account and vehicle with bounded per-purpose history', () => {
  const trace = startKeyTrace('backend:test:' + secret, secret, 'continue');
  trace('approval');
  trace('failed', { code: 'binding_mismatch', detail: secret });
  trace('pending');
  for (let i = 0; i < 9; i++) startKeyTrace('backend:test:' + secret, secret, 'connect')('permission');
  const rows = appKeyRuns('backend:test:' + secret, secret);
  assert.equal(rows.length, 4);
  assert.match(JSON.stringify(rows), /续用.*请求后端授权.*不匹配/);
  assert.doesNotMatch(JSON.stringify(rows), /已保存|token-private/);
  assert.deepEqual(appKeyRuns('other', secret), []);
  assert.deepEqual(appKeyRuns('backend:test:' + secret, 'other'), []);
  startKeyTrace('other', secret, 'enroll')('failed', { code: secret });
  assert.deepEqual(appKeyRuns('backend:test:' + secret, secret), []);
  assert.ok(!JSON.stringify(appKeyRuns('other', secret)).includes(secret));
});

test('Bluetooth recovery logs distinguish vehicle codes and discard arbitrary payloads', () => {
  const events = ['AUTH_RETRY', 'RECONNECT_AUTH', 'RECONNECT_FALLBACK', 'CONFIG_PENDING', 'AREA_EVENT',
    '车端拒绝码', '车端暂未响应，准备重试认证', '收到车辆区域事件', secret].map((step, ms) => ({ step, ms, code: 17, token: secret }));
  const runs = nativeKeyRuns([{ at, automatic: false, events }]);
  assert.equal(runs[0].events.length, 8);
  assert.match(runs[0].events[0].label, /车端错误码 17/);
  assert.ok(!JSON.stringify(runs).includes(secret));
});
