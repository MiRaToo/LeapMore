// UI helpers for loopback-only service integration against synthetic accounts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { wait } from './cdp.mjs';
import { autoSwitch, checked, phoneSwitch, sourceIs, syncSwitch } from './record-sources.mjs';

export const homeLock = '.hero-actions button[aria-label*="车门"]';
export const homeRefresh = 'button[aria-label="刷新车况"]';
export async function homeReady(phone) {
  await until(phone, '!!document.querySelector(".hero-state") && !!document.querySelector(".hero-tire") && !!document.querySelector(".lock-state:not(button)")', 'home vehicle readings');
}
export async function lockEnabled(phone, expected, label) {
  await homeReady(phone);
  await until(phone, `!!document.querySelector('${homeLock}:enabled') === ${expected}`, label);
}
export async function checkVehicleClocks(phone) {
  await phone.run('location.hash="/backend"');
  await shows(phone, '后端接收');
  assert.deepEqual(await phone.run('[...document.querySelectorAll(".connection-times dt")].map(el=>el.textContent)'), ['车辆上报', '后端接收']);
  assert.equal(await phone.run('document.querySelectorAll(".connection-times dd").length'), 2);
  assert.ok(await phone.run('!!document.querySelector(".connection-status")'));
  assert.equal(await phone.run('document.body.innerText.includes("最近有效采样")'), false);
}

export async function verifyHistory(phone, data, repository, screenshot = 'history-export') {
  const press = label => pressButton(phone, label);
  const dir = await mkdtemp(join(data, 'archive-'));
  await phone.send('Page.setDownloadBehavior', {behavior:'allow', downloadPath:dir});
  await phone.run('location.hash="/data-management"');
  await shows(phone, '导出后端历史档案');
  await phone.click('button[aria-label="导出后端历史档案"]');
  await press('同步并核对');
  await until(phone, '/已核对|未能获取完整档案|不一致/.test(document.body.innerText)', 'archive validation');
  await shows(phone, '已核对');
  await capture(phone, screenshot);
  await press('保存档案');
  let downloaded;
  for (let i = 0; i < 100 && !downloaded; i++) {
    downloaded = (await readdir(dir)).find(name => /^leapmore-archive-\d{8}-\d{6}\.txt$/.test(name));
    if (!downloaded) await wait(100);
  }
  assert.ok(downloaded);
  const file = join(dir, downloaded);
  assert.equal((await readdir(dir)).length, 1);
  const check = () => spawnSync(process.env.LEAPMORE_PYTHON || 'python3',
    ['-B', join(repository, 'tools', 'check_history_export.py'), file], {encoding:'utf8'});
  const verified = check();
  assert.equal(verified.status, 0, verified.stderr);
  const counts = JSON.parse(verified.stdout);
  assert.ok(counts.samples > 0 && counts.trips && counts.charges && counts.links && counts.events);
  const original = await readFile(file, 'utf8');
  assert.doesNotMatch(original, /TEST0|observation_id|vehicle_id|vin|latitude|longitude|legacy_record|secret|authoriz|cursor/i);
  await writeFile(file, original.replace('leapmore-history', 'leapmore-corrupt'));
  assert.equal(check().status, 1);
  await writeFile(file, original.slice(0, -12));
  assert.equal(check().status, 1);
  await phone.send('Page.setDownloadBehavior', {behavior:'default'});
  console.log('PASS archive download, offline verification, no raw identifiers, corrupt and truncated files rejected',
    counts.samples, counts.trips, counts.charges, counts.links, counts.events);
  return counts;
}

// A browser serving a signed or unsigned package has no source modules and keeps
// its credential vault only in memory. Cold launches are covered on the devices.
export async function checkBackendSession(phone, packaged) {
  if (!packaged) {
    assert.equal(await phone.run('import("/src/platform/secure.ts").then(async p => !!await p.secureGet("leapmotor-session"))'), false);
    return;
  }
  assert.ok(await phone.run(`[...document.scripts].some(s => /\\/assets\\/index-[\\w-]+\\.js$/.test(s.src))`),
    'The mobile bundle must be served directly, without a dev server');
  assert.equal(await phone.run(`/leapmotor-session|leapmore-backend/.test(JSON.stringify([localStorage,sessionStorage]))`),
    false, 'credentials must stay out of web storage');
}

export async function until(tab, expression, label, timeout = 12_000) {
  for (const end = Date.now() + timeout; Date.now() < end;) {
    if (tab.errors.length) throw Error(tab.errors[0]);
    if (await tab.run(expression)) return;
    await wait(90);
  }
  const route = await tab.run('location.hash.split("?")[0]');
  if (route === '#/records') await capture(tab, 'stalled-records', false);
  throw Error(label + ' timed out');
}
export const shows = (tab, text) => until(tab, 'document.body.innerText.includes(' + JSON.stringify(text) + ')', text);
export async function input(tab, selector, value) {
  await until(tab, '!!document.querySelector(' + JSON.stringify(selector) + ')', selector);
  await tab.run(`(() => {
    const field = document.querySelector(${JSON.stringify(selector)});
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,${JSON.stringify(value)});
    field.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
}
export async function pressButton(phone, text) {
  const find = `[...document.querySelectorAll('button,a')].find(b => b.textContent.trim() === ${JSON.stringify(text)} && !b.disabled && b.getClientRects().length)`;
  await until(phone, '!!' + find, text);
  await phone.run(find + '.click()');
}
export async function capture(tab, name, waitForToast = true) {
  if (!process.env.LEAPMORE_PREVIEW_DIR) return;
  if (waitForToast) await until(tab, '!document.querySelector(".app-toast")', 'waiting for toast to dismiss');
  await wait(650);
  const screen = await tab.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  await writeFile(join(process.env.LEAPMORE_PREVIEW_DIR, name + '.png'), Buffer.from(screen.data, 'base64'));
}

export async function pairNativeRecords(b, { code, url, ha_token: haToken }) {
  const press = text => pressButton(b, text);
  await shows(b, '仅同步记录');
  await b.run("[...document.querySelectorAll('a,button')].find(b => b.innerText.includes('仅同步记录')).click()");
  await shows(b, '保留手机登录');
  if (haToken) {
    await press('Home Assistant');
    await press('授权 Home Assistant');
    await press('手动输入长期访问令牌');
    await input(b, '#ha-server', url);
    await input(b, '[aria-label="访问令牌"]', haToken);
    await press('连接并测试');
  } else {
    await press('Docker');
    await input(b, '#backend-address', url);
  }
  await input(b, '#backend-code', code);
  await press('配对并同步记录');
  await shows(b, '管理记录后端');
}

// The synthetic trip starts 75 minutes before the test. At the start of a
// Monday it belongs to the previous week, so use the real period picker.
export async function showsSeedTrip(tab) {
  await until(tab, '!!document.querySelector(".record-range-toggle")', 'record period');
  const today = new Date();
  if (today.getDay() === 1 && today.getHours() < 2) {
    const selected = await tab.run('document.querySelector(".record-range-toggle").getAttribute("aria-label")');
    if (selected.endsWith('本周')) {
      await tab.click('.record-range-toggle');
      await until(tab, '!!document.querySelector(".range-menu")', 'record menu');
      const period = today.getDate() === 1 ? '最近一次' : '本月';
      await tab.run('[...document.querySelectorAll(".range-menu button")].find(b => b.textContent === ' +
        JSON.stringify(period) + ').click()');
    }
  }
  await shows(tab, '3.6');
}

export async function verifyNativeRecords(b) {
  await b.run('location.hash="/records"');
  await showsSeedTrip(b);
  await b.run('location.hash="/mine/experiments"');
  await shows(b, '自动签到');
}

export async function openPhoneRecords(phone, origin, vin) {
  const press = text => pressButton(phone, text);
  await phone.navigate(origin + '/#/login');
  await until(phone, '!!document.querySelector("#login-phone")', 'direct login');
  const car = { id: 'phone-ref', vin, model: 'C10', nickname: '手机直连车辆', year: 2026,
    carType: 'C10', source: 'live', shared: true, grants: { control: true, mileage: true, location: true }, commandRights: ['110'] };
  const session = { vehicles: [car], account: { userId: 'sample', token: 'fake-direct', expiresAt: Date.now() + 3600_000 },
    car: { accessToken: 'fake-car', hkdfKeyHex: '11'.repeat(32), expiresAt: Date.now() + 3600_000 }, deviceId: 'direct-device' };
  await phone.run(`(async () => {
    await (await import('/src/platform/secure.ts')).secureSet('leapmotor-session', ${JSON.stringify(session)});
    localStorage.setItem('leapmore.activeVehicle', JSON.stringify('phone-ref'));
    localStorage.setItem('leapmore.source', JSON.stringify('phone'));
  })()`);
  await phone.reload();
  // The management window or a transfer preview may still own focus. The
  // phone starts polling only once its WebView returns to the foreground.
  await phone.send('Page.bringToFront');
  await until(phone, '!!document.querySelector(".resume-login")', 'direct session');
  const mod = await phone.run(`performance.getEntriesByType('resource')
    .find(entry => new URL(entry.name).pathname === '/src/data/cloud/LiveClient.ts').name`);
  assert.equal(new URL(mod).origin, origin);
  const fixture = `(async () => {
    if (location.origin !== ${JSON.stringify(origin)}) return;
    const { LiveVehicleClient, CarModelNotProvided } = await import(${JSON.stringify(mod)});
    window.directReads = 0;
    window.directLocked = true;
    window.directCommands = [];
    Object.assign(LiveVehicleClient.prototype, {
      getVehicles: async () => [${JSON.stringify(car)}],
      getState: async () => { window.directReads++; return {vehicleId:'phone-ref', soc:55, rangeKm:212,
        updatedAt:Date.now(), freshness:'fresh', locked:window.directLocked, isDriving:false, charging:'unplugged', tirePressureKpa:[]}; },
      sendCommand: async function(id, command, pin, signal, preparing, onVerified, expectedVin) {
        if (id !== 'phone-ref' || expectedVin !== ${JSON.stringify(vin)} || command.kind !== 'lock' || command.locked !== false)
          throw new Error('unexpected direct action');
        signal.throwIfAborted();
        const before = await this.getState(id);
        await onVerified?.();
        preparing();
        window.directCommands.push(command.kind);
        window.directLocked = command.locked;
        return {vehicleId:id, vin:expectedVin, before, msgId:'phone-fixture', sentAt:Date.now(), commandId:110};
      },
      queryCommand: async () => 'confirmed',
      getCharges: async () => [], getChargePlan: async () => null,
      get3DPackages: async () => { throw new CarModelNotProvided(); },
    });
  })()`;
  await phone.run(fixture);
  if (process.argv.includes('--sources')) await phone.send('Page.addScriptToEvaluateOnNewDocument', { source: fixture });
  await press('继续使用已登录账号');
  await until(phone, 'window.directReads>0', 'phone state');
  await phone.run('location.hash="/records-source"');
  await shows(phone, '仅同步记录');
  await phone.run("[...document.querySelectorAll('a,button')].find(b => b.innerText.includes('仅同步记录')).click()");
  await shows(phone, '保留手机登录');
}

async function checkSources(phone, operations, name) {
  const run = phone.run;
  const route = path => run('location.hash=' + JSON.stringify(path));
  const selected = 'JSON.parse(localStorage.getItem("leapmore.recordsBackend.sources"))["cloud:sample"]';
  const toggle = async (selector, key) => {
    const expected = sourceIs(key === 'phone' || key === 'hybrid', key === 'ha' || key === 'hybrid');
    await until(phone, `!!document.querySelector(${JSON.stringify(selector + ':enabled')})`, selector);
    await phone.click(selector);
    await until(phone, expected + ' && ' + selected + '===' + JSON.stringify(key), key);
    await shows(phone, '管理记录后端');
    assert.equal(await run('JSON.parse(localStorage.getItem("leapmore.mode"))'), 'cloud');
    assert.equal(await run('JSON.parse(localStorage.getItem("leapmore.source"))'), 'phone',
      'a per-account recording choice must not overwrite the legacy phone choice');
  };
  await route('/records-source');
  await shows(phone, '管理记录后端');
  await until(phone, sourceIs(true, true), 'pairing preserves phone recording and adds backend sync');
  await toggle(phoneSwitch, 'ha');
  await until(phone, checked(autoSwitch, true), 'auto sync default');
  await phone.click(autoSwitch);
  await until(phone, checked(autoSwitch, false), 'auto sync disabled');
  const reads = () => operations.filter(op => op.startsWith('history/') && op !== 'history/v1/info').length;
  const beforeReload = reads();
  await phone.reload();
  await shows(phone, '管理记录后端');
  await until(phone, checked(autoSwitch, false), 'manual mode after cold startup');
  await until(phone, 'window.directReads > 0', 'direct client restored');
  assert.equal(await run(selected), 'ha');
  assert.ok(await run(sourceIs(false, true)));
  assert.equal(reads(), beforeReload, 'manual sync must not download history at startup');
  assert.equal(operations.filter(op => op === 'pair').length, 1, 'the existing read-only grant is reused');
  await capture(phone, name + '-backend-only');
  const requests = operations.length;
  await pressButton(phone, '立即同步');
  for (let i=0; i<100 && !operations.slice(requests).some(op => op.startsWith('history/')); i++) await wait(60);
  assert.ok(operations.slice(requests).some(op => op.startsWith('history/')), 'manual sync with auto off');
  await route('/records');
  await showsSeedTrip(phone);
  await route('/home');
  await shows(phone, '55%');
  await lockEnabled(phone, true, 'phone control kept');
  await phone.click(homeLock);
  await input(phone, '[aria-label="零跑操作密码"]', '246810');
  await pressButton(phone, '确认发送');
  await shows(phone, '车门未锁');
  await until(phone, '!document.querySelector("dialog[open]")', 'direct control confirmed');
  assert.deepEqual(await run('window.directCommands'), ['lock']);
  await route('/records-source');
  await toggle(syncSwitch, 'off');
  await toggle(phoneSwitch, 'phone');
  await shows(phone, '同步暂停');
  await toggle(phoneSwitch, 'off');
  await shows(phone, '同步暂停');
  assert.equal(await run('!!document.querySelector(' + JSON.stringify(autoSwitch) + ')'), false);
  await toggle(phoneSwitch, 'phone');
  await toggle(syncSwitch, 'hybrid');
  await until(phone, checked(autoSwitch, false), 'sync setting retained');
  await phone.click(autoSwitch);
  await until(phone, checked(autoSwitch, true), 'sync setting restored');
  await route('/records?tab=charges');
  await shows(phone, 'kWh');
  assert.ok(operations.every(op => ['info', 'vehicles', 'pair'].includes(op) || op.startsWith('history/')), '仅允许配对、版本信息、已授权的只读操作及历史同步');
  assert.deepEqual(phone.errors, []);
  await route('/home');
  await shows(phone, '55%');
  console.log('PASS', name, '4 sources, reload with auto off, manual sync, retained settings and one simulated phone-only lock command');
}

export async function checkHybrid(phone, operations, name, confirmLan) {
  const press = text => pressButton(phone, text);
  assert.deepEqual(operations, []);
  await press('配对并同步记录');
  if (confirmLan) await confirmLan();
  await shows(phone, '管理记录后端');
  const mode = 'JSON.parse(localStorage.getItem("leapmore.mode"))';
  assert.equal(await phone.run(mode), 'cloud');
  assert.equal(await phone.run(`JSON.parse(localStorage.getItem('leapmore.recordsBackend.sources'))['cloud:sample']`), 'hybrid');
  await capture(phone, name);
  await phone.run('location.hash="/records"');
  await showsSeedTrip(phone);
  await phone.run('location.hash="/records?tab=charges"');
  await shows(phone, 'kWh');
  assert.ok(operations.includes('history/trips/list') && operations.includes('history/charging/history'));
  assert.ok(operations.every(op => ['info', 'vehicles', 'pair'].includes(op) || op.startsWith('history/')), '仅允许配对、版本信息、已授权的只读操作及历史同步');
  if (name === 'hybrid') assert.ok(!operations.includes('history/trips/track'));
  await phone.run('location.hash="/home"');
  await shows(phone, '55%');
  if (process.argv.includes('--sources') && name !== 'hybrid-recording-off') await checkSources(phone, operations, name);
}

export async function disconnectRecords(phone, operations) {
  const press = text => pressButton(phone, text);
  const mode = 'JSON.parse(localStorage.getItem("leapmore.mode"))';
  await phone.run('location.hash="/backend?use=records"');
  await press('断开记录后端');
  await press('断开连接');
  await shows(phone, '仅同步记录');
  assert.equal(await phone.run(mode), 'cloud');
  assert.equal(await phone.run('JSON.parse(localStorage.getItem("leapmore.source"))'), 'phone');
  assert.equal(await phone.run('import("/src/platform/secure.ts").then(async p => (await p.secureGet("leapmotor-session"))?.account.userId)'), 'sample');
  // The login view updates as soon as local access is cleared. HA still needs a fresh WS handshake.
  for (let i = 0; i < 100 && !operations.includes('devices/revoke'); i++) await wait(60);
  assert.ok(operations.includes('devices/revoke'));
  assert.deepEqual(phone.errors, []);
}
