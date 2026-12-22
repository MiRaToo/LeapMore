// Run with a loopback Vite preview and an isolated browser. No cloud, BLE,
// or actual device permissions. --slow reproduces the old 60s deadline race.
import assert from 'node:assert/strict';
import { browser, wait } from '../cdp.mjs';
import { fixtureCode } from './fixture.mjs';
const origin = new URL(process.env.LEAPMORE_DEMO_ORIGIN).origin;
assert.equal(new URL(origin).hostname, '127.0.0.1');
const slow = process.argv.includes('--slow');
async function run(kind, scenario) {
  const b = await browser('about:blank', 390, 844);
  const label = kind + '/' + scenario;
  const text = 'document.body.innerText';
  const has = value => text + '.includes(' + JSON.stringify(value) + ')';
  async function until(condition, duration = 5000) {
    const end = Date.now() + duration;
    while (Date.now() < end) {
      if (await b.run(condition)) return;
      await wait(40);
    }
    throw Error(label + ' ' + condition);
  }
  async function press(name) {
    const btn = '[...document.querySelectorAll("button:enabled")].find(e=>e.innerText.includes(' + JSON.stringify(name) + '))';
    await until('!!' + btn);
    await b.run(btn + '.click()');
  }
  try {
    await b.send('Network.enable');
    await b.send('Network.setBlockedURLs', { urls: ['https://*', 'http://192.*', 'http://*.leapmotor.com/*', 'http://*.leapmotor.cn/*'] });
    await b.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' });
    await b.send('Page.addScriptToEvaluateOnNewDocument', { source: fixtureCode(kind !== 'direct', scenario, slow ? 7000 : 220, kind) });
    await b.navigate(origin + '/#/home?panel=control');
    const key = '.control-menu [aria-label="蓝牙钥匙"]';
    await until('!!document.querySelector(' + JSON.stringify(key) + ')');
    await b.click(key);
    await press(scenario === 'rescan' ? '重新扫描附近设备' :
      ['known', 'rediscover'].includes(scenario) ? '连接本车蓝牙' : '手动选择本车蓝牙');
    if (scenario !== 'known') {
      await until(has('模拟 C10'), slow ? 12000 : 5000);
      assert.ok(await b.run(has('-48 dBm') + ' && ' + has('协议 v9')));
      assert.ok(!await b.run(has('已失效的设备')));
      if (scenario === 'rescan') assert.ok(!await b.run('keyLab.events.some(e=>e.step.includes("已记住"))'));
      if (scenario === 'rediscover') assert.ok(await b.run('keyLab.events.some(e=>e.step.includes("原设备未连接"))'));
      if (slow) await wait(Math.max(0, 34000 - await b.run('performance.now()-keyLab.start')));
      await press(scenario === 'otherCar' ? '模拟车辆 2' : '模拟 C10');
      await until(has('正在连接车辆蓝牙'));
    }
    if (scenario === 'lost') {
      await until(has('连接车辆蓝牙超时'), 22500);
      await until(has('重新连接'));
    } else if (['reject','otherCar','timeout'].includes(scenario)) {
      await until(has(scenario === 'timeout' ? '连接车辆蓝牙超时' : '车辆拒绝了蓝牙钥匙认证'));
      assert.ok(!await b.run(has('蓝牙已连接')));
      await press('重新连接');
      await press('模拟 C10');
      await until(has('蓝牙已连接'));
    } else if (scenario === 'cancel') {
      await press('取消连接');
      await until(has('已取消'));
      await press('重新连接');
      await press('模拟 C10');
      await until(has('蓝牙已连接'));
    } else {
      for (const phase of ['正在查找钥匙服务', '正在开启车辆回执', '正在验证蓝牙钥匙', '正在同步自动解闭锁设置']) {
        await until(has(phase), slow ? 10000 : 4800);
      }
      if (scenario === 'settings' || scenario === 'settingsRejected') {
        await until(has('重新同步设置'));
        assert.ok(await b.run(has('钥匙已认证') + ' && ' + has('待车辆确认')));
        assert.ok(await b.run(has(scenario === 'settings' ? '尚未得到车辆确认' : '车辆拒绝了自动解闭锁设置')));
        await press('重新同步设置');
        await until('keyLab.attempts===2 && keyLab.phase==="ready"');
        await until('!' + has('重新同步设置'));
      }
      await until(has('蓝牙已连接'), slow ? 10000 : 4900);
      if (slow) {
        const result = await b.run('({picked:keyLab.picked, completed:Math.round(performance.now()-keyLab.start)})');
        assert.ok(result.completed > 60000);
        console.log('Timing', label, result);
      }
    }
    assert.deepEqual(await b.run('keyLab.forbidden'), []);
    assert.deepEqual(await b.run('window.forbiddenCalls ?? []'), []);
    assert.deepEqual(b.errors, []);
    console.log('PASS', label);
  } catch (error) {
    console.error('FAIL', label, String(await b.run(text)).slice(-450), b.errors.join(' ').slice(-180));
    throw error;
  } finally { await b.close(); }
}
for (const kind of (slow ? ['server'] : ['direct','server','ha'])) {
  for (const scenario of (slow ? ['success'] :
    ['success','settings','settingsRejected','known','rediscover','rescan','cancel','reject','otherCar','timeout','lost'])) {
    await run(kind, scenario);
  }
}
