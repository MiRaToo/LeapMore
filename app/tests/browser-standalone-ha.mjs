// Browser to real, temporary Home Assistant. The test integration supplies synthetic vehicles.
// Unix test host, local loopback only. No existing HA account, config or cloud API is used.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { routeFixtureLAN, fixtureAddress } from './backend-lan-fixture.mjs';
import { installNativeLAN, verifyNativeLAN } from './backend-native-lan.mjs';
import { browser, wait } from './cdp.mjs';
import { verifyHistory, checkBackendSession, capture, input, pressButton, shows, showsSeedTrip, until, openPhoneRecords, checkHybrid,
  disconnectRecords } from './backend-integration.mjs';

const packaged = process.argv.includes('--packaged');
const lan = process.argv.includes('--lan');
const records = process.argv.includes('--records');
const recovery = process.argv.includes('--pairing-recovery');
const bridge = process.argv.find(arg => arg.startsWith('--bridge='))?.slice('--bridge='.length);
const checkKey = process.argv.includes('--key-check');
const paired = process.argv.includes('--paired-phone');
if (paired) assert.ok(bridge === 'android' && !checkKey && !recovery && lan && packaged);
if (checkKey) assert.ok(lan && packaged && !records && ['ios','android'].includes(bridge));
if (recovery) assert.equal(bridge, 'android');
if (bridge !== undefined) assert.ok(lan && packaged && !records && ['android', 'ios', 'openharmony'].includes(bridge));
if (lan) assert.ok(!process.argv.some(arg => ['--bluetooth-records', '--harmony-records'].includes(arg)));

if (packaged) assert.ok(!process.argv.some(arg => ['--records', '--devices'].includes(arg)), 'Direct login fixtures require a dev server');
const origin = new URL(process.env.LEAPMORE_DEMO_ORIGIN ?? 'http://127.0.0.1:5280/').origin;
assert.equal(new URL(origin).hostname, '127.0.0.1');
const repository = process.env.LEAPMORE_SERVICE_ROOT;
const python = process.env.LEAPMORE_HA_PYTHON;
assert.ok(repository && python, 'Set LEAPMORE_SERVICE_ROOT and LEAPMORE_HA_PYTHON for the integration and HA environment');
const data = await mkdtemp(join(tmpdir(), 'leapmore-browser-ha-'));
const file = join(data, 'temporary.json');
const child = spawn(python, ['-B', 'tools/check_app_ha.py', '--serve', '--origin', origin,
  '--credentials', file, '--duration', '180', ...(lan ? [records ? '--lan-history' : '--lan'] : []),
  ...(process.argv.includes('--slow-device-access') ? ['--slow-device-access'] : []),
  ...(checkKey ? ['--lan-bluetooth'] : paired ? ['--paired-phone'] : [])], {
  cwd: repository, stdio: ['ignore', 'pipe', 'inherit'], env: {PATH:process.env.PATH, HOME:data, TMPDIR:data},
});
let output = '', phone, appKey;
child.stdout.on('data', bytes => { output += bytes; });
async function ready(line) {
  for (const end = Date.now() + 35_000; Date.now() < end;) {
    if (child.exitCode !== null || child.signalCode !== null) throw new Error('HA exited before ' + line);
    if (output.includes(line)) return;
    await wait(100);
  }
  throw new Error('HA timed out before ' + line);
}
const press = label => pressButton(phone, label);
const go = path => phone.run('location.hash=' + JSON.stringify(path));
async function run() {
  await ready('READY HA');
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  const {url, ha_token, code, pin, vin} = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(new URL(url).hostname, '127.0.0.1');
  const operations = [], base = 'leapmotor/app/v1/';
  phone = await browser('about:blank', recovery ? 320 : 375, recovery ? 640 : 812);
  await phone.send('Network.enable');
  await phone.send('Network.setBlockedURLs', { urls:['https://*', 'http://*.leapmotor.com/*', 'http://*.leapmotor.cn/*'] });
  const controls = [];
  if (lan) {
    assert.equal(ha_token, undefined);
    assert.ok(/^lmi1\.[0-9a-f]{32}\.[0-9a-f]{64}$/.test(code));
    let buffer = '';
    child.stdout.on('data', bytes => {
      const lines = (buffer + bytes).split('\n');
      buffer = lines.pop();
      for (const line of lines) if (line.startsWith('LAN_TEST ')) {
        const row = JSON.parse(line.slice(9));
        operations.push(row.op);
        if (row.kind) controls.push({kind:row.kind, id:row.id});
      }
    });
    await routeFixtureLAN(phone, url);
    if (paired) {
      const { installPairedPhone } = await import('./c10-paired-lan.mjs');
      appKey = await installPairedPhone(phone, url, data);
    }
    if (bridge) await installNativeLAN(phone, bridge, recovery, checkKey);
  }
  phone.on('Network.webSocketFrameSent', event => {
    try {
      const {type, params} = JSON.parse(event.response.payloadData);
      if (type === base + 'control/submit' || type === base + 'control/status')
        controls.push({ kind: params?.command?.kind || 'status', id: params?.request_id });
      if (typeof type === 'string' && type.startsWith(base)) operations.push(type.slice(base.length));
    } catch { /* other local dev server frames */ }
  });
  await phone.send('Storage.clearDataForOrigin', {origin, storageTypes:'all'});
  if (process.argv.includes('--bluetooth-records') || process.argv.includes('--harmony-records')) {
    const check = process.argv.includes('--harmony-records') ? (await import('./backend-harmony-records.mjs')).checkHarmonyRecords
      : (await import('./browser-ios-bluetooth.mjs')).checkIOSBluetooth;
    return check(phone, { url, code, vin, ha_token, operations });
  }
  if (process.argv.includes('--records')) {
    await openPhoneRecords(phone, origin, vin);
  } else {
    await phone.navigate(origin + '/#/login');
    await press('连接个人后端');
  }
  await press('Home Assistant');
  const confirmLan = async () => {
    await shows(phone, '使用局域网 HTTP？');
    assert.equal(await phone.run('window.lanCount'), 0);
    await press('确认并配对');
  };
  if (lan) {
    await shows(phone, '授权 Home Assistant');
    await press('局域网 HTTP');
    await shows(phone, '仅限可信家庭网络');
    await capture(phone, records ? 'lan-history-form' : 'lan-full-form');
    await input(phone, '#backend-address', fixtureAddress);
    await input(phone, '#backend-code', '0123456789AB');
    const submit = records ? '配对并同步记录' : '验证并查看车辆';
    await press(submit);
    await shows(phone, '普通配对码不能用于 HTTP');
    await input(phone, '#backend-code', code);
    await press(submit);
    await shows(phone, '使用局域网 HTTP？');
    await capture(phone, records ? 'lan-history-warn' : 'lan-full-warn');
    await press('取消');
    assert.equal(await phone.run('window.lanCount'), 0);
    await until(phone, '!document.querySelector("dialog[open]")', 'cancel opted-in HTTP');
    console.log('PASS local HTTP is opt-in, invalid short code and warning cancellation send no packets');
    if (recovery) {
      const local = 'http://' + new URL(fixtureAddress).hostname;
      await input(phone, '#backend-address', local);
      await shows(phone, '补上 :8123');
      await press('补上 :8123');
      assert.equal(await phone.run('document.querySelector("#backend-address").value'), local + ':8123');
      assert.equal(await phone.run('window.pairingAttempts()'), 0);
      assert.equal(await phone.run('window.pairingProbes()'), 0);
      await press('检查地址');
      await shows(phone, '时间相差超过 90 秒');
      await press('检查地址');
      await shows(phone, '配对接口可达');
      assert.equal(await phone.run('window.pairingProbes()'), 2);
      assert.equal(await phone.run('window.pairingAttempts()'), 0);
      await input(phone, '#backend-address', local);
      assert.ok(await phone.run('!document.body.innerText.includes("配对接口可达")'));
      await press(submit);
      await confirmLan();
      await shows(phone, '正在验证加密连接');
      await shows(phone, '这个地址会跳转');
      assert.ok(await phone.run('document.querySelector("dialog[open] [role=alert]").getBoundingClientRect().bottom <= innerHeight'));
      await capture(phone, 'android-redirect');
      assert.equal(await phone.run('window.pairingAttempts()'), 1);
      await press('改用 ' + local + ':8123');
      await until(phone, '!document.querySelector("dialog[open]")', 'return to updated address');
      assert.equal(await phone.run('document.querySelector("#backend-address").value'), local + ':8123');
      assert.equal(await phone.run('window.pairingAttempts()'), 1);
      await press(submit);
      await confirmLan();
      await shows(phone, '未通过配对验证');
      assert.ok(await phone.run('!!document.querySelector("dialog[open] [role=alert]")'));
      await capture(phone, 'android-invalid-code');
      assert.ok(await phone.run('!document.body.innerText.includes("never display") && document.body.innerText.includes("返回修改")'));
      await press('换新长码');
      await until(phone, '!document.querySelector("dialog[open]")', 'replace used LAN code');
      assert.equal(await phone.run('document.querySelector("#backend-address").value'), local + ':8123');
      assert.equal(await phone.run('document.querySelector("#backend-code").value'), '');
      await input(phone, '#backend-code', code.slice(0,-1));
      await shows(phone, '请检查长码');
      await press(submit);
      await shows(phone, '完整 102 个字符');
      assert.ok(await phone.run('!!document.querySelector("form [role=alert]")'));
      await input(phone, '#backend-code', '复制一次性配对码 `' + code + '`。提交后 5 分钟内使用。');
      await shows(phone, '格式完整');
      assert.equal(await phone.run('window.pairingAttempts()'), 2);
      console.log('PASS Android 320x640 redirect and rejected-code feedback, port edit requires confirmation, no automatic replay');
    }
  } else {
    await press('授权 Home Assistant');
    await press('手动输入长期访问令牌');
    await input(phone, '#ha-server', url);
    await input(phone, '[aria-label="访问令牌"]', ha_token);
    await press('连接并测试');
    await input(phone, '#backend-code', code);
  }
  if (records) {
    await checkHybrid(phone, operations, lan ? 'hybrid-lan' : 'hybrid-ha', lan ? confirmLan : undefined);
    await disconnectRecords(phone, operations);
    console.log('PASS direct phone login and scoped records through isolated HA', lan ? 'encrypted LAN' : 'WebSocket');
  } else {
    await press('验证并查看车辆');
    if (lan) await confirmLan();
    await shows(phone, '确认授权范围');
    await press('确认连接');
    await until(phone, 'document.querySelectorAll(".vcard").length === 1', 'single authorized vehicle');
    await press('进入车辆');
    await press('稍后设置');
    await shows(phone, '后端接收');
    await shows(phone, '70%');
    await until(phone, '!!document.querySelector(".lock-state:not([disabled])")', 'locked state');
    await checkBackendSession(phone, packaged);
    await capture(phone, lan ? 'lan-connected' : 'ha-connected');
    if (paired) {
      await appKey.verify(operations);
      assert.equal(controls.length,0);
      assert.equal(output.split('SIMULATED_APPROVAL').length-1,1);
      assert.deepEqual(phone.errors,[]);
      console.log('PASS packaged Android UI, isolated HA admin pairing, JVM receipt, pending pause, continued and mock BLE only');
      return;
    }
    if (checkKey) {
      assert.equal(controls.length,0);
      assert.equal(await phone.run('window.radioReads'), 0);
      await go('/home?panel=control');
      await until(phone,'!!document.querySelector(\'.control-menu [aria-label="蓝牙钥匙"]\')','key menu');
      await phone.click('.control-menu [aria-label="蓝牙钥匙"]');
      await shows(phone, '本机已获远程门锁权限');
      await shows(phone, bridge === 'ios' ? '已保留本车钥匙' : '本机未找到');
      assert.equal(await phone.run('window.savedKeyReads'), 1);
      assert.equal(await phone.run('window.radioReads'), 0);
      assert.equal(await phone.run('document.querySelector(".bluetooth-key-card [role=switch]").disabled'),true);
      await phone.click('.key-radio-open');
      await shows(phone, '已有蓝牙权限');
      const text = await phone.run('document.querySelector(".key-radio-report").innerText');
      assert.ok(text.includes(bridge === 'ios' ? '原钥匙续用' : '首次开通'));
      assert.ok(!text.includes(vin) && !text.includes(code) && !text.includes('已连接'));
      assert.equal(await phone.run('window.radioReads'), 1);
      assert.equal(operations.filter(op => op === 'bluetooth/status').length,1);
      assert.ok(!operations.includes('bluetooth/authorize') && controls.length===0);
      await capture(phone, 'lan-key-check-' + bridge);
      await go('/home');
      await until(phone,'!document.querySelector(".key-radio-report") && !document.querySelector("dialog[open]")','return from key status');
      console.log('PASS packaged',bridge,'HA LAN permission, local key metadata, manual radio check, no login or activation');
    }
    await phone.click('.lock-state');
    await input(phone, '[aria-label="零跑操作密码"]', pin);
    await press('确认发送');
    await shows(phone, '车门未锁');
    await until(phone, '!document.querySelector("dialog[open]")', 'confirmed');
    let expectedSubmits = 1;
    if (process.argv.includes('--controls')) {
      const { checkSharedControls } = await import('./backend-control-ui.mjs');
      expectedSubmits = await checkSharedControls(phone, lan ? 'lan' : 'ha', pin, controls, packaged);
    }
    await go('/records');
    await showsSeedTrip(phone);
    await go('/records?tab=charges');
    await shows(phone, 'kWh');
    await until(phone, '/交流|AC/.test(document.body.innerText)', 'charge');
    for (const op of ['pair', 'state', 'control/submit', 'control/status', 'history/trips/list', 'history/charging/history'])
      assert.ok(operations.includes(op), op);
    assert.equal(operations.filter(x => x === 'control/submit').length, expectedSubmits);
    console.log('PASS isolated HA', lan ? 'authenticated LAN' : 'WebSocket', 'pairing, synthetic vehicle control, history and charge');
    if (!packaged) {
      await phone.reload();
      await shows(phone, 'kWh');
    }
    const archive = await verifyHistory(phone, data, repository, lan ? 'lan-history-export' : 'ha-history-export');
    assert.equal(archive.trips, 1);
    assert.equal(archive.charges, 1);
    if (bridge) await verifyNativeLAN(phone, bridge);
    assert.equal(operations.filter(op => op === 'pair').length, 1);
    assert.ok(operations.includes('history/v1/bootstrap'));
    if (process.argv.includes('--controls')) {
      await go('/vehicle-access');
      await shows(phone, '后端已允许本机控车');
      const initial = operations.filter(op => op === 'devices/access').length;
      assert.ok(initial >= 1);
      if (process.argv.includes('--slow-device-access')) await ready('HA test delayed first device switch');
      child.kill('SIGHUP');
      await ready('HA test vehicle list offline');
      await press('刷新授权');
      await shows(phone, '零跑云暂时无法核实车辆权限');
      await shows(phone, '后端已允许本机控车');
      await shows(phone, '待核实');
      assert.equal(await phone.run('document.body.innerText.includes("请联系主账号")'), false);
      assert.ok(operations.filter(op => op === 'devices/access').length > initial);
      await go('/home');
      await until(phone, '!document.querySelector(".lock-state:not([disabled])")', 'no control during grant outage');
      await go('/vehicle-access');
      child.kill('SIGHUP');
      await ready('HA test vehicle list online');
      await press('刷新授权');
      await shows(phone, '授权已刷新');
      await until(phone, '!document.body.innerText.includes("待核实")', 'cloud grants recovered');
      assert.equal(operations.filter(op => op === 'pair').length, 1);
      assert.equal(operations.filter(op => op === 'control/submit').length, expectedSubmits);
      console.log('PASS admin control grant retained through upstream 500, controls blocked until recheck, no second pairing');
    }
    await go('/home');
    await shows(phone, '后端接收');
    child.kill('SIGUSR1');
    await ready('HA permissions reduced');
    await until(phone, '!!document.querySelector(".hero-refresh:not([disabled])")', 'refresh before narrowing');
    await phone.click('.hero-refresh');
    await until(phone, '!document.querySelector(".lock-state:not([disabled])")', 'control unavailable');
    if (!packaged) await until(phone, 'import("/src/platform/secure.ts").then(async p => {const g=(await p.secureGet("leapmore-backend"))?.vehicles[0]?.grants;return !!g?.mileage && !g.control && !g.location})', 'reduced scoped credentials');
    await go('/records');
    await showsSeedTrip(phone);
    await go('/home');
    await shows(phone, '后端接收');
    await until(phone, '!!document.querySelector(".hero-refresh:not([disabled])")', 'refresh before revocation');
    child.kill('SIGUSR2');
    await ready('HA devices revoked');
    await phone.run('document.querySelector(".hero-refresh:not([disabled])")?.click()');
    await until(phone, '/授权已失效|重新配对|设备授权已撤销|已失效/.test(document.body.innerText)', 'revocation');
    assert.equal(operations.filter(x => x === 'control/submit').length, expectedSubmits);
    if (bridge) assert.equal(await phone.run('window.testLANBridge().rejected'), 0);
    assert.deepEqual(phone.errors, []);
    console.log(packaged ? 'PASS HA packaged UI,' : 'PASS HA reload,', 'administrator removes control/location, mileage retained, device revoked');
  }
}
try {
  await run();
} finally {
  await phone?.close().catch(() => {});
  await appKey?.close();
  if (child.exitCode === null && child.signalCode === null) {
    const exited = once(child, 'exit');
    child.kill('SIGTERM');
    await exited;
  }
  await rm(data, {recursive:true, force:true});
}
