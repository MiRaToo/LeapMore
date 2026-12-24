import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { browser, wait } from './cdp.mjs';
import { capture } from './backend-integration.mjs';

// Exercise the real backend clients with isolated WebSocket / Capacitor transports.
// No local vehicle session or key exists. Any direct client or BLE call is a failure.
export function installFixture(platform, kind, diagnostics = false) {
  const lab = window.c10Fixture;
  const url = 'https://service.invalid';
  const vehicle = { id: 'second', vin: 'TEST0000000000000', model: kind === 'server' ? 'C11' : 'T03', carType: platform === 'ios' ? 'C16' : 'B10', nickname: '测试车辆', year: 2026,
    source: 'live', shared: true, boundOwner: false, commandRights: ['110'], shareExpiresAt: 0,
    backendAccess: { bluetoothStatus:true, historyOnly:false, media:false },
    grants: { control: true, location: false, mileage: false } };
  const vehicles = [{ ...vehicle, id: 'first', vin: 'TEST0000000000001' }, vehicle];
  const backend = { kind, url, instanceId: 'fixture', deviceId: 'phone', accountScope: 'backend:fixture:phone',
    token: 'synthetic-device-test-only', vehicles };
  if (lab?.backend) Object.assign(backend, lab.backend);
  const failures = window.forbiddenCalls = [];
  const checks = window.checks = [];
  window.diagnosticReads = 0;
  localStorage.setItem('leapmore.mode', '"backend"');
  localStorage.setItem('leapmore.activeVehicle', JSON.stringify(vehicle.id));
  localStorage.setItem('leapmore.backend.source', '"off"');
  localStorage.setItem('leapmore.haSettings', JSON.stringify({ url, mappings: {}, days: 1, auto: false, auth: 'manual' }));
  window.issue = 'unsupported';
  window.metadata = lab?.metadata ?? 'none';
  window.inspections = 0;
  window.officialLaunches = 0;
  window.radioChecks = 0;
  function dispatch(op, params, validDevice) {
    if (op === 'vehicles') return { result: vehicles };
    if (op === 'state') return { result: { vehicleId: params.vehicle_ref, reportedAt: Date.now(), updatedAt: Date.now(),
      mileageAllowed: false, locationAllowed: false, controlAllowed: true,
      freshness: 'fresh', speedKmh: 0, isDriving: false, charging: 'unplugged', soc: 60, locked: true,
      tirePressureKpa: [230, 230, 230, 230] } };
    if (op === 'capabilities' || op === 'media/pictures') return { result: [] };
    if (op === 'diagnostics/read_identity') return { result: { identity: 'login' } };
    if (op === 'diagnostics/summary' && diagnostics) {
      if (!validDevice || params.vehicle_ref !== vehicle.id || Object.keys(params).length !== 1) failures.push('scope');
      window.diagnosticReads++;
      if (window.oldBackend) return { error: { code:'unsupported', message:'private-error' } };
      return { result: { version:1, at:Date.now(), historyOnly:false, check:'ok', private:backend.token,
        polling:{ intervalSeconds:6, reportedAt:Date.now()-20000, receivedAt:Date.now(), problem:'ok' },
        bluetooth:{ controlGranted:true, keyGranted:true, installationRegistered:true, doorAllowed:true },
        recent:[{ kind:'delivery', purpose:'continue', ms:367, at:Date.now(), stage:'response', result:'ok',
          steps:[{stage:'profile',ms:101}], id:'private-receipt' }] } };
    }
    if (lab && ['bluetooth/status', 'bluetooth/authorize'].includes(op)) {
      if (!validDevice || params.vehicle_ref !== vehicle.id) failures.push('bad-device-or-vehicle');
      if (op === 'bluetooth/authorize' && Object.keys(params).sort().join(',') !== 'grant_id,purpose,request_id,vehicle_ref')
        failures.push('unexpected-key-fields');
      return lab.dispatch(op, params);
    }
    if (op === 'bluetooth/status') {
      checks.push({ validDevice, params });
      return ['unsupported', 'available'].includes(window.issue)
        ? { result: { enrollment: window.issue, reason: 'private-provider-detail' } }
        : { error: { code: window.issue, message: 'private-provider-detail' } };
    }
    if (op.startsWith('control/') || op.startsWith('bluetooth/')) failures.push(op);
    return { error: { code: 'unsupported' } };
  }
  if (kind === 'ha') {
    const Original = window.WebSocket;
    window.WebSocket = class extends Original {
      constructor(target, ...args) {
        if (String(target) !== 'wss://service.invalid/api/websocket') return new Original(target, ...args);
        const emit = message => queueMicrotask(() => socket.onmessage?.({ data: JSON.stringify(message) }));
        const socket = {
          readyState: Original.OPEN,
          close() { this.readyState = Original.CLOSED; },
          send(data) {
            const { type, id, device_token, params, access_token } = JSON.parse(data);
            if (type === 'auth') return emit({ type: access_token === 'fixture-ha' ? 'auth_ok' : 'auth_invalid' });
            const reply = dispatch(type.replace('leapmotor/app/v1/', ''), params, device_token === backend.token);
            Promise.resolve(reply).then(body => emit({ id, success: !body.error, ...body }));
          },
        };
        emit({ type: 'auth_required' });
        return socket;
      }
    };
  }
  if (platform === 'ios') window.webkit = { messageHandlers: { bridge: {} } };
  else window.androidBridge = {};
  const methods = {
    LeapVault: ['get', 'set', 'remove', 'pausedKeyStatus'], CapacitorHttp: ['request'],
    App: ['addListener', 'removeListener', 'getLaunchUrl', 'getInfo'],
    VehicleBluetooth: ['getSession', 'getPassiveKey', 'connectKey', 'selectKeyDevice', 'disconnectKey', 'getKeyDiagnostics',
      'enrollKey', 'setKeyZone', 'disableKey', 'setLock', 'addListener', 'removeListener'],
    LeapSettings: ['setEdgeBackEnabled', 'checkBluetooth', 'openLeapmotorApp', 'saveText', 'saveCsv'],
  };
  if (diagnostics) methods.DelegatedVehicleBluetooth = ['getKeyDiagnostics'];
  if (lab?.driver) methods.DelegatedVehicleBluetooth = lab.methods;
  if (lab?.backend) methods.LeapLan = ['post'];
  window.Capacitor = {
    PluginHeaders: Object.entries(methods).map(([name, list]) => ({ name,
      methods: list.map(name => ({ name, rtype: name === 'addListener' ? 'callback' : 'promise' })) })),
    nativeCallback(plugin, method, options, cb) {
      if (plugin === 'DelegatedVehicleBluetooth' && lab?.driver) return lab.listener(options, cb);
      if (plugin === 'VehicleBluetooth') failures.push(plugin + '.' + method);
      return crypto.randomUUID();
    },
    async nativePromise(plugin, method, options) {
      if (diagnostics && plugin === 'LeapSettings' && ['saveText', 'saveCsv'].includes(method)) {
        window[method] = options.text;
        return {saved:true};
      }
      if (diagnostics && plugin === 'DelegatedVehicleBluetooth' && method === 'getKeyDiagnostics') {
        if (options.accountId !== backend.accountScope || options.vin !== vehicle.vin) failures.push('bad-diagnostic-read');
        return { runs:[{ at:Date.now(), automatic:true, address:'02:11:22:33:44:55', events:[
          { step:platform === 'android' ? 'CONNECT' : '已向系统发起蓝牙连接', ms:0 },
          { step:'private-data', ms:1 }, { step:platform === 'android' ? 'LINK_LOST' : '无法连接车辆蓝牙。', ms:89, code:133 }
        ] }] };
      }
      if (plugin === 'DelegatedVehicleBluetooth' && lab?.driver) return lab.driver(method, options);
      if (plugin === 'LeapLan' && lab?.backend && method === 'post') return lab.lan(options);
      if (lab?.driver && plugin === 'LeapSettings' && method === 'checkBluetooth')
        return { state:'ready', permission:'granted', locationEnabled:true };
      if (!lab && plugin === 'LeapSettings' && method === 'checkBluetooth' && options?.request === false &&
          Object.keys(options).length === 1) {
        window.radioChecks++;
        if (window.radioChecks === 1) return { state:'unauthorized', permissionKind:'nearby', permission:'requestable' };
        if (window.radioChecks === 2) return { state:'ready', permission:'granted' };
        throw Error('private-provider');
      }
      if (lab?.driver && plugin === 'LeapSettings' && method === 'checkBackground') return { unrestricted:true };
      if (plugin === 'LeapSettings' && method === 'openLeapmotorApp') {
        if (platform !== 'android' || Object.keys(options ?? {}).length) failures.push('unexpected-launch-data');
        window.officialLaunches++;
        if (window.officialLaunches === 1) throw new Error('private-provider');
        return {};
      }
      if (plugin === 'LeapVault') {
        if (method === 'pausedKeyStatus') {
          window.inspections++;
          if (options.scope !== backend.accountScope || options.vehicleId !== vehicle.id ||
              Object.keys(options).sort().join(',') !== 'scope,vehicleId') failures.push('unexpected-inspection');
          return window.metadata === 'malformed' ? {status:'paused',other:'private-provider'} : {status:window.metadata};
        }
        if (options.key === 'leapmotor-session' || options.key === 'native-bluetooth-key') failures.push(options.key);
        if (options.key === 'leapmore-backend') return { value: JSON.stringify(backend) };
        if (options.key === 'ha-credential') return { value: JSON.stringify({ access: 'fixture-ha', origin: url }) };
      }
      if (plugin === 'CapacitorHttp') {
        const endpoint = new URL(options.url);
        if (endpoint.origin === 'https://leapmore.mirato66.cloud' && options.method === 'GET' &&
            ['/downloads/latest.json', '/downloads/backend/latest.json'].includes(endpoint.pathname)) {
          return { status: 404, data: {} };
        }
        if (['api.github.com', 'api.gitcode.com'].includes(endpoint.hostname) && endpoint.pathname.endsWith('/releases')) {
          return { status: 200, data: [] };
        }
        if (!options.url.startsWith(url + '/api/v1/') || kind !== 'server') {
          failures.push('unexpected-http-' + endpoint.hostname);
          return { status: 404 };
        }
        return { status: 200, data: await dispatch(options.url.slice(url.length + 8), options.data,
          options.headers.Authorization === 'Bearer ' + backend.token) };
      }
      if (plugin === 'VehicleBluetooth' || method === 'checkBluetooth') failures.push(plugin + '.' + method);
      return {};
    },
  };
}

const main = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (main && process.argv.includes('--delegation')) {
  const { checkDelegation } = await import('./c10-delegation.mjs');
  await checkDelegation(installFixture);
} else if (main) for (const kind of ['server', 'ha']) for (const platform of ['ios', 'android']) {
  const b = await browser('about:blank', 390, 844);
  async function until(expression) {
    for (let i = 0; i < 100; i++) {
      if (await b.run(expression)) return;
      await wait(50);
    }
    throw Error(platform + '/' + kind + ' ' + expression + '\n' + await b.run('document.body.innerText') + '\n' + b.errors.join('\n'));
  }
  try {
    if (process.argv.includes('--diagnostics')) {
      await b.send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + installFixture.toString() + ')("' + platform + '","' + kind + '",true)' });
      await b.navigate((process.env.LEAPMORE_DEMO_ORIGIN ?? 'http://127.0.0.1:5175/') + '#/states');
      await until('document.querySelector(".bluetooth-diagnostics summary")?.innerText.includes("系统错误码 133")');
      assert.equal(await b.run('window.diagnosticReads'), 0);
      await b.click('.service-diagnostics button');
      await until('document.querySelector(".service-diagnostics")?.innerText.includes("轮询间隔 6 秒")');
      await b.click('.diagnostic-pair [aria-haspopup="dialog"]');
      for (const [format, saved] of [['TXT','saveText'], ['CSV','saveCsv']]) {
        await until('!!document.querySelector(".diagnostic-exports button:not(:disabled)")');
        await b.click('[aria-label="导出诊断报告（' + format + '）"]');
        await until('!!window.' + saved);
        const report = await b.run('window.' + saved);
        assert.match(report, /service.request.1.*续用.*367 ms/);
        assert.match(report, /bluetooth.1.2.*系统错误码 133/);
        assert.doesNotMatch(report, /TEST0000|private-|02:11:22:33:44:55|synthetic-device|backend:fixture|service\.invalid/);
      }
      await b.run('window.oldBackend=true;window.saveText=null');
      await b.click('[aria-label="导出诊断报告（TXT）"]');
      await until('!!window.saveText');
      assert.match(await b.run('window.saveText'), /service.check.*unsupported/);
      assert.match(await b.run('window.saveText'), /系统错误码 133/);
      await b.run('window.saveText=null;document.querySelector("label input[type=checkbox]").click()');
      await b.click('[aria-label="导出诊断报告（TXT）"]');
      await until('!!window.saveText');
      assert.match(await b.run('window.saveText'), /service.check.*skipped/);
      assert.equal(await b.run('window.diagnosticReads'), 4);
      assert.deepEqual(await b.run('window.forbiddenCalls'), []);
      assert.deepEqual(b.errors, []);
      console.log(platform + '/' + kind + ' scoped diagnostics, TXT/CSV, offline fallback and opt-out passed');
      continue;
    }
    await b.send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + installFixture.toString() + ')("' + platform + '","' + kind + '")' });
    await b.navigate((process.env.LEAPMORE_DEMO_ORIGIN ?? 'http://127.0.0.1:5175/') + '#/home?panel=control');
    const entry = '.control-menu [aria-label="蓝牙钥匙"]';
    await until('!!document.querySelector(' + JSON.stringify(entry) + ')');
    assert.equal(await b.run('window.checks.length'), 0);
    await b.click(entry);
    for (const [result, message, record, expected] of [
      ['unsupported', '暂不支持', 'none', '本机未找到'],
      ['available', '尚无法验证', 'paused', '已保留本车钥匙'],
      ['forbidden', '后端未授权', 'pending', '首次连接前已暂停'],
      ['unavailable', '检查网络', 'malformed', '暂时无法确认本机记录'],
    ]) {
      if (result !== 'unsupported') {
        await b.run('window.metadata=' + JSON.stringify(record) + ';window.issue=' + JSON.stringify(result));
        await b.click('.bluetooth-key-card .link');
      }
      await until('document.querySelector(\'.bluetooth-key-card [role=status]\')?.innerText.includes(' + JSON.stringify(message) + ')');
      await until('document.querySelector(".backend-key-record")?.innerText.includes(' + JSON.stringify(expected) + ')');
      const minTarget = platform === 'android' ? 48 : 44;
      assert.ok(await b.run(`(() => {
        const button = document.querySelector('.bluetooth-key-card .link');
        return button.textContent === '重新检查' && button.offsetHeight >= ${minTarget} && button.offsetWidth >= ${minTarget};
      })()`), platform + ' 蓝牙重新检查触控区域');
      if (kind === 'ha' && platform === 'android' && ['none', 'paused'].includes(record))
        await capture(b, 'local-key-' + record);
      assert.equal(await b.run('document.querySelector(\'.bluetooth-key-card [role=switch]\')?.disabled'), true);
      if (record === 'paused') {
        assert.equal(await b.run('window.radioChecks'), 0);
        await b.click('.key-radio-open');
        const report = 'document.querySelector(".key-radio-report")?.innerText';
        await until(report + '?.includes("附近的设备")');
        assert.match(await b.run(report), /原钥匙续用/);
        assert.match(await b.run(report), /尚无法验证/);
        await b.click('.key-radio-report button');
        await until(report + '?.includes("已有蓝牙权限")');
        assert.doesNotMatch(await b.run(report), /已通过车辆|已连接|TEST0000|synthetic-device/);
        if (platform === 'android' && kind === 'ha') await capture(b, 'android-phone-check');
        await b.click('.key-radio-report button');
        await until(report + '?.includes("暂时无法读取")');
        assert.doesNotMatch(await b.run(report), /private-provider/);
        await b.run('[...document.querySelectorAll(\'dialog[open] [aria-label="关闭"]\')].at(-1).click()');
        await until('!document.querySelector(".key-radio-report")');
        assert.equal(await b.run('window.radioChecks'), 3);
      }
      assert.doesNotMatch(await b.run('document.querySelector(".bluetooth-key-card").innerText'), /private-provider|TEST0000|synthetic-device/);
    }
    const shortcut = '.official-key-shortcut button';
    assert.equal(await b.run('window.officialLaunches'), 0);
    assert.equal(await b.run('!!document.querySelector(".official-key-shortcut")'), platform === 'android');
    if (platform === 'android') {
      await b.click(shortcut);
      await until('document.querySelector(".official-key-shortcut")?.innerText.includes("无法打开零跑 App")');
      assert.equal(await b.run('document.body.innerText.includes("private-provider")'), false);
      await b.click(shortcut);
      await until('window.officialLaunches === 2 && !document.querySelector(".official-key-shortcut [role=alert]")');
    }
    assert.deepEqual(await b.run('window.checks'), Array.from({ length: 4 }, () =>
      ({ validDevice: true, params: { vehicle_ref: 'second' } })));
    assert.equal(await b.run('window.inspections'), 4);
    assert.deepEqual(await b.run('window.forbiddenCalls'), []);
    assert.deepEqual(b.errors, []);
    console.log(platform + '/' + kind + ' Bluetooth status, manual read-only radio report, retry and direct session isolation passed');
  } finally { await b.close(); }
}
