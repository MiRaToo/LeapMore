import assert from 'node:assert/strict';
import { browser, wait } from './cdp.mjs';

function installFixture() {
  const vehicle = { id: 'car', vin: 'TEST0000000000000', model: 'C10', carType: 'C10', boundOwner: true };
  const expiresAt = Date.now() + 86400000;
  const credentials = { account: { userId: 'owner', token: 'fixture', expiresAt }, deviceId: 'fixture', vehicles: [vehicle],
    car: { accessToken: 'fixture'.repeat(12), hkdfKeyHex: 'ab'.repeat(16), expiresAt } };
  localStorage.setItem('leapmore.mode', '"cloud"');
  localStorage.setItem('leapmore.activeVehicle', JSON.stringify(vehicle.id));
  const methods = {
    LeapVault: ['get', 'set', 'remove'], CapacitorHttp: ['request'], App: ['addListener', 'removeListener', 'getLaunchUrl', 'getInfo'],
    VehicleBluetooth: ['getSession', 'getPassiveKey', 'connectKey', 'selectKeyDevice', 'disconnectKey', 'getKeyDiagnostics', 'addListener', 'removeListener'],
    LeapSettings: ['checkBluetooth', 'setEdgeBackEnabled', 'saveText', 'saveCsv'],
  };
  const listeners = new Map();
  const key = { enabled: true, pending: true, firstDiscovery: true, running: true, autoUnlock: true, autoLock: true };
  const candidates = ['111111', '222222'].map(end => ({ name: '车辆蓝牙', id: '00000000-0000-4000-8000-000000' + end }));
  const selections = window.selections = [];
  const disconnected = window.disconnected = [];
  let session = {}, attempt;
  window.webkit = { messageHandlers: { bridge: {} } };
  window.Capacitor = {
    PluginHeaders: Object.entries(methods).map(([name, list]) => ({ name, methods: list.map(name =>
      ({ name, rtype: name === 'addListener' ? 'callback' : 'promise' })) })),
    nativeCallback(plugin, method, options, cb) {
      const id = crypto.randomUUID();
      if (plugin === 'VehicleBluetooth' && options.eventName === 'keyCandidates') listeners.set(id, cb);
      return id;
    },
    async nativePromise(plugin, method, options) {
      if (plugin === 'LeapSettings') {
        if (method === 'checkBluetooth') return { state: 'ready', permission: 'granted' };
        if (method === 'saveText' || method === 'saveCsv') window[method] = options.text;
        return { saved: true };
      }
      if (plugin === 'LeapVault' && options.key === 'leapmotor-session') return { value: JSON.stringify(credentials) };
      if (plugin === 'CapacitorHttp') {
        const data = options.url.endsWith('/vehicle/list') ? { bindcars: [{ ...vehicle, carId: vehicle.id }] } : [];
        return { status: 200, data: { code: 0, data } };
      }
      if (plugin !== 'VehicleBluetooth') return {};
      if (method === 'removeListener') listeners.delete(options.callbackId);
      if (method === 'getPassiveKey') return key;
      if (method === 'getSession') return session;
      if (method === 'getKeyDiagnostics') {
        if (options.vin !== vehicle.vin || options.accountId !== 'owner') throw Error('错误的诊断范围');
        return { runs: [{ at: Date.now(), automatic: false, sessionId: 'private-session', events: [
          { ms: 0, step: '已收到设备选择', id: 'private-device' },
          { ms: 1, step: '已向系统发起蓝牙连接' },
          { ms: 245, step: '无法连接车辆蓝牙。', code: 7, error: 'private-error' },
        ] }] };
      }
      if (method === 'connectKey') return new Promise((resolve, reject) => {
        attempt = { ...options, resolve, reject };
        for (const listener of listeners.values()) listener({ sessionId: options.sessionId, candidates });
      });
      if (method === 'disconnectKey' && attempt?.sessionId === options.sessionId) {
        disconnected.push(options.sessionId);
        attempt.reject(Error('蓝牙连接已关闭。'));
      }
      if (method === 'selectKeyDevice') {
        selections.push(options);
        if (options.sessionId !== attempt.sessionId) throw Error('错误的会话');
        if (selections.length === 1) throw Error('蓝牙设备列表已失效，请重新扫描。');
        return new Promise(resolve => { window.acceptSelection = resolve; });
      }
    },
  };
  window.timeoutKey = () => attempt.reject(Error('连接车辆蓝牙超时，请靠近车辆后重试。'));
  window.confirmKey = () => {
    key.pending = key.firstDiscovery = false;
    session = { ...attempt, connected: true, authenticated: true, features: ['key'], passiveKey: key };
    attempt.resolve(session);
  };
}

const b = await browser('about:blank', 390, 844);
async function until(check) {
  for (let i = 0; i < 100; i++) {
    if (await b.run(check)) return;
    await wait(50);
  }
  throw Error(check + '\n' + await b.run('document.body.innerText') + '\n' + b.errors.join('\n'));
}
const sheet = '.bluetooth-key-card dialog[open]';
async function choose() {
  await until(`document.querySelectorAll('${sheet} .row').length === 2`);
  await wait(300);
  const point = await b.run(`(() => {
    const rect = document.querySelectorAll('${sheet} .row')[1].getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  })()`);
  await b.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
  await b.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}
try {
  await b.send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + installFixture.toString() + ')()' });
  await b.navigate((process.env.LEAPMORE_DEMO_ORIGIN ?? 'http://127.0.0.1:5175/') + '#/home?panel=control');
  await until('!!document.querySelector(\'.control-menu [aria-label="蓝牙钥匙"]\')');
  await b.click('.control-menu [aria-label="蓝牙钥匙"]');
  await until('document.body.innerText.includes("手动选择本车蓝牙")');
  await b.click('.bluetooth-key-card > .row');
  await choose();
  await until(`document.body.innerText.includes('列表已失效') && !!document.querySelector('${sheet} .btn.accent')`);
  assert.equal(await b.run('window.disconnected[0] === window.selections[0].sessionId'), true);
  await b.click(sheet + ' .btn.accent');
  await choose();
  await until('window.selections.length === 2');
  const status = `document.querySelector('${sheet} [role=status]')?.innerText`;
  await until(`${status}?.includes('连接') && ${status}?.includes('222222')`);
  await b.run('window.acceptSelection()');
  await wait(100);
  assert.match(await b.run(status), /222222/);
  assert.equal(await b.run(`document.querySelectorAll('${sheet} button.row:enabled').length`), 0);
  await b.click(sheet + ' .btn.secondary');
  await until(`document.body.innerText.includes('已取消') && !!document.querySelector('${sheet} .btn.accent')`);
  await b.click(sheet + ' .btn.accent');
  await choose();
  await until('window.selections.length === 3');
  await b.run('window.acceptSelection(); window.timeoutKey()');
  await until(`document.body.innerText.includes('连接车辆蓝牙超时') && !!document.querySelector('${sheet} .btn.accent')`);
  await b.click(sheet + ' .btn.accent');
  await choose();
  await until('window.selections.length === 4');
  await b.run('window.acceptSelection(); window.confirmKey()');
  await until(`!document.querySelector('${sheet}') && document.body.innerText.includes('蓝牙已连接')`);
  const selections = await b.run('window.selections');
  assert.equal(new Set(selections.map(s => s.sessionId)).size, 4);
  assert.ok(selections.every(s => s.candidateId.endsWith('222222')));
  await b.run('location.hash = "/states"');
  await until(`document.querySelector('.bluetooth-diagnostics summary')?.innerText.includes('系统错误码 7')`);
  await b.click('.bluetooth-diagnostics summary');
  await until(`document.body.innerText.includes('已向系统发起蓝牙连接')`);
  await b.click('.diagnostic-pair .ink-button');
  for (const [format, saved] of [['TXT', 'saveText'], ['CSV', 'saveCsv']]) {
    await until(`!!document.querySelector('.diagnostic-exports button:not(:disabled)')`);
    await b.click('[aria-label="导出诊断报告（' + format + '）"]');
    await until('!!window.' + saved);
    const report = await b.run('window.' + saved);
    assert.match(report, /bluetooth\.1\.2.*已向系统发起蓝牙连接/);
    assert.match(report, /245 ms.*系统错误码 7/);
    assert.doesNotMatch(report, /private-|TEST0000000000000/);
  }
  assert.deepEqual(b.errors, []);
  console.log('iOS Bluetooth selection, retry, cancellation, timeout, confirmation and diagnostic exports passed');
} finally { await b.close(); }
