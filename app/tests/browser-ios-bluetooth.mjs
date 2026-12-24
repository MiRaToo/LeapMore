import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { pairNativeRecords, verifyNativeRecords, shows } from './backend-integration.mjs';
import { browser, wait } from './cdp.mjs';

export function installFixture(records) {
  const vehicle = { id: 'car', vin: records?.vin ?? 'TEST0000000000000', model: 'C10', carType: 'C10', boundOwner: true };
  const expiresAt = Date.now() + 86400000;
  const credentials = { account: { userId: 'owner', token: 'fixture', expiresAt }, deviceId: 'fixture', vehicles: [vehicle],
    car: { accessToken: 'fixture'.repeat(12), hkdfKeyHex: 'ab'.repeat(16), expiresAt } };
  localStorage.setItem('leapmore.mode', '"cloud"');
  localStorage.setItem('leapmore.activeVehicle', JSON.stringify(vehicle.id));
  const vault = new Map([['leapmotor-session', JSON.stringify(credentials)]]);
  if (records) localStorage.setItem('leapmore.source', '"phone"');
  const methods = {
    Browser: ['addListener', 'removeListener', 'close'],
    LeapVault: ['get', 'set', 'remove'], CapacitorHttp: ['request'], App: ['addListener', 'removeListener', 'getLaunchUrl', 'getInfo'],
    VehicleBluetooth: ['getSession', 'getPassiveKey', 'connectKey', 'selectKeyDevice', 'disconnectKey', 'getKeyDiagnostics',
      'enrollKey', 'disableKey', 'addListener', 'removeListener'],
    LeapSettings: ['checkBluetooth', 'setEdgeBackEnabled', 'saveText', 'saveCsv'],
  };
  const listeners = new Map();
  const key = { enabled: true, pending: true, firstDiscovery: true, connectionIssue: true, running: true, autoUnlock: true, autoLock: true };
  const candidates = ['111111', '222222'].map(end => ({ name: '车辆蓝牙', id: '00000000-0000-4000-8000-000000' + end }));
  const selections = window.selections = [];
  const disconnected = window.disconnected = [];
  const migration = window.migration = [];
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
      if (plugin === 'LeapVault') {
        if (method === 'set') vault.set(options.key, options.value);
        if (method === 'remove') vault.delete(options.key);
        if (method === 'get') return { value: vault.get(options.key) };
        return {};
      }
      if (plugin === 'CapacitorHttp') {
        const url = new URL(options.url);
        const path = url.pathname;
        if (records && url.origin === records.url && url.hostname === '127.0.0.1' && path.startsWith('/api/')) {
          const response = await fetch(url, { method: options.method, headers: options.headers,
            body: options.data == null ? undefined : JSON.stringify(options.data), credentials: 'omit', redirect: 'error' });
          return { status: response.status, data: await response.json() };
        }
        let data = path.endsWith('/vehicle/list') ? { bindcars: [{ ...vehicle, carId: vehicle.id }] } : [];
        if (path.endsWith('/getCarRoute')) data = { vin: vehicle.vin, appCenter: 'https://fixture.leapmotor.com' };
        if (path.endsWith('/syncBluetoothKeys')) {
          migration.push('sync');
          data = { bluetoothKey: { vin: vehicle.vin, ecdhPublicKey: 'fixture', passwordCard: 'fixture', plainText: 'fixture', signResult: 'fixture' } };
        }
        if (path.endsWith('/commonConfig')) data = { vin: vehicle.vin, config: { 4: { mac: '123456789abc' } } };
        return { status: 200, data: { code: 0, data } };
      }
      if (plugin !== 'VehicleBluetooth') return {};
      if (method === 'removeListener') listeners.delete(options.callbackId);
      if (method === 'getPassiveKey') return key;
      if (method === 'getSession') return session;
      if (method === 'disableKey') {
        migration.push('remove');
        return Object.assign(key, { enabled: false, paused: false });
      }
      if (method === 'enrollKey') {
        if (options.deviceId !== credentials.deviceId || options.accountId !== 'owner' ||
            options.vin !== vehicle.vin || options.zone !== 'near' || options.autoUnlock || !options.autoLock) {
          throw Error('直连钥匙目标或设置不匹配。');
        }
        migration.push('save');
        return Object.assign(key, { enabled: true, paused: false, pending: true, vin: vehicle.vin, accountId: 'owner' });
      }
      if (method === 'getKeyDiagnostics') {
        if (options.vin !== vehicle.vin || options.accountId !== 'owner') throw Error('错误的诊断范围');
        return { runs: [{ at: Date.now(), automatic: false, sessionId: 'private-session', events: [
          { ms: 0, step: '已收到设备选择', id: 'private-device' },
          { ms: 1, step: '已向系统发起蓝牙连接' },
          { ms: 2, step: 'private-session-url', value: 'private-device' },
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
  window.returnToDirect = () => {
    session = {};
    Object.assign(key, { enabled: false, pending: false, firstDiscovery: false, running: false, paused: true,
      autoUnlock: false, autoLock: true, zone: 'near' });
    location.hash = '/home?panel=control';
  };
  window.confirmKey = () => {
    key.pending = key.firstDiscovery = key.connectionIssue = false;
    session = { ...attempt, connected: true, authenticated: true, features: ['key'], passiveKey: key };
    attempt.resolve(session);
  };
}

export async function checkIOSBluetooth(b, records) {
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
    // Wait for the touch target to settle even while the recordings screen is busy.
    let point;
    const probe = `(() => {
      const row = document.querySelectorAll('${sheet} .row')[1];
      if (!row) return null;
      const rect = row.getBoundingClientRect();
      const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
      return row.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
    })()`;
    let stable = 0;
    for (let i = 0; i < 35 && stable < 3; ++i) {
      await wait(100);
      const next = await b.run(probe);
      stable = next && point && Math.abs(point.y - next.y) < 0.1 && Math.abs(point.x - next.x) < 0.1 ? stable + 1 : 0;
      point = next;
    }
    assert.ok(point && stable === 3, 'second Bluetooth device visible and tappable');
    await b.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await b.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }
  const origin = new URL(process.env.LEAPMORE_DEMO_ORIGIN ?? 'http://127.0.0.1:5175/').origin;
  assert.ok(['127.0.0.1', 'localhost'].includes(new URL(origin).hostname));
  if (records) assert.equal(new URL(records.url).hostname, '127.0.0.1');
  const fixture = records ? { url: records.url, vin: records.vin } : null;
  await b.send('Network.enable');
  await b.send('Network.setBlockedURLs', { urls: ['https://*', 'http://*.leapmotor.com/*', 'http://*.leapmotor.cn/*'] });
  await b.send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + installFixture.toString() + ')(' + JSON.stringify(fixture) + ')' });
  await b.navigate(origin + (records ? '/#/records-source' : '/#/home?panel=control'));
  if (records) {
    await pairNativeRecords(b, records);
    await verifyNativeRecords(b);
    await b.run('location.hash="/home?panel=control"');
  }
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
  await until(`!document.querySelector('${sheet}') && !!document.querySelector('.bluetooth-key-card [aria-checked=true]') && !document.body.innerText.includes('手动选择本车蓝牙')`);
  const selections = await b.run('window.selections');
  assert.equal(new Set(selections.map(s => s.sessionId)).size, 4);
  assert.ok(selections.every(s => s.candidateId.endsWith('222222')));
  await b.run('location.hash = "/states"');
  await until(`document.querySelector('.bluetooth-diagnostics summary')?.innerText.includes('系统错误码 7')`);
  await b.click('.bluetooth-diagnostics summary');
  await until(`document.body.innerText.includes('已向系统发起蓝牙连接')`);
  await b.click('.diagnostic-pair [aria-haspopup="dialog"]');
  for (const [format, saved] of [['TXT', 'saveText'], ['CSV', 'saveCsv']]) {
    await until(`!!document.querySelector('.diagnostic-exports button:not(:disabled)')`);
    await b.click('[aria-label="导出诊断报告（' + format + '）"]');
    await until('!!window.' + saved);
    const report = await b.run('window.' + saved);
    assert.match(report, /bluetooth\.1\.2.*已向系统发起蓝牙连接/);
    assert.match(report, /245 ms.*系统错误码 7/);
    assert.match(report, /bluetooth\.app\..*连接与设置/);
    if (records) {
      assert.match(report, /service\.check.*ok/);
      assert.match(report, /service\.scope.*history/);
      assert.match(report, /service\.recording\.archiveReady/);
      assert.doesNotMatch(report, /service\.bluetooth\.|service\.viewActive/);
    }
    assert.doesNotMatch(report, /private-|TEST0000000000000/);
  }
  if (records) {
    await b.run('location.hash="/records?tab=charges"');
    await shows(b, 'kWh');
    assert.equal(await b.run('JSON.parse(localStorage.getItem("leapmore.mode"))'), 'cloud');
    assert.deepEqual(await b.run('window.migration'), []);
    assert.ok(records.operations.includes('pair') && records.operations.includes('history/trips/list') &&
      records.operations.includes('history/charging/history'));
    assert.ok(records.operations.includes('diagnostics/summary'));
    assert.ok(records.operations.every(op => ['info', 'pair', 'vehicles', 'diagnostics/summary'].includes(op) || op.startsWith('history/')), '仅允许配对、版本信息、已授权的只读操作及历史同步');
    assert.deepEqual(b.errors, []);
    console.log('PASS records-only', records.ha_token ? 'HA' : 'HTTP',
      'simulated iOS direct Bluetooth picker, four touch attempts, cancel, timeout, connect, diagnostics and retained history');
    return;
  }
  // Returning to direct mode alone never resumes an automatic key. The user
  // must either remove the local record or request a new direct certificate.
  for (const action of ['remove', 'enroll']) {
    await b.run('window.returnToDirect()');
    await until(`document.querySelector('.control-menu [aria-label="蓝牙钥匙"]') !== null`);
    await b.click('.control-menu [aria-label="蓝牙钥匙"]');
    await until(`document.body.innerText.includes("移除已暂停的钥匙")`);
    assert.equal(await b.run(`document.querySelector('.bluetooth-key-card [role=switch]').getAttribute('aria-checked')`), 'false');
    assert.equal(await b.run(`document.querySelector('.bluetooth-key-card [aria-label="感应区设置"]').disabled`), true);
    if (action === 'remove') {
      await b.click('.bluetooth-key-card > .row');
      await until(`!!document.querySelector('${sheet} .btn.accent')`);
      await b.click(sheet + ' .btn.accent');
      await until(`document.body.innerText.includes("未变更车端设置")`);
      assert.deepEqual(await b.run('window.migration'), ['remove']);
      await b.run('location.hash="/states"');
      await until(`!!document.querySelector('.bluetooth-diagnostics summary')`);
    } else {
      await b.click('.bluetooth-key-card [role=switch]');
      await until(`document.querySelector('${sheet} .btn.accent')?.innerText.includes('重新开通')`);
      assert.deepEqual(await b.run('window.migration'), ['remove']);
      await b.click(sheet + ' .btn.accent');
      await until(`!document.querySelector('${sheet}') && !!document.querySelector('.bluetooth-key-card [aria-checked=true]')`);
      assert.deepEqual(await b.run('window.migration'), ['remove', 'sync', 'save']);
      assert.doesNotMatch(await b.run('document.body.innerText'), /本机已保存钥匙|蓝牙未连接|本机授权至|连接本车蓝牙/);
      assert.doesNotMatch(await b.run('document.body.innerText'), /蓝牙已连接|待近车认证/);
      assert.equal(await b.run(`document.querySelector('.bluetooth-key-card [role=switch]').getAttribute('aria-checked')`), 'true');
      await b.click('.bluetooth-key-card [aria-label="解闭锁方式"]');
      await until(`document.querySelector('${sheet} .btn.accent')?.innerText.includes('应用到车辆')`);
      assert.deepEqual(await b.run('window.migration'), ['remove', 'sync', 'save']);
    }
  }
  assert.deepEqual(b.errors, []);
  console.log('iOS Bluetooth selection, retry, cancellation, timeout, confirmation, diagnostic exports and paused migration passed');
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const b = await browser('about:blank', 390, 844);
  try { await checkIOSBluetooth(b); }
  finally { await b.close(); }
}
