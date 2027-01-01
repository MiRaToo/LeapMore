// Run against the local Vite dev server in an isolated Chromium profile. This fixture never needs a real credential.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import { strToU8, zipSync } from 'fflate';
import { browser, wait } from './cdp.mjs';
import { autoSwitch, checked, phoneSwitch, sourceIs, supplementSwitch, syncSwitch } from './record-sources.mjs';

const app = process.env.LEAPMORE_DEMO_ORIGIN ?? 'http://127.0.0.1:5175/';
assert.ok(['localhost', '127.0.0.1'].includes(new URL(app).hostname));
const cars = [1, 2].map(n => ({
  id: 'test-ref-' + n, vin: 'LFA0000000000000' + n, nickname: '模拟车辆' + n, model: 'C10',
  year: 2026, carType: 'C10', source: 'live', shared: true, grants: { control: true, mileage: true, location: true },
  commandRights: ['110', '120', '130', '161', '170', '171', '180', '230', '320', '360', '361'],
}));
const [first, car] = cars;
const deviceToken = 'fixture-device-token-no-user-secrets';
const haToken = 'fixture-local-ha-token';
const code = 'FA0102030405';
const inlinePicture = 'data:image/png;base64,' + readFileSync(new URL('../../icons/brand/leaplink-icon-simple.png', import.meta.url)).toString('base64');
const updatesOnly = process.argv.includes('--updates-only');
let installed = '0.4.9';
const calls = [];
const errors = [];
const receipts = new Set();
let deviceId;
let down = false, interrupted = false, authError = '', locked = true, stale = false, reduced = false;
let historyGrant = '';
let historyFault = '';
let legacyHistory = false;
let mediaMode = '', parkingEmpty = false;
// Keep all synthetic sessions, the daily aggregate and the browser on the
// same Shanghai date even when the suite happens to run just after midnight.
const start = Date.now();
const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(start);
const shift = Date.parse(today + 'T12:00:00+08:00') - start;
const fixtureNow = () => Date.now() + shift;
const state = () => ({
  vehicleId: car.id, reportedAt: fixtureNow() - (stale ? 7_200_000 : 0), receivedAt: fixtureNow(), updatedAt: fixtureNow(),
  controlAllowed: !reduced, locationAllowed: !reduced, mileageAllowed: !reduced,
  freshness: stale ? 'stale' : 'fresh', soc: 73, rangeKm: 302, rangeReadings: { ev: 302, live: 302 }, fuelPercent: null,
  fuelRangeKm: null, locked, trunkOpen: false, windowOpen: false, sunshadeOpen: false, insideTempC: 25, outsideTempC: 26,
  tirePressureKpa: [235, 235, 235, 235], charging: 'charging', chargeType: 'ac', chargingPowerKw: 5.6, healthCharging: false,
  climateOn: false, gear: 0, stationaryGear: true,
  isDriving: false, parked: true, speedKmh: 0, odometer: 3000,
});
const at = Math.floor(fixtureNow() / 1000);
const monday = Date.parse(today) - (new Date(today).getUTCDay() + 6) % 7 * 86_400_000;
const priorMonday = new Date(monday - 7 * 86_400_000).toISOString().slice(0, 10);
const weeklyParts = { drive: 12, climate: 5, other: 3 };
const scope = { protocol_version: 1, source_id: 'mock-source', dataset_id: 'mock-data', vehicle_id: 'archive-ref' };
const error = code => ({ error: { code } });
let holdRefresh = false, releaseRefresh;
let holdPoll = false, releasePoll, frozenReport;
let feedback;
async function response(kind, op, input, token) {
  const reply = fake(kind, op, input, token);
  if (op === 'state' && input.view_id && reply.result) {
    if (holdPoll && !input.refresh) {
      holdPoll = false;
      frozenReport = reply.result.reportedAt;
      await new Promise(resolve => { releasePoll = resolve; });
    } else if (frozenReport) reply.result.reportedAt = frozenReport;
  }
  if (op === 'control/status' && feedback?.id === input.request_id && feedback.path === 'receipt') {
    await feedback.gate.promise;
  }
  if (op === 'vehicles' && holdRefresh) {
    holdRefresh = false;
    // A genuine list change would normally cause the refreshed authorization to be saved.
    const vehicles = reply.result.map(vehicle => ({ ...vehicle, nickname: '迟到更新' }));
    await new Promise(resolve => { releaseRefresh = resolve; });
    return { result: vehicles };
  }
  return reply;
}
function fake(kind, op, input, token) {
  calls.push({ kind, op, ref: input.vehicle_ref, refresh: input.refresh, request: input.request_id, purpose: input.purpose,
    view: input.view_id, end: input.end_view, at: performance.now() });
  if (down) return error('unavailable');
  if (op === 'pair') {
    assert.equal(token, '');
    if (input.code !== code) return error('unauthorized');
    assert.match(input.device_id, /^[a-f0-9-]{36}$/);
    assert.equal(input.purpose, historyGrant ? 'history' : undefined);
    deviceId = input.device_id;
    return { result: { instance_id: 'mock-' + kind, device_id: deviceId, protocol_version: 1, token: deviceToken } };
  }
  assert.equal(token, deviceToken);
  if (op === 'devices/revoke') {
    assert.equal(input.device_id, deviceId);
    return { result: { revoked: true } };
  }
  if (authError) return error(authError);
  if (op === 'info') return { result: { instance_id: 'mock-' + kind, protocol_version: 1,
    ...(updatesOnly && installed && { backend_version: installed, deployment: kind === 'ha' ? 'ha' : historyGrant ? 'studio' : 'docker',
      managed_updates: kind === 'server' && !!historyGrant }) } };
  if (op === 'vehicles') return { result: historyGrant && historyGrant !== 'overprivileged' ?
    (historyGrant === 'different-vin' ? [first] : cars).map(item => ({ ...item, grants: { control: false, mileage: true, location: false } })) : cars };
  if (historyGrant) {
    assert.ok(op.startsWith('history/'), 'A records-only device must never receive a vehicle or control request');
    assert.equal(input.omit_location, true, 'Missing omit_location on ' + op);
    if (legacyHistory) assert.equal(op, 'history/v1/info', 'Do not download location data from an old backend');
  }
  assert.equal(input.vehicle_ref, car.id);
  if (historyFault && op === 'history/trips/list') return error(historyFault);
  if (op === 'state' && input.end_view) {
    assert.deepEqual(Object.keys(input).sort(), ['end_view', 'vehicle_ref']);
    return { result: { ended: true } };
  }
  if (op === 'state' && feedback?.id) {
    // Only a real foreground state read can see the newer report. Independent
    // command polls continue to see the old parked frame in this race.
    if (feedback.publish && input.view_id || feedback.wakesAt && performance.now() >= feedback.wakesAt) {
      stale = false;
      locked = false;
      feedback.firstReport ??= performance.now();
    } else return { result: feedback.before };
  }
  if (op.startsWith('media/') && car.backendAccess?.media === false) return error('forbidden');
  if (op === 'plans/charge' || op === 'control/charge-plan') {
    assert.ok(car.commandRights.includes('190') && !reduced, 'No plan request without 190 and control');
  }
  const vin = car.vin;
  if (input.vin) assert.equal(input.vin, vin);
  if (op === 'control/submit') {
    assert.equal(input.pin, '0000');
    assert.equal(input.vin, car.vin);
    assert.equal(input.command?.kind, 'lock');
    assert.ok(input.expires_at > fixtureNow() && input.expires_at <= fixtureNow() + 90_000);
    assert.match(input.request_id, /^[a-f0-9-]{36}$/);
    assert.equal(receipts.has(input.request_id), false);
    receipts.add(input.request_id);
    const before = state();
    if (feedback) {
      assert.equal(input.command.locked, false);
      assert.equal(before.locked, true);
      assert.equal(feedback.id, undefined, 'a pending unlock must never be submitted twice');
      Object.assign(feedback, { id: input.request_id, before });
      if (feedback.path === 'wake') feedback.wakesAt = performance.now() + 9_700;
    } else locked = input.command.locked;
    if (interrupted) return error('delivery_unknown');
    return { result: { vehicleId: car.id, vin, carType: 'C10', before, sentAt: fixtureNow(), planPatch: null,
      plan: {}, commandId: 110, msgId: input.request_id, regionalResult: false,
      ...(feedback?.path === 'wake' ? { sendType: '0' } : {}) } };
  }
  if (op === 'control/status') {
    assert.ok(receipts.has(input.request_id));
    if (feedback?.id === input.request_id && feedback.path !== 'receipt') return { result: 'pending' };
    return { result: 'confirmed' };
  }
  if (op === 'control/verify') {
    assert.equal(input.vin, vin);
    if (input.pin === '0000') return { result: { verified: true } };
    return error(input.pin === '1111' ? 'pin_locked' : input.pin === '2222' ? 'pin_unset' : 'pin_rejected');
  }
  if (op === 'media/packages' && mediaMode === 'model') {
    const zip = files => Buffer.from(zipSync(files)).toString('base64');
    return { result: {
      h5: zip({ 'index.js': strToU8('window.newInit = () => { window.onFirstFrame(); window.onFullCarLoaded(); };') }),
      src: zip({ 'C10_2026/C10_2026_full_car.fbx': new Uint8Array([42]) }),
      modelParam: { carType: 'C10', year: 2026 },
    } };
  }
  if (op === 'media/packages') return mediaMode === 'ready'
    ? { result: { h5: 'AQID', src: 'BAUG', modelParam: { carType: 'C10' } } } : error(mediaMode || 'no_model');
  const replies = {
    state: state(),
    capabilities: [{ key: 'lock', label: '车门锁', status: 'available' },
      { key: 'windows', label: '车窗', status: 'available' },
      { key: 'charge', label: '预约充电', status: car.commandRights.includes('190') ? 'available' : 'unavailable' },
      { key: 'healthCharging', label: '健康充电', status: car.commandRights.includes('480') ? 'available' : 'unavailable' }],
    'diagnostics/read_identity': { identity: input.identity ?? 'login', region: 'default', matches: true },
    'media/manifest': mediaMode ? { data: { modelType: 3 }, picture: { urls: [inlinePicture] } } :
      { data: { modelType: 1 }, picture: { urls: [] } },
    'media/pictures': mediaMode === 'external' ? ['https://example.invalid/private'] : [inlinePicture],
    'media/parking': parkingEmpty ? { url: null, uploadTime: null } : { url: inlinePicture, uploadTime: fixtureNow() },
    'control/charge-plan': true,
    'bluetooth/status': { enrollment: 'unsupported', reason: 'device_binding_unverified' },
    'plans/charge': { percent: 80, beginTime: '07:00', endTime: '08:00', enabled: false, days: [] },
    'plans/preheat': [], 'plans/preparation': [],
    'history/v1/info': { ...scope, ready: true, ...(!legacyHistory && { supports_omit_location: true }) },
    'history/v1/vehicles': { ...scope, vehicles: [{ vehicle_id: scope.vehicle_id, vin }] },
    'history/v1/bootstrap': { ...scope, items: [], has_more: false, cursor: 'c1' },
    'history/v1/pull': { ...scope, changes: [], has_more: false, next_cursor: 'c2' },
    'history/trips/list': { vin, trips: [{ id: 't1', started_at: at - 2400, ended_at: at - 700, distance_km: 47.6, point_count: 2,
      start_range_km: 300, end_range_km: 244, start_range_basis: 'live', end_range_basis: 'live',
      duration_min: 28, start_soc: 95, end_soc: 72, energy_kwh: 8.3 }] },
    'history/trips/track': { vin, points: [] },
    'history/charging/history': { vin, sessions: [{ id: 'c1', started_at: at - 6300, ended_at: at - 3800, charge_type: 'ac', kwh: 18.6 }] },
    'history/energy/daily': { vin, days: [{ day: today, km: 47.6, kwh: 8.3 }] },
    'statistics/energy': [{ day: priorMonday, km: 22.3, kwh: 4.3 }, { day: today, km: 47.6, kwh: 8.3 }],
    'statistics/lifetime': 67.5, 'statistics/fuel': 6.8, 'statistics/composition': { drive: 6, climate: 2, other: 0.3 },
    'statistics/mileage-days': [{ day: today, km: 47.6 }],
    'statistics/mileage-summary': { deliveryDays: 71, totalKm: 3000, totalEnergy: 411.3, lifetimeFrom: null, monthKm: 132.4, daily: [] },
    'statistics/rank': { rank: '48%', efficiency: 17.4 }, 'statistics/charges': [],
    'statistics/weekly': { from: input.from, through: input.through, parts: weeklyParts },
  };
  return Object.hasOwn(replies, op) ? { result: replies[op] } : error('unsupported');
}

const server = createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', new URL(app).origin);
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Content-Type', 'application/json');
  if (req.method === 'OPTIONS') return res.end();
  try {
    if (req.url === '/api/states') {
      assert.equal(req.headers.authorization, 'Bearer ' + haToken);
      return res.end('[]');
    }
    assert.equal(req.method, 'POST');
    assert.ok(req.url.startsWith('/api/v1/'));
    let body = '';
    for await (const chunk of req) body += chunk;
    const result = await response('server', req.url.slice(8), JSON.parse(body), req.headers.authorization?.slice(7) ?? '');
    res.end(JSON.stringify(result));
  } catch (err) { errors.push(err); res.end(JSON.stringify(error('invalid_format'))); }
});
const socket = new WebSocketServer({ server, path: '/api/websocket' });
socket.on('connection', ws => {
  ws.send(JSON.stringify({ type: 'auth_required' }));
  ws.on('message', async input => {
    try {
      const msg = JSON.parse(input);
      if (msg.type === 'auth') {
        assert.equal(msg.access_token, haToken);
        return ws.send(JSON.stringify({ type: 'auth_ok' }));
      }
      const prefix = 'leapmotor/app/v1/';
      const reply = msg.type.startsWith(prefix) ? await response('ha', msg.type.slice(prefix.length), msg.params, msg.device_token) : error('unknown_command');
      ws.send(JSON.stringify({ id: msg.id, type: 'result', success: !reply.error, ...reply }));
    } catch (err) { errors.push(err); ws.close(); }
  });
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const url = 'http://127.0.0.1:' + server.address().port;

const b = await browser('about:blank', 360, 780);
const has = text => 'document.body.innerText.includes(' + JSON.stringify(text) + ')';
const exists = selector => '!!document.querySelector(' + JSON.stringify(selector) + ')';
const refreshButton = 'button[aria-label="刷新车况"]';
const lockCommand = '.hero-actions button[aria-label*="车门"]';
const count = op => calls.filter(call => call.op === op).length;
const downloads = () => calls.filter(c => c.op.startsWith('history/') && c.op !== 'history/v1/info').length;
async function until(test, label = String(test), timeout = 7000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (errors.length) throw errors[0];
    if (b.errors.length) throw new Error(b.errors[0]);
    if (typeof test === 'function' ? await test() : await b.run(test)) return;
    await wait(70);
  }
  throw new Error(label + ' timed out, page: ' + (await b.run('document.body.innerText')).slice(0, 410) + ', requests: ' + calls.slice(-10).map(c => c.op));
}
async function enter(selector, value) {
  await until(exists(selector));
  await b.run(`(() => {
    const input = document.querySelector(${JSON.stringify(selector)});
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', {bubbles:true}));
  })()`);
}
async function press(text) {
  const find = `[...document.querySelectorAll('button,a')].find(b => b.textContent.trim() === ${JSON.stringify(text)} && !b.disabled && b.getClientRects().length)`;
  await until('!!' + find, 'button ' + text);
  await b.run(find + '.click()');
}
async function goto(path) {
  await b.run('location.hash=' + JSON.stringify('#' + path));
  await until('location.hash===' + JSON.stringify('#' + path));
  await wait(140);
}
const latestView = () => calls.findLast(row => row.op === 'state' && row.view);
const connectionIs = label => 'document.querySelector(".connection-status")?.textContent === ' + JSON.stringify(label);
async function checkBackendUpdates(kind, recordsOnly) {
  const manual = '[aria-label="检查后端更新"]:enabled';
  await goto('/mine');
  await until(has('后端有新版本'));
  const studio = kind === 'server' && recordsOnly;
  const tutorial = '[aria-label="魔搭空间更新教程"]';
  if (studio) {
    await b.click('[aria-label="后端有新版本，查看魔搭空间更新教程"]');
    await until(exists('dialog[open] .studio-guide'));
    if (process.env.LEAPMORE_SCREENSHOT_DIR) {
      await wait(350);
      const shot = await b.send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(process.env.LEAPMORE_SCREENSHOT_DIR, 'app.png'), Buffer.from(shot.data, 'base64'));
    }
    await b.click('.studio-guide details:nth-of-type(2) summary');
    await until(has('leapmore-source.zip'));
    assert.equal(await b.run("document.querySelector('.studio-guide-sheet').scrollWidth <= document.querySelector('.studio-guide-sheet').clientWidth"), true);
    await b.click('.studio-guide-sheet [aria-label="关闭"]');
    await until('!document.querySelector("dialog[open]")');
  }
  await b.click('a[href="#/backend"]');
  await until(has('可更新至 v0.4.10'));
  assert.equal(await b.run(exists(tutorial)), studio);
  if (studio) {
    await b.click(tutorial);
    await until(exists('dialog[open] .studio-guide'));
    await b.click('.studio-guide details:last-of-type summary');
    await until(has('LEAPMORE_UPDATE_ROLLBACK'));
    await b.click('.studio-guide-sheet [aria-label="关闭"]');
    await until('!document.querySelector("dialog[open]")');
  }
  assert.ok(await b.run(has(kind === 'ha' ? '保留原集成' : recordsOnly ? '点击「准备更新」' : '挂载原数据卷')));
  assert.equal(await b.run('document.documentElement.scrollWidth <= innerWidth'), true);
  assert.equal(await b.run('window.backendFeedChecks'), 1, 'reuse the check between pages');
  installed = '0.4.10';
  await b.click(manual);
  await until(has('暂无更新'));
  installed = '';
  await b.click(manual);
  await until(has('后端未提供可识别的版本号'));
  assert.equal(await b.run('window.backendFeedChecks'), 2, 'legacy version cannot be compared');
  installed = '0.4.9';
  await goto('/mine');
  assert.equal(await b.run(has('后端有新版本')), false);
  if (!recordsOnly && kind === 'server') {
    await goto('/mine/about');
    await until(exists('[aria-label="打开时提醒新版本"][aria-checked=true]'));
    await b.click('[aria-label="打开时提醒新版本"]');
    await until(exists('[aria-label="打开时提醒新版本"][aria-checked=false]'));
    await goto('/backend');
    await b.click(manual);
    await until(has('可更新至 v0.4.10'));
    await goto('/mine');
    assert.equal(await b.run(has('后端有新版本')), false, 'manual checks work while notifications are off');
  }
  await b.navigate('about:blank');
  console.log('PASS', kind, recordsOnly ? 'records' : 'full', 'backend update notice, shared check, manual recheck, legacy');
}
async function checkConnection(kind) {
  await goto('/mine');
  await until(has((kind === 'ha' ? 'Home Assistant' : '个人后端') + ' · 已连接'));
  assert.equal(await b.run(has('断开这部手机')), false);
  await b.click('a[href="#/backend"]');
  await until(connectionIs('已连接'));
  const data = await b.run('document.querySelector(".connection-data").innerText');
  assert.ok(data.includes(new URL(url).host) && data.includes(car.nickname));
  assert.ok(data.includes('••••' + deviceId.slice(-6)) && !data.includes(deviceId));
  assert.ok(await b.run(exists('.connection-actions [aria-label^="打开后端管理台"]')));
  assert.equal(await b.run(exists('.backend-recording, .connection-actions a[href="#/vehicle-access"], .connection-actions a[href="#/states"]')), false);
  assert.deepEqual(await b.run('[...document.querySelectorAll(".connection-times dt")].map(n=>n.textContent)'), ['车辆上报', '后端接收']);
  const times = await b.run('[...document.querySelectorAll(".connection-times dd time")].map(n=>n.textContent)');
  assert.equal(times.length, 2);
  for (const time of times) assert.match(time, /\d{2}:\d{2}:\d{2}$/);
  assert.notEqual(times[0], times[1], 'backend time does not overwrite the vehicle clock');
  await b.click('[data-page-back]');
  await until('location.hash==="#/mine"');
  await goto('/home');
}
async function checkVehicleAccess(kind) {
  await goto('/vehicle-manage');
  await until(has('当前车辆设置'));
  assert.equal(await b.run('document.querySelectorAll(".vcard").length'), 2);
  assert.equal(await b.run(exists('.vehicle-grants, .shared-grants')), false);
  await b.click('a[href="#/vehicle-access"]');
  await until(exists('.capability-fold'));
  assert.equal(await b.run('document.querySelector(".capability-fold").open'), false);
  assert.match(await b.run('document.querySelector(".capability-fold summary").innerText'), /3 项/);
  assert.ok(await b.run(has('不可用')));
  await b.click('.capability-fold summary');
  await until(exists('.capability-fold[open]'));
  assert.ok(await b.run(has('车门锁')));
  await b.click('[data-page-back]');
  await until('location.hash==="#/vehicle-manage"');
  await goto('/home');
  console.log('PASS', kind, 'device suffix, independent clocks, account and vehicle origins, authorization summary and available capabilities');
}
async function checkActiveView(kind) {
  await until(() => latestView(), 'foreground app registered an active view');
  const entry = latestView();
  assert.match(entry.view, /^[a-f0-9-]{36}$/);
  await until(() => latestView() !== entry, 'automatic foreground state read', 8_500);
  const renewal = latestView();
  const elapsed = Math.round(renewal.at - entry.at);
  assert.equal(renewal.view, entry.view, 'reuse the same view on ordinary refresh');
  assert.equal(renewal.refresh, false, 'the host scheduler owns the cloud poll');
  assert.ok(elapsed >= 5_500 && elapsed < 8_500, 'expected a six-second foreground read, got ' + elapsed + ' ms');
  const gaps = [elapsed];
  let previous = renewal;
  for (const route of ['/climate', '/records', '/mine']) {
    await goto(route);
    if (route === '/records') await until(has('47.6'));
    await until(() => latestView() !== previous, 'foreground state on ' + route, 8_500);
    const current = latestView();
    assert.equal(current.view, entry.view, 'route change must keep the foreground view');
    assert.equal(current.refresh, false, 'route change must not force a separate upstream read');
    const gap = Math.round(current.at - previous.at);
    assert.ok(gap >= 5_500 && gap < 8_500, route + ' renewal took ' + gap + ' ms');
    gaps.push(gap);
    previous = current;
  }
  assert.equal(calls.some(c => c.end === entry.view), false, 'navigation must not release the view');
  const hide = `Object.defineProperties(document, {
    visibilityState: { configurable: true, value: 'hidden' }, hidden: { configurable: true, value: true }
  }); document.dispatchEvent(new Event('visibilitychange', {bubbles:true}));`;
  await b.run(hide);
  await until(() => calls.some(c => c.end === entry.view), 'background releases the foreground view');
  await wait(6_400);
  assert.equal(latestView(), previous, 'the background app must not renew');
  assert.equal(calls.filter(c => c.end === entry.view).length, 1);
  holdPoll = true;
  await b.run(`delete document.visibilityState; delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange', {bubbles:true}));`);
  await until(() => latestView()?.view !== entry.view, 'resume immediately from settings', 3_000);
  const resumed = latestView();
  await goto('/home');
  assert.equal(latestView(), resumed, 'returning home must not start a second poll');
  await until(() => !!releasePoll, 'hold a normal poll across the tap');
  assert.equal(resumed.refresh, false);
  assert.ok(await b.run(exists(refreshButton + ':enabled')));
  const manualStart = calls.length;
  await b.run(`(() => { const button = document.querySelector(${JSON.stringify(refreshButton)}); button.click(); button.click(); })()`);
  await until(exists(refreshButton + '[aria-busy=true]:disabled'));
  await wait(1050);
  assert.equal(latestView(), resumed, 'finish an existing request before starting explicit refresh');
  releasePoll();
  releasePoll = undefined;
  await until(() => latestView() !== resumed, 'explicit refresh after regular poll');
  await until(exists(refreshButton + '[aria-busy=false]:not(:disabled)'));
  const reads = calls.slice(manualStart).filter(c => c.op === 'state');
  assert.equal(reads.length, 1);
  assert.equal(reads[0].view, resumed.view);
  assert.equal(reads[0].refresh, true);
  await checkConnection(kind);
  await b.click(refreshButton);
  await until(has('后端已查询，车辆暂无新上报'));
  frozenReport = undefined;
  console.log('PASS', kind, 'manual tap during automatic poll, deduplication, forced read, unchanged vehicle report and separate seconds');
  assert.equal(count('control/submit'), 0);
  console.log('PASS', kind, 'foreground home, climate, records, settings (ms)', gaps.join(', '), 'background and resume');
}
async function checkUnlock(kind, path) {
  const receipt = path === 'receipt';
  const submissions = count('control/submit');
  const gate = Promise.withResolvers();
  feedback = { path, gate };
  try {
    await b.click(lockCommand);
    if (receipt) await enter('[aria-label="零跑操作密码"]', '0000');
    await press('确认发送');
    await until(() => feedback.id && calls.some(c => c.op === 'control/status' && c.request === feedback.id), 'first status request');
    const sent = calls.findLast(c => c.op === 'control/submit').at;
    await until('/云端已受理|等待车辆确认/.test(document.querySelector(".cmd-status")?.textContent)', 'accepted and still pending');
    assert.match(await b.run('document.querySelector(".lock-state")?.textContent'), /车门已锁/);
    assert.equal(await b.run(has('已解锁')), false, 'acceptance alone must never unlock the UI');
    let available;
    if (receipt) {
      available = performance.now();
      gate.resolve();
    } else if (path === 'wake') {
      assert.equal(feedback.before.freshness, 'stale');
      await until(has('车门指令已发送，车辆待确认'), 'background after closing lock panel', 8_000);
      assert.equal(await b.run(has('已解锁')), false);
      assert.equal(count('control/submit'), submissions + 1);
      await until(() => !!feedback.firstReport, 'read back the new frame without a page gesture', 6_500);
      assert.ok(feedback.firstReport - feedback.wakesAt < 2_200, 'new lock state should not wait for the old 15-second tick');
      available = feedback.firstReport;
    } else {
      assert.equal(feedback.before.freshness, 'stale');
      const prior = latestView();
      await b.run('window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }))');
      await until(() => calls.some(c => c.end === prior.view), 'background releases the active view');
      feedback.publish = true;
      await b.run('window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }))');
      await until(() => latestView()?.view !== prior.view, 'resume fetches a new report');
      available = latestView().at;
    }
    await until(has(receipt ? '已解锁 · 车端已确认' : '已解锁 · 车况已更新'), path + ' unlock feedback', 1_800);
    const seen = performance.now();
    await until(has('车门未锁'));
    await until('!document.querySelector("dialog[open]")');
    assert.equal(count('control/submit'), submissions + 1);
    assert.equal(await b.run(`Object.entries(localStorage).some(([key, data]) =>
      key.startsWith('leapmore.backend.pending.') && data.includes(${JSON.stringify(feedback.id)}))`), false,
      'already confirmed requests must not be recovered on restart');
    console.log('PASS', kind, path + ' first, single unlock, submit to UI ' + Math.round(seen - sent) +
      ' ms, evidence to UI ' + Math.round(seen - available) + ' ms');
    locked = false;
  } finally {
    gate.resolve();
    feedback = undefined;
  }
}
async function probeClient() {
  mediaMode = 'ready';
  const plansAllowed = car.commandRights.includes('190');
  const probe = expression => b.run(`(async () => {
    const { BackendVehicleClient } = await import('/src/data/backend/client.ts');
    const { loadBackend } = await import('/src/data/ha/backend.ts');
    const client = new BackendVehicleClient(await loadBackend());
    const signal = new AbortController().signal, id = '${car.id}', vin = '${car.vin}', day = '${today}';
    ${expression}
  })()`);
  assert.deepEqual(await probe(`
    const plans = await client.getChargingConfig(id).catch(error => ({percent: /未授权/.test(error.message) ? 'denied' : 'failed'}));
    const model = await client.get3DPackages(id);
    await client.verifyOperationPin(id, vin, '0000', signal);
    return [plans.percent, await client.getPreparationSchedules(id), await client.getPreheatSchedules(id),
      await client.confirmChargePlan(id, {limit:80}, {}).catch(error => /未授权/.test(error.message) ? 'denied' : 'failed'),
      (await client.getPictureManifest(id)).urls.length,
      (await client.getCarPictures(id)).length, (await client.get3DInfo(id)).modelType, model.h5.byteLength, model.src.byteLength,
      (await client.getMileageDays(id, day, day, signal))[0].km, await client.getLifetimeEnergy(id, Date.now()-1000, signal),
      (await client.getEnergyComposition(id, day, day)).drive, await client.getWeeklyEnergy(id, day, day),
      await client.getFuelAverage(id), (await client.getEnergyRank(id)).rank, await client.getCharges(id, signal, false),
      (await client.bluetoothStatus(id, signal)).enrollment];
  `), [plansAllowed ? 80 : 'denied', [], [], plansAllowed ? true : 'denied', 1, 1, 3, 3, 3, 47.6, 67.5, 6,
      { from: today, through: today, parts: weeklyParts }, 6.8, '48%', [], 'unsupported']);
  const denied = await probe(`
    return Promise.all(['1111','2222','3333'].map(pin => client.verifyOperationPin(id, vin, pin, signal).then(() => '', error => error.message)));
  `);
  assert.match(denied[0], /锁定/);
  assert.match(denied[1], /设置/);
  assert.match(denied[2], /错误/);
  for (const [variant, expected] of [['picture_only', 'CarPictureOnly'], ['no_model', 'CarModelNotProvided']]) {
    mediaMode = variant;
    assert.equal(await probe("return client.get3DPackages(id).then(() => '', e => e.constructor.name)"), expected);
  }
  mediaMode = 'external';
  assert.equal(await probe('return client.getCarPictures(id).then(() => false, () => true)'), true);
  mediaMode = '';
  const before = count('media/parking');
  assert.equal(car.backendAccess, undefined);
  await press('照片');
  await until(has('未获取媒体权限信息'));
  assert.equal(await b.run(exists('.parking-view img')), false);
  assert.equal(count('media/parking'), before);
  await b.click('.parking-photo-sheet [aria-label="关闭"]');
  await until('!document.querySelector("dialog[open]")');
  car.backendAccess = { media:true, historyOnly:false, control:true, bluetoothStatus:true };
  await goto('/vehicle-access');
  await press('刷新授权');
  await until(has('授权已刷新'));
  await goto('/home');
  await press('照片');
  await until('document.querySelector(".parking-view img")?.naturalWidth > 0');
  assert.equal(count('media/parking'), before + 1);
  await b.click('.parking-photo-sheet [aria-label="关闭"]');
  await until('!document.querySelector("dialog[open]")');
}
async function checkRecordRecovery(kind, recordsOnly = false) {
  const pairs = count('pair'), submissions = count('control/submit');
  await goto('/records');
  await until(has('47.6'));
  const button = 'button[aria-label="刷新记录"]:not([disabled])';
  await until(exists(button));
  historyFault = 'vehicle_unavailable';
  await b.click(button);
  await until(has('暂时无法匹配当前车辆'));
  assert.equal(await b.run(has('后端记录授权已失效')), false);
  assert.equal(await b.run(has('47.6')), false, 'blocked backend rows must not remain visible');
  const settings = recordsOnly ? '/backend?use=records' : '/backend';
  assert.ok(await b.run(exists('.records-page a[href="#' + settings + '"]')));
  await press('重新核验');
  await until(has('核验未通过'));
  assert.equal(await b.run(has('47.6')), false);
  historyFault = '';
  const start = calls.length;
  await press('重新核验');
  await until(has('47.6'));
  assert.equal(await b.run(has('重新核验')), false);
  for (const op of ['vehicles', 'history/v1/vehicles', 'history/trips/list', 'history/charging/history']) {
    assert.ok(calls.slice(start).some(c => c.op === op), 'recovery must check ' + op);
  }
  assert.equal(count('pair'), pairs);
  assert.equal(count('control/submit'), submissions);
  console.log('PASS', kind, recordsOnly ? 'records-only' : 'full', 'vehicle mismatch hidden, retry denied, explicit recovery without pairing');
  await until(exists(button));
  historyFault = 'vehicle_unavailable';
  await b.click(button);
  await until(has('车辆匹配后会自动恢复同步'));
  const automatic = calls.length;
  historyFault = '';
  await until(has('47.6'), 'vehicle matched without tapping the retry button', 14000);
  for (const op of ['vehicles', 'history/v1/vehicles', 'history/trips/list', 'history/charging/history']) {
    assert.ok(calls.slice(automatic).some(c => c.op === op), 'automatic recovery must check ' + op);
  }
  assert.equal(count('pair'), pairs);
  assert.equal(count('control/submit'), submissions);
  console.log('PASS', kind, recordsOnly ? 'records-only' : 'full', 'automatic recovery without another login, pairing or control');
}

async function checkStatistics(kind) {
  await goto('/energy');
  await until(() => count('statistics/energy') > 0 && count('statistics/mileage-summary') > 0);
  await until('document.querySelectorAll(".energy-card").length === 26');
  await until(exists('.trend-card .plot-series'));
  await until(exists('.expense-plot .plot-series'));
  await until(exists('.rank-progress'));
  // Mileage since the last charge and range attainment also wait for the
  // local history database. The other charts can render ahead of those rows.
  const loaded = 'document.querySelectorAll("[data-energy-card]:has(.dm-source)").length === 26';
  await until(loaded, 'all statistics readings ready');
  const range = (at - 2400) * 1000 >= monday - 8 * 3600_000 ? '85.0%' : '—';
  const values = () => b.run(`Object.fromEntries([...document.querySelectorAll('[data-energy-card]')].map(el =>
    [el.dataset.energyCard, el.querySelector('.dm-source')?.textContent]))`);
  const readings = await values();
  assert.deepEqual(readings, {
    dayKm: '47.6', dayKwh: '8.3', weekKm: '47.6', weekRangeAchievement: range, efficiency: '17.4',
    monthKmSmall: '132.4', monthKwh: '8.3', sinceChargeKm: '47.6', sinceChargeKwh: '8.3', sinceChargeSoc: '—',
    totalKm: '3,000', totalKwh: '411.3', totalDays: '71', rank: '48%',
    dayKmWide: '47.6', dayKwhWide: '8.3', weekKmWide: '47.6', weekKwhWide: '8.3', monthKm: '132.4', monthKwhWide: '8.3',
    trend: '22.3', composition: '8.3', breakdown: '20.0', breakdownRing: '20.0', monthDriveMap: '69.9', cost: '¥20.67',
  });
  for (const key of ['weekRangeAchievement', 'sinceChargeKm', 'sinceChargeKwh']) {
    const selector = `[data-energy-card="${key}"] .dm-source`;
    await b.run(`document.querySelector('${selector}').scrollIntoView({block:'center'})`);
    await wait(500);
    await until(`(() => {
      const el = document.querySelector('${selector}');
      const box = el?.getBoundingClientRect();
      return box?.width > 0 && box.top > 0 && box.bottom < innerHeight && getComputedStyle(el).opacity === '1' &&
        el.textContent === ${JSON.stringify(readings[key])} && !el.parentElement.querySelector('.dm-rolls');
    })()`, 'visible final value of ' + key);
    if (process.env.LEAPMORE_STAT_EVIDENCE_DIR) {
      const shot = await b.send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(process.env.LEAPMORE_STAT_EVIDENCE_DIR, kind + '-' + key + '.png'), Buffer.from(shot.data, 'base64'));
    }
  }
  await goto('/records?tab=charges');
  await until(has('18.6'));
  await goto('/energy');
  await until(loaded, 'statistics after returning from records');
  await wait(500);
  assert.deepEqual(await values(), readings, 'all 25 final readings persist after leaving and returning');
  console.log('PASS', kind, 'visible settled readings and all 25 values retained after navigation');
  await b.click('.trend-card [aria-label="切换为折线图"]');
  await until(exists('.trend-card .plot-series path'));
  await b.click('.trend-card .series-chips button:nth-child(2)');
  await until('document.querySelector(".trend-card .dm-source").textContent === "4.3"');
  await b.click('.drive-grid [data-day="' + priorMonday + '"]');
  await until('document.querySelector(".drive-map-date .dm-source").textContent === "22.3"');
  console.log('PASS', kind, '26 statistics cards, trend switch and driving calendar');
}
async function checkPairedMedia(kind) {
  // This fixture serves an inline picture, including when the 3D model is unavailable.
  // Revoke after loading it so a stale React Query result cannot hide a permission bug.
  const exterior = 'document.querySelector(".vehicle-scene:not([hidden]) img.static3d")?.naturalWidth > 0';
  await goto('/appearance');
  await press('2D 车图');
  await until(exterior, 'VIN picture loaded');
  const start = count('media/parking');
  for (const media of [false, true]) {
    car.backendAccess = { media, historyOnly: false, control: true, bluetoothStatus: true };
    await goto('/vehicle-access');
    await press('刷新授权');
    await until(has('授权已刷新'));
    await goto('/home');
    if (media) await until(exterior, 'restored VIN picture');
    else {
      await until(has('车图未授权'));
      assert.equal(await b.run(exists('.vehicle-scene img.static3d')), false, 'no cached vehicle image');
    }
    await press('照片');
    if (media) await until('document.querySelector(".parking-view img")?.naturalWidth > 0', 'restored parking photo');
    else {
      await until(has('后端未授权车图和媒体'));
      assert.equal(await b.run(exists('.parking-view img')), false);
    }
    assert.equal(count('media/parking'), start + Number(media));
    await b.click('.parking-photo-sheet [aria-label="关闭"]');
    await until('!document.querySelector("dialog[open]")');
  }
  assert.equal(count('pair'), 1);
  // A capability denial applies to both entries. A supported, empty album
  // must still be accessible, including after refreshing the same pairing.
  const previous = count('media/parking');
  for (const [flags, supported] of [
    [{ parkingPhotoSupported: false }, false],
    [{ parkingPhotoSupported: true }, true],
    [{ abilitySource: 'legacy', abilities: ['110', '120'] }, false],
    [{ abilitySource: 'legacy', abilities: ['110', '120', '422'] }, true],
    [{ abilitySource: 'abilities', abilities: ['1', '2', '50'] }, false],
    [{ abilitySource: 'abilities', abilities: ['1', '2', '49'] }, true],
  ]) {
    delete car.parkingPhotoSupported;
    Object.assign(car, flags);
    await goto('/vehicle-access');
    await press('刷新授权');
    await until(has('授权已刷新'));
    await goto('/home');
    await until(exists('.map-card [aria-label=鸣笛寻车]'));
    assert.equal(await b.run(exists('.map-card [aria-label=驻车照片]')), supported);
    await goto('/location');
    await until(exists('.loc-actions'));
    const labels = await b.run("[...document.querySelectorAll('.loc-actions button')].map(b=>b.textContent)");
    assert.deepEqual(labels, supported ? ['步行到车','鸣笛寻车','驻车照片'] : ['步行到车','鸣笛寻车']);
    const widths = await b.run("[...document.querySelectorAll('.loc-actions button')].map(b=>b.getBoundingClientRect().width)");
    assert.ok(Math.max(...widths) - Math.min(...widths) < 1, 'equal-width map actions');
  }
  assert.equal(count('media/parking'), previous);
  parkingEmpty = true;
  await press('驻车照片');
  await until(has('当前数据源暂无驻车照片'));
  assert.equal(await b.run(exists('.parking-view img')), false);
  assert.equal(count('media/parking'), previous + 1);
  await b.click('.parking-photo-sheet [aria-label="关闭"]');
  await until('!document.querySelector("dialog[open]")');
  parkingEmpty = false;
  delete car.abilitySource;
  delete car.abilities;
  console.log('PASS', kind, 'parking photo flag, ability 49, legacy 422 and equal-width map actions');
  // Only an authorized, full pairing may fall back to the current car's image.
  // A rejected package request must hide even the VIN image already cached above.
  mediaMode = 'upstream_unavailable';
  await goto('/appearance');
  let requests = count('media/packages');
  await press('3D 车模');
  await until(() => count('media/packages') > requests, '3D model attempted');
  await until(exterior, 'authorized VIN fallback');
  await until(exists('.vehicle-scene [data-model-fallback] .model-fallback button'));
  assert.equal(await b.run('JSON.parse(localStorage.getItem("leapmore.visualMode"))'), '3d');
  requests = count('media/packages');
  mediaMode = 'forbidden';
  await press('重新加载车模');
  await until(() => count('media/packages') > requests, 'explicit model retry');
  await until(exists('.vehicle-scene .car-image-missing'));
  assert.equal(await b.run(exists('.vehicle-scene img.static3d')), false, 'denied model did not expose the saved picture');
  mediaMode = 'model';
  await press('重新加载车模');
  const ready = '!!document.querySelector(".vehicle-scene iframe") && document.querySelector(".appearance-sheet .pill")?.innerText === "已缓存"';
  await until(ready, 'paired model loaded');
  requests = count('media/packages');
  await press('清理模型缓存');
  await until(has('已清理下载的车模缓存'));
  await until(has('车模加载已暂停'));
  assert.equal(await b.run(exists('.vehicle-scene iframe')), false);
  assert.equal(count('media/packages'), requests, 'clearing must not immediately redownload');
  await press('重新加载车模');
  await until(ready, 'model reloaded after clearing');
  assert.equal(count('media/packages'), requests + 1);
  await press('清理模型缓存');
  await until(has('已清理下载的车模缓存'));
  requests = count('media/packages');
  mediaMode = 'picture_only';
  await press('重新加载车模');
  await until(exterior, 'normal picture-only response after retry');
  assert.equal(count('media/packages'), requests + 1);
  assert.equal(await b.run(exists('.vehicle-scene .model-fallback')), false);
  assert.equal(await b.run('JSON.parse(localStorage.getItem("leapmore.visualMode"))'), '3d');
  assert.equal(count('pair'), 1);
  mediaMode = '';
  delete car.backendAccess;
  await goto('/home');
  console.log('PASS', kind, 'model unavailable, VIN fallback, denial and manual recovery without changing the 3D preference');
  console.log('PASS', kind, 'cached VIN and parking images hidden on media denial and restored under the same pairing');
}
async function checkLegacyRecording(kind) {
  await goto('/records-source');
  await until(checked(autoSwitch, false), 'manual mode retained after app restart');
  const source = value => `JSON.parse(localStorage.getItem('leapmore.backend.source')) === "${value}"`;
  const bootOldVersion = async value => {
    await b.run(`localStorage.removeItem("leapmore.backend.recordOptions");
      localStorage.setItem("leapmore.backend.source", JSON.stringify("${value}"))`);
    await b.reload();
    await until(checked(autoSwitch, false), 'legacy ' + value + ' must not start automatic downloads');
    assert.ok(await b.run(source(value)));
    assert.equal(await b.run(exists(phoneSwitch + ',' + syncSwitch)), false);
  };
  const paused = downloads();
  await bootOldVersion('off');
  assert.equal(await b.run(exists(supplementSwitch)), false);
  assert.equal(downloads(), paused);
  const start = calls.length;
  await press('立即同步');
  await until(has('已同步行程和充电记录'), 'legacy off can sync once');
  for (const op of ['history/v1/vehicles', 'history/trips/list', 'history/charging/history'])
    assert.ok(calls.slice(start).some(row => row.op === op), op);
  assert.ok(await b.run(source('off') + ' && ' + checked(autoSwitch, false)));
  const tracks = count('history/trips/track');
  await goto('/trips/ha-trip-t1');
  await until(has('读取本次轨迹'), 'manual mode can request a missing track');
  assert.equal(count('history/trips/track'), tracks, 'no network on entering a trip in manual mode');
  await press('读取本次轨迹');
  await until(has('暂无可用轨迹'), 'confirmed empty track');
  assert.equal(count('history/trips/track'), tracks + 1);
  await goto('/records-source');
  await until(checked(autoSwitch, false), 'one track request kept auto sync off');
  const afterSync = downloads();
  await bootOldVersion('phone');
  await until(checked(supplementSwitch, true), 'preserve a legacy phone recorder');
  assert.equal(downloads(), afterSync);
  await b.click(supplementSwitch);
  await until(source('off') + ' && ' + checked(supplementSwitch, false));
  await b.reload();
  await until(checked(supplementSwitch, false));
  assert.equal(await b.run(exists(phoneSwitch + ',' + syncSwitch)), false);
  await b.click(supplementSwitch);
  await until(source('phone') + ' && ' + checked(supplementSwitch, true));
  assert.equal(downloads(), afterSync);
  await b.click(autoSwitch);
  await until(source('hybrid') + ' && ' + checked(autoSwitch, true));
  await b.reload();
  await until(checked(supplementSwitch, true) + ' && ' + checked(autoSwitch, true));
  await b.click(supplementSwitch);
  await until(source('ha') + ' && ' + checked(supplementSwitch, false));
  assert.ok(await b.run(checked(autoSwitch, true)));
  console.log('PASS', kind, 'manual sync from off, legacy phone and hybrid retain independent controls');
}

async function check(kind) {
  calls.length = 0;
  const plansAllowed = kind === 'server';
  car.commandRights = [...first.commandRights, plansAllowed ? '190' : '480'];
  locked = true;
  interrupted = false;
  authError = '';
  const origin = new URL(app).origin;
  await b.navigate('about:blank');
  await b.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' });
  await b.navigate(app + '#/login');
  await until(exists('#login-phone'));
  await b.run(`import('/src/features/records/energyCards.ts').then(({catalogOrder}) => {
    localStorage.setItem('leapmore.experiments.autoCheckIn', JSON.stringify({'cloud:sample': true}));
    localStorage.setItem('leapmore.energyCards', JSON.stringify({'${car.id}': {version: 2, cards: catalogOrder}}));
    localStorage.setItem('leapmore.tariff', JSON.stringify({
      ac: {peak: 1, valley: 1, valleyStart:'23:00', valleyEnd:'07:00', efficiency: 90},
      dc: {periods:[{start:'00:00',end:'00:00',price:1}], efficiency: 90}
    }));
  })`);
  await b.reload();
  await until(exists('button[aria-describedby="login-backend-desc"]'));
  assert.ok(await b.run(has('按授权查看车况、控车和同步记录')));
  assert.equal(await b.run('!!document.querySelector("#login-ha-desc")'), false);
  await press('连接个人后端');
  await until(exists('[aria-label="后端类型"]'));
  assert.deepEqual(await b.run(`Array.from(document.querySelectorAll('[aria-label="后端类型"] button'), x => [x.textContent, x.ariaPressed])`),
    [['Home Assistant', 'true'], ['Docker', 'false'], ['魔搭', 'false']]);
  assert.equal(calls.length, 0);
  if (kind === 'ha') {
    await press('Home Assistant');
    await press('授权 Home Assistant');
    await press('手动输入长期访问令牌');
    await enter('#ha-server', url);
    await enter('[aria-label="访问令牌"]', haToken);
    await press('连接并测试');
    await until(exists('#backend-code'));
    await enter('#backend-code', code);
  } else {
    await press('Docker');
    await enter('#backend-code', 'com.leapmore.app://pair#kind=server&url=' + encodeURIComponent(url) + '&code=' + code);
    await until('document.querySelector("#backend-address").value === ' + JSON.stringify(url));
    assert.equal(calls.length, 0);
  }
  await press('验证并查看车辆');
  await until(has('确认授权范围'));
  assert.equal(await b.run('localStorage.getItem("leapmore.mode")'), 'null');
  assert.equal(await b.run('document.documentElement.scrollWidth <= innerWidth'), true);
  await press('确认连接');
  await until('document.querySelectorAll(".vcard").length===2');
  await b.run('document.querySelectorAll(".vcard")[1].click()');
  await press('进入车辆');
  await press('稍后设置');
  await until(exists('.hero-state') + ' && ' + exists('.hero-tire') + ' && ' + has(car.nickname), 'selected backend vehicle');
  assert.equal(await b.run(has('后端接收')), false, 'precise report times belong on the connection page');
  await until(exists(lockCommand + ':enabled'));
  await until(() => count('history/trips/list') > 0 && count('history/charging/history') > 0);
  assert.equal(calls.some(row => row.ref === first.id), false);
  assert.equal(calls.every(row => row.kind === kind), true);
  assert.equal(await b.run('JSON.parse(localStorage.getItem("leapmore.activeVehicle"))'), car.id);
  assert.equal(await b.run('JSON.stringify(localStorage).includes(' + JSON.stringify(deviceToken) + ')'), false);
  assert.equal(await b.run('location.href.includes(' + JSON.stringify(code) + ')'), false);
  assert.equal(await b.run('import("/src/platform/secure.ts").then(async p => !!await p.secureGet("leapmotor-session"))'), false);

  if (updatesOnly) return checkBackendUpdates(kind, false);
  await checkActiveView(kind);
  await checkVehicleAccess(kind);
  await probeClient();
  await checkPairedMedia(kind);
  await goto('/charging');
  await until(has('充电中'));
  await until(has('5.6'));
  await until(exists('[aria-label="健康充电"]'));
  assert.deepEqual(await b.run(`['充电上限', '预约充电', '健康充电'].map(label => document.querySelector('[aria-label="'+label+'"]').disabled)`),
    [!plansAllowed, !plansAllowed, plansAllowed]);
  assert.equal(await b.run(`document.querySelector('[aria-label="充电上限"]').innerText.includes('80%')`), plansAllowed);
  const stateReads = count('state'), planReads = count('plans/charge');
  await until(exists('[aria-label="刷新充电状态"]:not([disabled])'));
  await b.click('[aria-label="刷新充电状态"]');
  await until(() => count('state') > stateReads);
  if (plansAllowed) await until(() => count('plans/charge') > planReads);
  else assert.equal(count('plans/charge') + count('control/charge-plan'), 0);
  await goto('/home');
  await until(exists(refreshButton + ':not([disabled])'));
  const manual = calls.length;
  await b.click(refreshButton);
  await until(() => calls.slice(manual).some(c => c.op === 'state' && c.refresh && c.view));
  await checkUnlock(kind, 'receipt');
  assert.equal(count('control/status'), 1);
  assert.equal(count('control/submit'), 1);
  await goto('/records');
  await until(has('47.6'));
  await goto('/records?tab=charges');
  await until(has('18.6'));
  await checkStatistics(kind);
  await checkRecordRecovery(kind);
  await goto('/mine/experiments');
  await until(has('实验功能'));
  assert.equal(await b.run(has('自动签到')), false);
  assert.deepEqual(await b.run('JSON.parse(localStorage.getItem("leapmore.experiments.autoCheckIn"))'), { 'cloud:sample': true });
  await goto('/states');
  await press('检测网络与车辆');
  await until(has('检测结果'));
  await goto('/records-source');
  await until(checked(autoSwitch, true), 'backend login defaults to automatic history sync');
  assert.equal(await b.run(exists([phoneSwitch, syncSwitch, supplementSwitch, '.records-source .source-opt'].join(','))), false);
  assert.ok(await b.run(has('记录同步')));
  assert.ok(await b.run(has('立即同步')));
  await b.click(autoSwitch);
  await until(checked(autoSwitch, false));
  const pausedAt = downloads();
  await goto('/home');
  await until(exists(lockCommand + ':enabled'));
  interrupted = true;
  await b.click(lockCommand);
  await press('确认发送');
  await until(has('操作结果未知'));
  const id = calls.findLast(row => row.op === 'control/submit').request;
  await press('查询车况');
  await until(() => calls.some(row => row.op === 'control/status' && row.request === id));
  await until(has('车门已锁'));
  assert.equal(count('control/submit'), 2);
  down = true;
  await b.reload();
  await until(has('远控已暂停'));
  assert.ok(await b.run(exists(lockCommand + ':disabled')));
  assert.equal(await b.run(exists('button[aria-label="车窗"]:not([disabled])')), false);
  assert.equal(await b.run(has('73')), true);
  await goto('/backend');
  await until(connectionIs('连接中断'));
  assert.ok(await b.run(exists('.connection-actions a[href="#/states"]')));
  await goto('/records');
  await until(has('47.6'));
  assert.equal(downloads(), pausedAt, 'manual mode keeps the cached history without pulling new data');
  down = false;
  await goto('/home');
  await until(exists(refreshButton + ':not([disabled])'));
  await b.click(refreshButton);
  // Fresh telemetry cannot replace the list and capability checks that failed at startup.
  await until(has('无法确认控车权限，请刷新授权'));
  assert.ok(await b.run(exists(lockCommand + ':disabled')));
  await press('查看车辆授权');
  await press('刷新授权');
  await until(has('授权已刷新'));
  await goto('/home');
  await until(exists(lockCommand + ':enabled'));
  stale = true;
  // Start with the old parked frame. An in-session time regression is
  // deliberately ignored by newestPermittedState.
  await b.reload();
  await until('!!document.querySelector(".hero-metrics .sub > span:last-child")?.textContent.match(/[0-9]{2}:[0-9]{2}/)');
  assert.equal(await b.run(has('上报延迟')), false);
  await goto('/backend');
  await until(connectionIs('上报延迟'));
  await goto('/home');
  await until(exists(lockCommand + ':enabled'));
  await until(exists('button[aria-label="车窗"]:not([disabled])'), 'delayed parked C10 window shortcut');
  assert.equal(await b.run(has('请先刷新车况')), false);
  assert.equal(count('control/submit'), 2);
  interrupted = false;
  await checkUnlock(kind, process.argv.includes('--wake-lock') ? 'wake' : 'observation');
  assert.equal(stale, false);
  authError = 'upstream_auth';
  await b.click(refreshButton);
  await until(has('请在个人后端重新登录零跑账号'));
  await until(connectionIs('需重新授权'));
  authError = '';
  await press('检查连接');
  await until(exists(lockCommand + ':enabled'));
  assert.equal(count('control/submit'), 3);
  reduced = true;
  await b.click(refreshButton);
  await until(has('车辆定位未授权'));
  assert.ok(await b.run(exists(lockCommand + ':disabled')));
  assert.equal(await b.run(exists('button[aria-label="车窗"]:not([disabled])')), false);
  await goto('/backend');
  await b.click('.connection-actions a[href="#/vehicle-access"]');
  await until(has('未授权'));
  await b.click('[data-page-back]');
  await until('location.hash==="#/backend"');
  await goto('/charging');
  await until(has('充电中'));
  assert.equal(await b.run(`document.querySelector('[aria-label="充电上限"]').innerText.includes('80%')`), false, 'remove cached limit on revocation');
  assert.equal(await b.run(`document.querySelector('[aria-label="预约充电"]').disabled`), true);
  await goto('/widgets');
  await until(exists('[role="switch"][aria-label="小组件免密码控车"][aria-checked="false"]:disabled'));
  await goto('/quick-controls?slot=lock-only');
  await until(has(first.nickname));
  assert.equal(await b.run(`document.querySelector('dialog[open]')?.innerText.includes('${car.nickname}')`), false);
  await goto('/home');
  await until(`import('/src/platform/secure.ts').then(async p => {
    const vehicle = (await p.secureGet('leapmore-backend'))?.vehicles.find(car => car.id === '${car.id}');
    return vehicle && ['mileage','location','control'].every(permission => vehicle.grants[permission] === false);
  })`, 'persisted permission revocation');
  down = true;
  await b.reload();
  await until(has('车辆定位未授权'));
  await until(has('远控已暂停'));
  await goto('/records');
  assert.equal(await b.run(has('47.6')), false, 'no archived drive after revocation and offline restart');
  down = false;
  await goto('/backend');
  await press('检查连接');
  await until(exists(refreshButton + ':not([disabled])'));
  reduced = false;
  await b.click(refreshButton);
  await until(exists(lockCommand + ':enabled'));
  await checkLegacyRecording(kind);
  await goto('/backend');
  await press('断开这部手机');
  await until(has('断开后需要重新登录或配对'));
  assert.equal(await b.run(exists('dialog[open] a[href*="transfer"]')), false);
  await press('取消');
  assert.equal(count('devices/revoke'), 0);
  await press('断开这部手机');
  await press('断开连接');
  await until(exists('#login-phone'));
  assert.equal(count('devices/revoke'), 1);
  assert.equal(await b.run('import("/src/platform/secure.ts").then(async p => !!await p.secureGet("leapmore-backend"))'), false);
  assert.equal(await b.run('JSON.parse(localStorage.getItem("leapmore.source"))'), 'off');
  assert.deepEqual(await b.run('JSON.parse(sessionStorage.getItem("external-auth") || "[]")'), []);
  assert.equal(calls.every(row => row.kind === kind), true);
  assert.equal(calls.some(row => row.ref === first.id), false);
  console.log('PASS', kind, 'pair, select second vehicle, scoped records, statistics, confirmations, lost receipt, offline cache, stale state, reauthorization, unpair');
}

async function historySync(kind, fromPhone) {
  calls.length = 0;
  historyGrant = 'ok';
  const direct = { ...car, id: 'phone-ref', nickname: '直连测试车辆' };
  const session = { vehicles: [direct], account: { userId: 'sample', token: 'fixture-direct-access', expiresAt: fixtureNow() + 3600000 },
    car: { accessToken: 'fixture-direct-car', hkdfKeyHex: '11'.repeat(32), expiresAt: fixtureNow() + 3600000 }, deviceId: 'direct-device' };
  const binding = JSON.stringify(['sample', car.vin]);
  await b.navigate('about:blank');
  await b.send('Storage.clearDataForOrigin', { origin: new URL(app).origin, storageTypes: 'all' });
  await b.navigate(app + '#/login');
  await until(exists('#login-phone'));
  await b.run(`(async () => {
    await (await import('/src/platform/secure.ts')).secureSet('leapmotor-session', ${JSON.stringify(session)});
    await (await import('/src/platform/operationAuth.ts')).rememberOperationPin(${JSON.stringify(binding)}, 'reuse', '0000');
    localStorage.setItem('leapmore.experiments.autoCheckIn', JSON.stringify({'cloud:sample': true}));
    localStorage.setItem('leapmore.activeVehicle', JSON.stringify('phone-ref'));
    localStorage.setItem('leapmore.source', JSON.stringify('${fromPhone ? 'phone' : 'off'}'));
  })()`);
  async function resume(reload = true) {
    if (reload) await b.reload();
    await until(exists('.resume-login'));
    await b.run(`(async () => {
    const module = performance.getEntriesByType('resource').find(entry => new URL(entry.name).pathname === '/src/data/cloud/LiveClient.ts');
    const { LiveVehicleClient, CarModelNotProvided } = await import(module.name);
    window.directReads = 0;
    window.directReadTimes = [];
    Object.assign(LiveVehicleClient.prototype, {
      getVehicles: async () => [${JSON.stringify(direct)}],
      getState: async () => { window.directReads++; window.directReadTimes.push(performance.now()); return ${JSON.stringify({ ...state(), vehicleId: direct.id, soc: 55 })}; },
      getCharges: async () => [],
      get3DPackages: async () => { throw new CarModelNotProvided(); },
      getChargePlan: async () => null,
    });
    })()`);
    await press('继续使用已登录账号');
    await until('window.directReads > 0');
  }
  await resume();
  await goto('/mine');
  await b.click('.mine-page a[href="#/records-source"]');
  await until(has('仅同步记录'));
  const syncIndex = await b.run('history.state.idx');
  await b.run("[...document.querySelectorAll('a,button')].find(b => b.innerText.includes('仅同步记录')).click()");
  await until(has('保留手机登录'));
  if (kind === 'ha') {
    await press('切换到后端');
    await press('Home Assistant');
    await press('授权 Home Assistant');
    await until('location.hash==="#/ha?pair=full"');
    await b.click('[data-page-back]');
    await until(exists('.backend-settings [aria-label="后端类型"]'));
    assert.deepEqual(await b.run(`['连接用途','后端类型'].map(label =>
      document.querySelector('[aria-label="' + label + '"] [aria-pressed=true]')?.textContent)`), ['切换到后端', 'Home Assistant']);
    await press('仅同步记录');
    await press('授权 Home Assistant');
    await until('location.hash==="#/ha?pair=records"');
    await press('手动输入长期访问令牌');
    await enter('#ha-server', url);
    await enter('[aria-label="访问令牌"]', haToken);
    await press('连接并测试');
  } else { await press('Docker'); await enter('#backend-address', url); }
  await enter('#backend-code', code);
  assert.equal(calls.length, 0);
  assert.equal(await b.run('document.documentElement.scrollWidth <= innerWidth'), true);
  const source = '(JSON.parse(localStorage.getItem("leapmore.recordsBackend.sources"))?.["cloud:sample"] ?? JSON.parse(localStorage.getItem("leapmore.source")))';
  const checkDirect = async () => {
    assert.equal(await b.run('JSON.parse(localStorage.getItem("leapmore.mode"))'), 'cloud');
    assert.equal(await b.run('JSON.parse(localStorage.getItem("leapmore.activeVehicle"))'), direct.id);
    assert.deepEqual(await b.run('JSON.parse(localStorage.getItem("leapmore.experiments.autoCheckIn"))'), { 'cloud:sample': true });
    assert.equal(await b.run('import("/src/platform/secure.ts").then(async p => !!await p.secureGet("leapmore-backend"))'), false);
    assert.deepEqual(await b.run('import("/src/platform/secure.ts").then(p => p.secureGet("leapmotor-session"))'), session);
    assert.equal(await b.run(`import('/src/platform/operationAuth.ts').then(p => p.readOperationPin(${JSON.stringify(binding)}, 'saved'))`), '0000');
    assert.equal(await b.run('JSON.stringify(localStorage).includes(' + JSON.stringify(deviceToken) + ')'), false);
  };
  for (const failure of ['overprivileged', 'different-vin']) {
    historyGrant = failure;
    const attempts = count('devices/revoke');
    await press('配对并同步记录');
    await until(() => count('devices/revoke') === attempts + 1, 'unused grant revoked');
    await checkDirect();
    assert.equal(await b.run(source), fromPhone ? 'phone' : 'off');
    assert.equal(count('history/trips/list'), 0);
  }
  historyGrant = 'ok';
  legacyHistory = true;
  await press('配对并同步记录');
  await until(has('管理记录后端'));
  if (updatesOnly) return checkBackendUpdates(kind, true);
  assert.equal(await b.run('history.state.idx'), syncIndex, 'pairing returns to the original sync page');
  assert.equal(await b.run('document.querySelector("[data-page-back]").getAttribute("href")'), '#/mine');
  await until(() => count('history/v1/info') > 0, 'location privacy capability check');
  await until(has('请升级后端后重试'));
  await until(has('立即同步'));
  assert.equal(calls.some(c => c.op.startsWith('history/') && c.op !== 'history/v1/info'), false);
  legacyHistory = false;
  await press('立即同步');
  await until(() => count('history/trips/list') > 0, 'record-only history sync');
  await until('!' + has('请升级后端后重试'));
  assert.equal(await b.run(source), fromPhone ? 'hybrid' : 'ha');
  assert.equal(await b.run('JSON.parse(localStorage.getItem("leapmore.source"))'), fromPhone ? 'phone' : 'off');
  await checkDirect();
  await goto('/records');
  await until(has('47.6'));
  await checkRecordRecovery(kind, true);
  await checkDirect();
  await goto('/trips/ha-trip-t1');
  await until(has('车辆定位未授权'));
  assert.equal(count('history/trips/track'), 0);
  await goto('/home');
  await until(has('55'));
  const n = await b.run('window.directReads');
  await b.click(refreshButton);
  await until('window.directReads > ' + n);
  assert.equal(await b.run(has('后端接收')), false);
  const directCount = await b.run('window.directReads');
  await goto('/climate');
  await until('window.directReads > ' + directCount, 'direct foreground read on the climate page', 8_500);
  const directGap = Math.round(await b.run('window.directReadTimes.at(-1) - window.directReadTimes.at(-2)'));
  assert.ok(directGap >= 5_500 && directGap < 8_500, 'unexpected direct interval ' + directGap);
  assert.equal(count('state'), 0, 'history-only services must not receive state requests');
  console.log('PASS', kind, 'direct foreground climate', directGap, 'ms, no history-only state requests');
  await goto('/mine/experiments');
  await until(has('自动签到'));
  if (kind === 'ha') {
    async function restoreUser(saved) {
      await b.run(`(async () => {
        await (await import('/src/platform/secure.ts')).secureSet('leapmotor-session', ${JSON.stringify(saved)});
        localStorage.setItem('leapmore.mode', 'null');
      })()`);
      await b.navigate('about:blank');
      await b.navigate(app + '#/login');
      await resume(false);
      await goto('/records-source');
    }
    const before = calls.length;
    await restoreUser({ ...session, account: { ...session.account, userId: 'second-user' } });
    await until(has('仅同步记录'));
    await until(sourceIs(false, false));
    assert.equal(await b.run(has('管理记录后端')), false);
    assert.equal(calls.length, before);
    await restoreUser(session);
    await until(has('管理记录后端'));
    await until(sourceIs(false, true));
    await checkDirect();
  }
  await goto('/backend?use=records');
  const recordKey = 'backend-records:' + createHash('md5').update('sample').digest('hex');
  const hasGrant = () => b.run(`import('/src/platform/secure.ts').then(async p => !!await p.secureGet(${JSON.stringify(recordKey)}))`);
  assert.equal(await hasGrant(), true);
  holdRefresh = true;
  await press('检查连接');
  await until(() => !!releaseRefresh, 'pending records authorization refresh');
  await goto('/mine');
  await b.click('.mine-page a[href="#/records-source"]');
  await until(has('管理记录后端'));
  const beforeDisconnect = await b.run('history.state.idx');
  await b.click('a[href="#/backend?use=records"]');
  await press('断开记录后端');
  await press('断开连接');
  await until(has('仅同步记录'));
  await until('location.hash==="#/records-source"');
  assert.equal(await b.run('history.state.idx'), beforeDisconnect, 'disconnect returns to the original sync page');
  assert.equal(await b.run('document.querySelector("[data-page-back]").getAttribute("href")'), '#/mine');
  await until(() => count('devices/revoke') === 3);
  assert.equal(await hasGrant(), false);
  releaseRefresh();
  releaseRefresh = undefined;
  await wait(250);
  assert.equal(await hasGrant(), false, 'delayed response must not restore device authorization');
  assert.equal(await b.run(has('管理记录后端')), false);
  assert.equal(await b.run(source), fromPhone ? 'phone' : 'off');
  await checkDirect();
  assert.equal(calls.every(c => c.kind === kind && (!c.ref || c.ref === car.id)), true);
  assert.equal(calls.filter(c => c.op === 'pair').every(c => c.purpose === 'history'), true);
  assert.equal(count('state'), 0);
  assert.equal(count('control/submit'), 0);
  historyGrant = '';
  console.log('PASS', kind, 'direct cloud + records only, rejected broad grants, wrong VIN and late refresh, kept direct session, PIN, check-in and phone recording');
  if (kind !== 'server') return;
  await goto('/backend?use=full');
  await press('Docker');
  await enter('#backend-address', url);
  await enter('#backend-code', code);
  await press('验证并查看车辆');
  await until(has('暂停直连蓝牙钥匙'));
  await checkDirect();
  await press('取消配对');
  await until(() => count('devices/revoke') === 4);
  await checkDirect();
  await enter('#backend-code', code);
  await press('验证并查看车辆');
  await press('确认连接');
  await until('document.querySelectorAll(".vcard").length===2');
  await b.run('document.querySelectorAll(".vcard")[1].click()');
  await press('进入车辆');
  await press('稍后设置');
  await until(exists('.hero-state') + ' && ' + exists('.hero-tire') + ' && ' + has(car.nickname), 'selected backend vehicle');
  assert.equal(await b.run(has('后端接收')), false, 'precise report times belong on the connection page');
  assert.equal(await b.run('import("/src/platform/secure.ts").then(p => p.secureGet("leapmotor-session"))'), null);
  const savedPin = `import('/src/platform/operationAuth.ts').then(p => p.readOperationPin(${JSON.stringify(binding)}, 'saved'))`;
  assert.equal(await b.run(savedPin), null);
  assert.equal(await b.run(source), 'phone');
  // The preceding direct-login scenario deliberately exercises the phone client.
  // Start counting disallowed direct requests at the handoff boundary.
  await b.run('sessionStorage.removeItem("external-auth")');
  // Simulate process death after the user approved the switch and the
  // backend was saved, before and after the direct credential was removed.
  for (const originalPresent of [true, false]) {
    await b.run(`(async () => {
      const { secureGet, secureSet } = await import('/src/platform/secure.ts');
      const { stageHandoff } = await import('/src/data/backend/handoff.ts');
      const previous = ${JSON.stringify(session)};
      if (${originalPresent}) await secureSet('leapmotor-session', previous);
      await (await import('/src/platform/operationAuth.ts')).rememberOperationPin(${JSON.stringify(binding)}, 'reuse', '0000');
      await stageHandoff(await secureGet('leapmore-backend'), {
        owner:previous.account.userId,deviceId:previous.deviceId,vehicles:previous.vehicles
      });
      localStorage.setItem('leapmore.mode', JSON.stringify('cloud'));
      localStorage.setItem('leapmore.activeVehicle', JSON.stringify('phone-ref'));
    })()`);
    await b.reload();
    await until('document.querySelectorAll(".vcard").length===2', 'interrupted full switch');
    assert.equal(await b.run('JSON.parse(localStorage.getItem("leapmore.mode"))'), 'backend');
    assert.equal(await b.run('JSON.parse(localStorage.getItem("leapmore.backend.handoff"))'), false);
    for (const key of ['leapmotor-session','leapmore-backend-handoff'])
      assert.equal(await b.run(`import("/src/platform/secure.ts").then(p => p.secureGet("${key}"))`),null);
    assert.equal(await b.run(savedPin), null);
    assert.deepEqual(await b.run('JSON.parse(sessionStorage.getItem("external-auth") || "[]")'), []);
  }
  console.log('PASS interrupted backend activation before and after direct credential removal');
  down = true;
  await goto('/backend');
  await press('断开这部手机');
  await press('断开连接');
  await until(exists('#login-phone'));
  down = false;
  await b.run(`(async () => {
    await (await import('/src/platform/secure.ts')).secureSet('leapmotor-session', ${JSON.stringify(session)});
    localStorage.setItem('leapmore.activeVehicle', JSON.stringify('phone-ref'));
  })()`);
  await resume();
  await until(has('55'));
  assert.equal(await b.run(has('后端接收')), false);
  assert.equal(await b.run(savedPin), null);
  assert.equal(await b.run(source), 'phone');
  assert.equal(await b.run('import("/src/platform/secure.ts").then(p => p.secureGet("leapmore-backend"))'), null);
  await goto('/mine/experiments');
  await until(has('自动签到'));
  assert.deepEqual(await b.run('JSON.parse(localStorage.getItem("leapmore.experiments.autoCheckIn"))'), { 'cloud:sample': true });
  await goto('/records-source');
  await until(has('HA 同步'));
  assert.equal(await b.run(has('管理记录后端')), false);
  console.log('PASS cancelled migration, confirmed handoff, removed old PIN, disconnected offline and resumed direct mode');
}
try {
  await b.send('Network.enable');
  await b.send('Network.setBlockedURLs', { urls: ['https://*', 'wss://*'] });
  await b.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    const Clock = Date;
    window.Date = class extends Clock {
      constructor(...args) { super(...(args.length ? args : [Clock.now() + ${shift}])); }
      static now() { return Clock.now() + ${shift}; }
    };
    const fetch = window.fetch.bind(window);
    window.fetch = (input, opts) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      if (url.href === 'https://leapmore.mirato66.cloud/downloads/backend/latest.json') {
        window.backendFeedChecks = (window.backendFeedChecks || 0) + 1;
        return Promise.resolve(Response.json({ schema: 1, version: '0.4.10', notes: ['更新示例'] }));
      }
      if (/^https?:$/.test(url.protocol) && url.hostname !== '127.0.0.1') {
        if (['appuser.leapmotor.cn', 'app-gw-global-master.leapmotor.com', 'appgateway.leapmotor.com', 'app-front-gateway.leapmotor.cn'].includes(url.hostname))
          sessionStorage.setItem('external-auth', JSON.stringify([url.hostname]));
        return Promise.reject(new Error('external traffic disabled in fixture'));
      }
      return fetch(input, opts);
    };
  })();` });
  if (!process.argv.includes('--records-only')) {
    await check('server');
    await check('ha');
  }
  await historySync('server', true);
  await historySync('ha', false);
  assert.deepEqual(errors, []);
  assert.deepEqual(b.errors, []);
} finally {
  await b.close();
  for (const ws of socket.clients) ws.terminate();
  socket.close();
  server.closeAllConnections();
  server.close();
}
