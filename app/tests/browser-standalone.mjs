// End-to-end check against the real Python service. Only a new, loopback, simulation instance is used.
import assert from 'node:assert/strict';
import md5 from 'blueimp-md5';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { browser, wait } from './cdp.mjs';
import { verifyHistory, checkBackendSession, capture, input, pressButton, shows, showsSeedTrip, until, openPhoneRecords, checkHybrid,
  disconnectRecords, homeReady, homeLock, homeRefresh, lockEnabled, checkVehicleClocks } from './backend-integration.mjs';

const packaged = process.argv.includes('--packaged');
const harmony = process.argv.includes('--bridge=openharmony');
if (harmony) assert.ok(packaged);
const studioDirect = process.argv.includes('--studio-direct');
if (studioDirect) {
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.LEAPMORE_CDP_ORIGIN ?? ''), 'Use a private loopback CDP profile');
  assert.ok(!process.argv.some(arg => ['--devices', '--studio-proxy', '--bluetooth-records', '--harmony-records'].includes(arg)));
}
if (packaged) assert.ok(!process.argv.some(arg => ['--records', '--devices'].includes(arg)), 'Direct login fixtures require a dev server');
const origin = new URL(process.env.LEAPMORE_DEMO_ORIGIN ?? 'http://127.0.0.1:5280/').origin;
assert.equal(new URL(origin).hostname, '127.0.0.1');
const repository = process.env.LEAPMORE_SERVICE_ROOT;
assert.ok(repository, 'Pass LEAPMORE_SERVICE_ROOT pointing to the LeapToHA checkout');
const data = await mkdtemp(join(tmpdir(), 'leapmore-standalone-test-'));
const temp = createServer().listen(0, '127.0.0.1');
await once(temp, 'listening');
const port = temp.address().port;
temp.close();
await once(temp, 'close');
const base = 'http://127.0.0.1:' + port;
const testAdmin = randomBytes(32).toString('base64url');
const env = {
  PATH: process.env.PATH, HOME: data, PORT: String(port), LEAPMORE_SIMULATE: '1',
  ...((studioDirect || process.argv.includes('--studio-proxy')) && { LEAPMORE_STUDIO_PROXY: '1' }),
  LEAPMORE_ADMIN_TOKEN: testAdmin, LEAPMORE_DATA_KEY: randomBytes(32).toString('base64url'),
  LEAPMORE_DATA_DIR: data, LEAPMORE_TEST_ORIGIN: origin, LEAPMORE_BIND: '127.0.0.1',
};
let child, admin, phone;
async function start() {
  child = spawn(process.env.LEAPMORE_PYTHON || 'python3', ['-B', '-m', 'server'], { cwd: repository, env, stdio: ['ignore', 'ignore', 'inherit'] });
  for (let i = 0; i < 100; i++) {
    if (child.exitCode != null) throw Error('service startup failed');
    if (await fetch(base + '/healthz').then(r => r.ok).catch(() => false)) return;
    await wait(100);
  }
  throw Error('service startup timeout');
}
async function stop() {
  if (!child || child.exitCode != null) return;
  const exited = once(child, 'exit');
  child.kill('SIGTERM');
  await exited;
  child = null;
}
const press = text => pressButton(phone, text);
async function localHistory() {
  await phone.run('location.hash="/data-management"');
  await shows(phone, '本机历史迁移');
  await phone.click('button[aria-label="本机历史迁移"]');
}
async function startTransfer() {
  await until(phone, '!!document.querySelector(".trip-row")', 'charge row');
  await phone.click('.trip-row');
  await until(phone, '!!document.querySelector("[aria-label=修改本次电费]:not([disabled])")', 'charge editor');
  await phone.click('[aria-label=修改本次电费]');
  await input(phone, '[aria-label=本次实付金额]', '23.45');
  await press('保存');
  await shows(phone, '23.45');
  await localHistory();
  await shows(phone, '可复制 1 段行程和 1 次充电');
  await capture(phone, 'history-prepare');
  await press('生成迁移码');
  await shows(phone, '记下这组一次性迁移码');
  const code = await phone.run('document.querySelector("[aria-label=本机迁移码]").textContent.replace(" ","")');
  assert.ok(/^\d{8}$/.test(code));
  await press('完成');
  return code;
}
async function receiveTransfer(code) {
  const inputCode = async text => {
    await input(phone, '[aria-label=输入本机迁移码]', text);
    await press('接收并合并');
  };
  await phone.run('location.hash="/records?tab=charges"');
  await shows(phone, '充电');
  await shows(phone, '23.45');
  console.log('PASS same VIN after switching accounts, manual cost visible before entering any transfer code');
  await localHistory();
  await press('接收历史');
  const matching = () => phone.run(`(async () => {
    const {secureGet} = await import('/src/platform/secure.ts');
    const ticket = await secureGet('history-transfer:${md5("TEST0000000000002")}');
    return !!ticket && ticket.code===${JSON.stringify(code)} && !!await (await import('/src/data/localDatabase.ts')).readDataset('moving-history:'+ticket.token);
  })()`);
  assert.ok(await matching(), 'pending transfer survived sign out and process restart');
  await inputCode(code === '00000000' ? '11111111' : '00000000');
  await shows(phone, '无法接收');
  assert.ok(await matching(), 'valid ticket after a mistyped code');
  await inputCode(code);
  await until(phone, '!document.querySelector("dialog[open]") || document.body.innerText.includes("无法接收")', 'transfer result');
  assert.equal(await phone.run('document.body.innerText.includes("无法接收")'), false, 'accepted transfer');
  assert.equal(await matching(), false, 'consumed transfer');
  await phone.run('location.hash="/records?tab=charges"');
  await shows(phone, '23.45');
  await shows(phone, '已迁入');
  await capture(phone, 'history-received');
  await localHistory();
  await press('接收历史');
  await inputCode(code);
  await shows(phone, '无法接收');
  await press('取消');
  await phone.run('location.hash="/backend?use=records"');
  await shows(phone, '保留手机登录');
}
async function adminRecovery() {
  const dir = await mkdtemp(join(data, 'downloads-'));
  await admin.send('Page.setDownloadBehavior', {behavior:'allow', downloadPath:dir});
  await admin.click('#backup');
  await shows(admin, '加密备份已生成');
  let backup;
  for (let i = 0; i < 100 && !backup; i++) {
    backup = (await readdir(dir)).find(name => name.endsWith('.leapmore-backup'));
    if (!backup) await wait(50);
  }
  assert.ok(backup);
  await admin.click('details:has(#restore-file) > summary');
  const {root} = await admin.send('DOM.getDocument');
  const {nodeId} = await admin.send('DOM.querySelector', {nodeId:root.nodeId, selector:'#restore-file'});
  await admin.send('DOM.setFileInputFiles', {nodeId, files:[join(dir, backup)]});
  await admin.click('#restore button');
  await shows(admin, '当前实例未切换');
  assert.ok(await admin.run('/^[a-f0-9]{24}$/.test(document.querySelector("#restore-id").value)'));
  assert.ok(await admin.run('!document.querySelector("#restore-file").files.length'));
  await admin.click('details:has(#restore-file) > summary');
}
async function toggleSecondRecorder(enabled) {
  await admin.run(`(() => {
    const form = document.querySelectorAll('#vehicles form')[1];
    const record = form.querySelector('input[name=record]');
    record.click();
    if (!record.matches('[role=switch]')) form.querySelector('button').click();
  })()`);
  const state = enabled ? '已开启' : '已关闭';
  await until(admin, `(() => {
    const [first, second] = document.querySelectorAll('#vehicles form input[name=record]');
    const saved = second?.matches('[role=switch]') ? document.querySelector('#notice').textContent.includes('后台记录${state}') :
      document.body.innerText.includes('后台采集${state}') || document.body.innerText.includes('已更新后台记录设置');
    return saved && first.checked && second.checked === ${enabled};
  })()`, 'second car recording saved independently');
}
async function checkFullDefaults() {
  assert.ok(await admin.run(`!!document.querySelector('#scopes input[type=checkbox]:not([value]):checked:disabled') &&
    ['mileage','location','media','control','bluetooth','bluetooth_key'].every(scope =>
      !!document.querySelector('#scopes [value='+scope+']:checked:enabled'))`),
    'a new full invitation for supported C10s includes all available scopes');
}
async function editAccess(scope, enabled) {
  const labels = { control: '远程控车', location: '位置与轨迹', media: '车图与媒体' };
  const selector = (suffix, allowed) => '#devices .device-access button[data-scope="' + scope +
    '"][aria-label*="尾号 ' + suffix + '"][aria-label*="' + (allowed ? '收回' : '开启') + '"]';
  await admin.click(selector('0002', !enabled));
  await until(admin, '!!document.querySelector(' + JSON.stringify(selector('0002', enabled)) + ')', scope + ' edited');
  assert.ok(await admin.run('!!document.querySelector(' + JSON.stringify(selector('0001', true)) + ')'),
    'the first vehicle retains ' + scope);
  await press('刷新授权');
  await until(phone, `[...document.querySelectorAll('.shared-grants li')].some(row =>
    row.querySelector('b')?.textContent === ${JSON.stringify(labels[scope])} &&
    row.querySelector('.pill')?.textContent === ${JSON.stringify(enabled ? '已授权' : '未授权')})`, 'effective ' + scope);
  await shows(phone, '授权已刷新');
}
async function checkHistoryGrant(location) {
  await input(admin, '#admin', testAdmin);
  await admin.click('#unlock button');
  await until(admin, 'document.querySelector("#devices .device-access")?.innerText.includes("仅同步记录")', 'narrowed grants');
  assert.ok(await admin.run(`(() => {
    const grants = document.querySelectorAll('#devices .device-access');
    return grants.length === 1 && grants[0].innerText.includes('${location ? '包含位置' : '不含位置'}')
      && !grants[0].querySelector('button') && !grants[0].innerText.includes('允许申请');
  })()`));
}
async function checkDisplay(location, media) {
  await phone.run('location.hash="/home"');
  await lockEnabled(phone, true, 'control retained');
  if (location) await until(phone, '!!document.querySelector(".home-map-link .map-pin")', 'location on map');
  else {
    await shows(phone, '车辆定位未授权');
    assert.ok(await phone.run('!document.querySelector(".home-map-link, [aria-label=驻车照片]")'));
  }
  // The service fixture supplies coordinates but no image files. Verify the distinction
  // between a successful media read with no model and a denied read.
  if (media) await until(phone, '!!document.querySelector(\'.vehicle-scene:not([hidden]) [data-model-status="missing"]\')', 'no model provided');
  else {
    await shows(phone, '车图未授权');
    assert.ok(await phone.run('!!document.querySelector(".vehicle-scene[hidden]")'));
  }
}
async function run() {
  await start();
  admin = await browser(base + '/', 1100, 1040);
  await input(admin, '#admin', testAdmin);
  await admin.click('#unlock button');
  await shows(admin, '模拟环境');
  await until(admin, 'document.querySelectorAll("#cars input").length===2', 'two simulated vehicles');
  await capture(admin, 'dashboard');
  await admin.send('Emulation.setDeviceMetricsOverride', {width:320,height:720,deviceScaleFactor:1,mobile:true});
  await admin.send('Emulation.setEmulatedMedia', { features:[{name:'prefers-color-scheme', value:'light'}] });
  assert.ok(await admin.run('document.documentElement.scrollWidth <= innerWidth'), 'no horizontal overflow at 320px');
  await capture(admin, 'dashboard-mobile');
  await adminRecovery();
  console.log('PASS management UI, 320px, backup download and import in a separate directory');
  assert.equal(await admin.run('JSON.stringify(localStorage) + JSON.stringify(sessionStorage)'), '{}{}');
  await admin.run(`document.querySelectorAll('#cars input:not(:checked)').forEach(i=>i.click())`);
  await checkFullDefaults();
  await admin.click('#make-code');
  await until(admin, '!!document.querySelector("#invitation").value', 'pair code');
  const code = await admin.run('document.querySelector("#invitation").value');
  await admin.click('#lock');
  assert.equal(await admin.run('document.querySelector("#invitation").value'), '');
  phone = await browser('about:blank', 375, 812);
  await phone.send('Network.enable');
  await phone.send('Network.setBlockedURLs', { urls: ['https://*', 'http://*.leapmotor.com/*', 'http://*.leapmotor.cn/*'] });
  await phone.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' });
  const studio = studioDirect && await (await import('./browser-studio-gateway.mjs')).studioGateway(phone, { origin, base, packaged });
  const fillPairing = async (value, records = false, reject = true) => {
    if (studio) return studio.fill(value, records, reject);
    await press('Docker');
    await input(phone, '#backend-address', base);
    await input(phone, '#backend-code', value);
  };
  if (process.argv.includes('--bluetooth-records') || process.argv.includes('--harmony-records')) {
    const operations = [];
    phone.on('Network.requestWillBeSent', ({ request }) => {
      const prefix = base + '/api/v1/';
      if (request.method === 'POST' && request.url.startsWith(prefix)) operations.push(request.url.slice(prefix.length));
    });
    const check = process.argv.includes('--harmony-records') ? (await import('./backend-harmony-records.mjs')).checkHarmonyRecords
      : (await import('./browser-ios-bluetooth.mjs')).checkIOSBluetooth;
    return check(phone, { url: base, code, vin: 'TEST0000000000002', operations });
  }
  const controls = [], fullOperations = [];
  let sentPhoneKey = false;
  phone.on('Network.requestWillBeSent', ({ request }) => {
    if (request.method !== 'POST' || !request.url.startsWith(base + '/api/v1/')) return;
    const op = request.url.slice((base + '/api/v1/').length);
    fullOperations.push(op);
    if (op === 'pair') sentPhoneKey ||= 'phone_key' in JSON.parse(request.postData);
    if (!['control/submit', 'control/status'].includes(op)) return;
    const params = JSON.parse(request.postData);
    controls.push({ kind: params.command?.kind || 'status', id: params.request_id });
  });
  if (harmony) await (await import('./backend-native-lan.mjs')).installHarmonyServer(phone, base);
  await phone.navigate(origin + '/#/login');
  if (harmony) assert.equal(await phone.run('window.CapacitorCustomPlatform?.name'), 'openharmony');
  await press('连接个人后端');
  await fillPairing(code);
  await press('验证并查看车辆');
  await shows(phone, '确认授权范围');
  await shows(phone, '配对不会自动开通蓝牙钥匙');
  assert.ok(await phone.run(`(() => {
    const cars = [...document.querySelectorAll('.backend-grants')];
    return cars.length === 2 && cars.every(row =>
      ['可看车况','可控车','可定位','可读里程','可读车图和媒体','可查询蓝牙资格'].every(text => row.innerText.includes(text)));
  })()`));
  assert.equal(sentPhoneKey, false, 'browser pairing has no Android installation key');
  await shows(phone, '后端记录 · 采集中');
  await capture(phone, 'review');
  await press('确认连接');
  await until(phone, 'document.querySelectorAll(".vcard").length === 2', 'vehicle selection');
  await phone.run('document.querySelectorAll(".vcard")[1].click()');
  await press('进入车辆');
  await press('稍后设置');
  await lockEnabled(phone, true, 'vehicle state');
  await checkBackendSession(phone, packaged);
  await capture(phone, 'paired');
  await checkVehicleClocks(phone);
  const beforeSettings = fullOperations.length;
  await phone.run('location.hash="/records-source"');
  await shows(phone, '后端记录 · 采集中');
  assert.ok(fullOperations.slice(beforeSettings).includes('vehicles'), 'settings check the current vehicle list');
  await shows(phone, '最近有效采样');
  await capture(phone, 'recording-active');
  await phone.run('location.hash="/home"');
  await homeReady(phone);
  await checkDisplay(true, true);
  assert.ok(fullOperations.includes('media/manifest'));
  if (studio) await studio.rejectedControl();
  await phone.click(homeLock);
  await input(phone, '[aria-label="零跑操作密码"]', '246810');
  await press('确认发送');
  await shows(phone, '车门未锁');
  await until(phone, '!document.querySelector("dialog[open]")', 'confirmed');
  let expectedSubmits = 1;
  if (process.argv.includes('--controls')) {
    const { checkSharedControls } = await import('./backend-control-ui.mjs');
    expectedSubmits = await checkSharedControls(phone, 'server', '246810', controls, packaged);
  }
  if (process.argv.includes('--devices')) {
    const { checkDevices } = await import('./backend-devices.mjs');
    await checkDevices({ primary: phone, base, origin, admin: testAdmin });
  }
  await phone.run('location.hash="/records"');
  await showsSeedTrip(phone);
  await capture(phone, 'trips');
  await phone.run('location.hash="/records?tab=charges"');
  await shows(phone, 'kWh');
  await until(phone, 'document.body.innerText.includes("AC") || document.body.innerText.includes("交流")', 'simulated AC session');
  await capture(phone, 'charges');
  const transfer = packaged ? null : await startTransfer();
  await verifyHistory(phone, data, repository);
  await phone.run('location.hash="/records?tab=charges"');
  await shows(phone, 'kWh');
  await stop();
  await start();
  if (!packaged) {
    await phone.reload();
    await shows(phone, 'kWh');
  }
  await phone.run('location.hash="/home"');
  await homeReady(phone);
  await phone.click(homeRefresh);
  await shows(phone, '70%');
  assert.ok(!await phone.run('JSON.stringify(localStorage).includes(' + JSON.stringify(code) + ')'));
  await input(admin, '#admin', testAdmin);
  await admin.click('#unlock button');
  await until(admin, 'document.querySelectorAll("#devices .card").length===1', 'authorized phone');
  await admin.run('window.confirm=()=>true');
  await phone.run('location.hash="/vehicle-access"');
  await shows(phone, '后端已允许本机控车');
  for (const enabled of [false, true]) {
    await editAccess('control', enabled);
    await shows(phone, enabled ? '后端已允许本机控车' : '后端未允许本机控车');
  }
  for (const [scope, location, media] of [
    ['location', false, true], ['media', false, false], ['location', true, false], ['media', true, true],
  ]) {
    await phone.run('location.hash="/vehicle-access"');
    await shows(phone, '后端已允许本机控车');
    await editAccess(scope, scope === 'location' ? location : media);
    const before = fullOperations.filter(op => op.startsWith('media/')).length;
    await checkDisplay(location, media);
    if (location) {
      await phone.click('.map-card [aria-label=驻车照片]');
      await shows(phone, media ? '当前数据源暂无驻车照片' : '后端未授权车图和媒体');
      await phone.click('.parking-photo-sheet [aria-label="关闭"]');
      await until(phone, '!document.querySelector("dialog[open]")', 'parking sheet closed');
    }
    if (!media) assert.equal(fullOperations.filter(op => op.startsWith('media/')).length, before);
  }
  assert.ok(fullOperations.includes('media/parking'));
  assert.equal(fullOperations.filter(op => op === 'pair').length, 1);
  assert.ok(!fullOperations.some(op => op.startsWith('bluetooth/') && op !== 'bluetooth/status'));
  assert.equal(controls.filter(row => row.kind !== 'status').length, expectedSubmits);
  if (studio) await studio.verify(expectedSubmits);
  console.log('PASS paired device control, location and media edited independently, retained phone and other vehicle, no key enrollment');
  await admin.click('#devices button');
  await shows(admin, '设备授权已撤销');
  await phone.click(homeRefresh);
  await shows(phone, '本机授权已失效');
  assert.equal(await phone.run('document.body.innerText.includes("原因待确认")'), false);
  if (packaged) {
    if (harmony) {
      const bridge = await phone.run('window.testLANBridge()');
      assert.ok(bridge.messages > 0);
      assert.deepEqual([bridge.saves, bridge.files, bridge.rejected], [1, 0, 0]);
    }
    assert.deepEqual(phone.errors, []);
    assert.deepEqual(admin.errors, []);
    assert.equal(controls.filter(row => row.kind !== 'status').length, expectedSubmits);
    console.log('PASS packaged UI, simulated service restart, archive export and revocation');
    return;
  }
  await phone.run('location.hash="/vehicles"');
  await phone.reload();
  await shows(phone, '本机授权已失效');
  await shows(phone, '检查连接');
  assert.equal(await phone.run('location.hash'), '#/backend');
  assert.deepEqual(phone.errors, []);
  assert.deepEqual(admin.errors, []);
  assert.equal(controls.filter(row => row.kind !== 'status').length, expectedSubmits);
  console.log('PASS standalone admin, pairing, second car, mock control, records, restart, device revocation');
  if (studio && !process.argv.includes('--records')) return;

  // A direct-login test double has a different vehicle ID but the same VIN. The HTTP
  // backend is real; a history-purpose invitation must narrow an over-broad grant.
  await admin.run(`document.querySelectorAll('#cars input')[1].click()`);
  await checkFullDefaults();
  await admin.click('#make-code');
  await until(admin, '!!document.querySelector("#invitation").value', 'record-only code');
  const recordsCode = await admin.run('document.querySelector("#invitation").value');
  await admin.click('#lock');
  await press('断开这部手机');
  await press('断开连接');
  await until(phone, '!!document.querySelector("#login-phone")', 'return to direct sign in');
  const operations = [];
  phone.on('Network.requestWillBeSent', event => {
    if (event.request.method === 'POST' && event.request.url.startsWith(base + '/api/v1/'))
      operations.push(event.request.url.slice((base + '/api/v1/').length));
  });
  await openPhoneRecords(phone, origin, 'TEST0000000000002');
  await receiveTransfer(transfer);
  console.log('PASS local history transfer via cold session, amount retained, wrong and replayed codes rejected');
  await fillPairing(recordsCode, true);
  await checkHybrid(phone, operations, 'hybrid');
  if (studio) await studio.rotate(true);
  await phone.run('location.hash="/records?tab=charges"');
  await shows(phone, '23.45');
  await until(phone, 'document.querySelectorAll(".trip-row").length===1', 'one merged session');
  await checkHistoryGrant(false);
  await disconnectRecords(phone, operations);
  console.log('PASS direct phone login + real HTTP records-only service, same VIN, narrowed grants, retained control session and phone source');

  // Keep the first vehicle recording. This phone should see the second car is paused even
  // when the global service, phone control, and the existing history are all working.
  await toggleSecondRecorder(false);
  await admin.run(`document.querySelectorAll('#cars input')[1].click();
    if (!document.querySelector('#scopes [value=control]').checked) document.querySelector('#scopes [value=control]').click();
    document.querySelector('#history-purpose').click();`);
  assert.ok(await admin.run(`['control','media','bluetooth','bluetooth_key'].every(scope => {
    const el = document.querySelector('#scopes [value='+scope+']'); return el.disabled && !el.checked;
  }) && document.querySelector('#scopes [value=mileage]:checked:disabled') !== null &&
    document.querySelector('#scopes [value=location]:enabled:not(:checked)') !== null`));
  await admin.click('#scopes [value=location]');
  await admin.click('#make-code');
  await until(admin, '!!document.querySelector("#invitation").value', 'mandatory history code');
  const exclusive = await admin.run('document.querySelector("#invitation").value');
  await admin.click('#lock');
  await phone.run('location.hash="/backend?use=full"');
  await fillPairing(exclusive, false, false);
  await press('验证并查看车辆');
  await shows(phone, '这是记录专用配对码');
  await press('仅同步记录');
  if (studio) await fillPairing(exclusive, true, false);
  else await input(phone, '#backend-code', exclusive);
  operations.length = 0;
  await checkHybrid(phone, operations, 'hybrid-recording-off');
  await checkHistoryGrant(true);
  await phone.run('location.hash="/records-source"');
  await shows(phone, '后端记录 · 未开启');
  await shows(phone, '仍可同步已有记录');
  await capture(phone, 'recording-off');
  await toggleSecondRecorder(true);
  await phone.run('location.hash="/records"');
  const refresh = '[data-pull-refresh][aria-label="刷新记录"]:enabled';
  await until(phone, `!!document.querySelector('${refresh}')`, 'records ready');
  const beforePull = operations.length;
  await phone.click(refresh);
  await until(phone, `!!document.querySelector('${refresh}')`, 'record pull completed');
  assert.ok(operations.slice(beforePull).includes('vehicles'), 'record pull checks the recorder');
  await phone.run('location.hash="/records-source"');
  await until(phone, '/后端记录 · (采集中|等待采集)/.test(document.body.innerText)', 'recorder re-enabled without re-pairing');
  await disconnectRecords(phone, operations);
  if (studio) await studio.verify(expectedSubmits);
  console.log('PASS explicit history location without direct control rights, mandatory records code preserved and paused car still shows history');
}
try {
  await run();
} finally {
  await Promise.allSettled([phone?.close(), admin?.close()]);
  await stop();
  await rm(data, { recursive: true, force: true });
}
