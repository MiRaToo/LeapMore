import assert from 'node:assert/strict';
import { browser, wait } from './cdp.mjs';

// This fixture always runs on a test-only loopback origin. All car requests end
// at the synthetic Capacitor bridge, including account renewal after a rejection.
const app = new URL(process.env.LEAPMORE_DEMO_ORIGIN ?? 'http://127.0.0.1:5287/');
const cdp = new URL(process.env.LEAPMORE_CDP_ORIGIN ?? 'http://127.0.0.1:9687/');
for (const url of [app, cdp]) {
  assert.equal(url.protocol, 'http:');
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
  assert.ok(!url.username && !url.password);
}

function installWidgetFixture() {
  const stage = sessionStorage.getItem('widget-stage') ?? 'retry';
  const snapshot = 'widget-fixture-summary';
  const car = { id: 'fixture-c10', vin: 'TEST0000000000001', nickname: '测试 C10', model: 'C10', carType: 'C10',
    boundOwner: true, source: 'live', abilities: ['6', '12', '30', '42'], abilitySource: 'abilities' };
  const reportTime = Date.now(), expiresAt = reportTime + 86_400_000;
  const session = {
    account: { userId: 'ios-fixture', token: 'test-account', refreshToken: 'test-refresh', accountNumber: 'test-number', expiresAt },
    car: { accessToken: 'fixture'.repeat(12), hkdfKeyHex: 'ab'.repeat(16), expiresAt }, deviceId: 'fixture', vehicles: [car],
  };
  const vault = new Map([['leapmotor-session', JSON.stringify(session)]]);
  for (const [key, value] of Object.entries({ mode: 'cloud', activeVehicle: car.id, source: 'off', theme: 'light' })) {
    localStorage.setItem('leapmore.' + key, JSON.stringify(value));
  }
  const listeners = new Map();
  const fixture = window.widgetTest = {
    locked: stage === 'locked', rejectSession: false, vaultReads: 0, removed: false, rejected: [],
    updates: [], clears: 0, failures: stage === 'retry' ? 1 : 0, statusReads: 0, range: null,
    status: { extensionPresent: true, shared: true, configurationKnown: true, configured: true, read: true },
    controls: { available: false },
    summary: () => JSON.parse(sessionStorage.getItem(snapshot) ?? 'null'),
    focus(isActive) {
      let count = 0;
      for (const { name, callback } of listeners.values()) {
        if (name === 'appStateChange') { callback({ isActive }); count++; }
      }
      return count;
    },
  };
  const plugins = {
    App: ['addListener', 'removeListener', 'getLaunchUrl', 'getInfo'],
    Browser: ['addListener', 'removeListener', 'close'],
    CapacitorHttp: ['request'], LeapSettings: ['setEdgeBackEnabled'],
    LeapVault: ['get', 'set', 'remove', 'biometricsAvailable'],
    LeapWidget: ['update', 'clear', 'take', 'publishQuick', 'takeDemo', 'controlCenterStatus', 'directAvailable',
      'hasLargeWidget', 'widgetStatus'],
  };
  window.webkit = { messageHandlers: { bridge: {} } };
  window.Capacitor = {
    PluginHeaders: Object.entries(plugins).map(([name, methods]) => ({ name, methods: methods.map(name =>
      ({ name, rtype: name === 'addListener' ? 'callback' : 'promise' })) })),
    nativeCallback(plugin, method, options, callback) {
      const id = crypto.randomUUID();
      if (plugin === 'App' && method === 'addListener') listeners.set(id, { name: options.eventName, callback });
      return id;
    },
    async nativePromise(plugin, method, options) {
      if (method === 'removeListener') listeners.delete(options.callbackId);
      if (plugin === 'LeapVault') {
        if (method === 'get') {
          if (options.key === 'leapmotor-session') {
            fixture.vaultReads++;
            if (fixture.locked) throw Error('测试钥匙串暂不可用');
          }
          return { value: vault.get(options.key) };
        }
        if (method === 'set') vault.set(options.key, options.value);
        if (method === 'remove') {
          vault.delete(options.key);
          if (options.key === 'leapmotor-session') fixture.removed = true;
        }
        if (method === 'biometricsAvailable') return { available: false };
      }
      if (plugin === 'CapacitorHttp') {
        const path = new URL(options.url).pathname;
        if (fixture.rejectSession) {
          const rejected = ['signal/info/query', 'account/v1/login', 'appuseroperate/getnewtoken'].find(s => path.endsWith('/' + s));
          if (rejected) {
            fixture.rejected.push(rejected);
            return { status: 200, data: { code: 302002004 } };
          }
        }
        let data = [];
        if (path.endsWith('/vehicle/list')) data = { bindcars: [{ ...car, carId: car.id, nickName: car.nickname, seriesName: car.model }] };
        if (path.endsWith('/signal/info/query')) data = { vin: car.vin, signalMap: {
          sts: reportTime, 100003: 73, 1010: 0, 1318: 1234, 1319: 0, 1149: 0, 644: 0, 645: 0, 865: 0, 866: 0,
          ...(fixture.range == null ? {} : { 2188: fixture.range }),
        } };
        return { status: 200, data: { code: 0, data } };
      }
      if (plugin === 'LeapWidget') {
        if (method === 'takeDemo') return { effects: '[]' };
        if (method === 'hasLargeWidget') return { active: false };
        if (method === 'directAvailable') return { available: false };
        if (method === 'controlCenterStatus') return fixture.controls;
        if (method === 'widgetStatus') {
          fixture.statusReads++;
          const written = fixture.status.shared && !!fixture.summary();
          return { ...fixture.status, issue: !fixture.status.shared ? 'unavailable' : written ? '' : 'empty',
            rangeMissing: written && fixture.summary().range === '— km',
            updatedAt: written ? reportTime : 0, read: written && fixture.status.read };
        }
        if (method === 'update') {
          const ok = fixture.status.shared && !fixture.failures;
          fixture.updates.push({ at: performance.now(), summary: structuredClone(options.summary), ok });
          if (fixture.failures) fixture.failures--;
          if (!ok) throw Error('测试写入失败');
          sessionStorage.setItem(snapshot, JSON.stringify(options.summary));
        }
        if (method === 'clear') {
          fixture.clears++;
          sessionStorage.removeItem(snapshot);
        }
      }
      return {};
    },
  };
}

const page = await browser('about:blank', 390, 844, cdp.origin);
const run = page.run;
async function until(expression, timeout = 10_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await run(expression)) return;
    await wait(60);
  }
  assert.fail(expression + '\n' + await run('document.body.innerText') + '\n' + page.errors.join('\n'));
}
const resync = '[...document.querySelectorAll(".widget-page button")].find(b => b.textContent === "重新同步小组件")';
async function checkStatus(status, message, failOnce = false) {
  await until(resync + '?.disabled === false');
  const [updates, reads] = await run('[widgetTest.updates.length, widgetTest.statusReads]');
  if (failOnce) await run('widgetTest.failures = 1');
  await run('Object.assign(widgetTest.status,' + JSON.stringify(status) + ');' + resync + '.click()');
  await until('widgetTest.updates.length > ' + updates + ' && widgetTest.statusReads > ' + reads +
    ' && document.querySelector(".widget-page [role=status]")?.innerText.includes(' + JSON.stringify(message) + ')');
  assert.equal(await run('widgetTest.updates.at(-1).ok'), !failOnce && status.shared !== false);
}
try {
  page.on('Fetch.requestPaused', ({ requestId, request }) => {
    const local = new URL(request.url).origin === app.origin;
    void page.send(local ? 'Fetch.continueRequest' : 'Fetch.failRequest',
      local ? { requestId } : { requestId, errorReason: 'BlockedByClient' });
  });
  await page.send('Fetch.enable', { patterns: [{ urlPattern: 'http://*' }, { urlPattern: 'https://*' }] });
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + installWidgetFixture.toString() + ')()' });
  await page.navigate(new URL('#/widgets', app).href);

  await until('widgetTest.updates.length >= 2 && !!widgetTest.summary()');
  const [failed, retried] = await run('widgetTest.updates');
  assert.equal(failed.ok, false);
  assert.equal(retried.ok, true);
  assert.ok(retried.at - failed.at >= 900, '相同快照应由定时重试写入');
  assert.deepEqual(retried.summary, failed.summary);
  assert.equal(retried.summary.soc, '73%');
  assert.equal(retried.summary.range, '— km');
  await until('document.body.innerText.includes("当前车况没有提供续航")');
  assert.equal(retried.summary.simulated, false);
  assert.equal(await run('widgetTest.clears'), 0);

  const count = await run('widgetTest.updates.length');
  assert.ok(await run('widgetTest.focus(false)'));
  await wait(100);
  assert.equal(await run('widgetTest.updates.length'), count);
  assert.ok(await run('widgetTest.focus(true)'));
  await until('widgetTest.updates.length > ' + count);
  assert.deepEqual(await run('widgetTest.summary()'), retried.summary);
  console.log('iOS 小组件首次投递失败后重试同一快照，回到前台再次同步。');

  await checkStatus({ extensionPresent: false }, '此安装包缺少小组件扩展');
  await checkStatus({ extensionPresent: true, shared: false }, 'App Group 签名权限');
  await checkStatus({ shared: true }, '车况写入失败', true);
  await checkStatus({ configured: false, read: false }, '请将 LeapMore 车辆添加到桌面');
  await checkStatus({ configured: true }, '等待系统刷新卡片');
  await checkStatus({ read: true }, '小组件已读取最近一次车况');
  await checkStatus({ pendingSizes: ['large'] }, '等待大号小组件刷新');
  assert.deepEqual(await run('widgetTest.summary()'), retried.summary);
  console.log('桌面卡片能区分扩展缺失、共享权限和系统刷新等待，手动重新同步后确认读取。');

  const widgetPin = '[role=switch][aria-label="小组件免密码控车"]';
  const shortcutPin = '[role=switch][aria-label="控制中心免密码控车"]';
  const back = '.settings-back [data-page-back]';
  const widgetEntry = '.mine-page a[href$="/widgets?from=mine"]';
  const shortcutEntry = '.mine-page a[href$="/quick-controls"]';
  await run('location.hash = "/mine"');
  await until('!!document.querySelector(".mine-page")');
  assert.deepEqual(await run(`[${JSON.stringify(widgetEntry)}, ${JSON.stringify(shortcutEntry)}].map(sel =>
    document.querySelector(sel + ' .t')?.textContent)`), ['桌面小组件', '控制中心与快捷指令']);
  assert.equal(await run(`document.querySelector('${widgetEntry} svg').innerHTML === document.querySelector('${shortcutEntry} svg').innerHTML`), false);
  await page.click(widgetEntry);
  await until('document.querySelector(".settings-title")?.textContent === "桌面小组件"');
  assert.equal(await run(`document.querySelector('${widgetPin}').disabled`), true);
  assert.equal(await run(`!!document.querySelector('${shortcutPin}')`), false);
  await page.click('.widget-page a[href$="/widgets/guide"]');
  await until('!!document.querySelector(".widget-guide")');
  await page.click(back);
  await until('location.hash === "#/widgets?from=mine" && !!document.querySelector(".widget-page")');
  await page.click(back);
  await until('!!document.querySelector(".mine-page")');
  await page.click(shortcutEntry);
  await until('document.querySelector(".settings-title")?.textContent === "控制中心与快捷指令" && document.body.innerText.includes("iOS 18")');
  assert.equal(await run(`!!document.querySelector('${widgetPin}')`), false);
  await until(`!!document.querySelector('${shortcutPin}:enabled')`);
  await page.click(shortcutPin);
  await until('document.querySelector("dialog[open]")?.innerText.includes("确认操作即可发送")');
  assert.equal(await run('document.querySelector("dialog[open] button[type=submit]").disabled'), true);
  await page.click('dialog[open] button[aria-label="关闭"]');
  await until('!document.querySelector("dialog[open]")');
  await page.click(back);
  await until('!!document.querySelector(".mine-page")');
  await run('widgetTest.controls = { available: true, kinds: ["com.leapmore.find"] }');
  await page.click(shortcutEntry);
  await until('document.querySelector(".control-catalog")?.innerText.includes("已添加 1 项")');
  assert.equal(await run(`document.querySelector('${shortcutPin}').getAttribute('aria-checked')`), 'false');
  await page.click(back);
  await until('!!document.querySelector(".mine-page")');
  await page.click(widgetEntry);
  await until('!!document.querySelector(".widget-page")');
  console.log('iOS 小组件与控制中心分开管理，版本检查、控车验证和三级返回通过。');

  await run('sessionStorage.setItem("widget-stage", "locked")');
  await page.reload();
  await until('widgetTest.vaultReads >= 2 && document.body.innerText.includes("暂时无法读取本机会话")');
  assert.equal(await run('widgetTest.clears'), 0);
  assert.deepEqual(await run('widgetTest.summary()'), retried.summary);
  await run('widgetTest.locked = false');
  await until('widgetTest.updates.some(u => u.ok && u.summary.soc === "73%")');
  await run('widgetTest.range = 321; location.hash = "/widgets"');
  await until(resync + '?.disabled === false');
  await run(resync + '.click()');
  await until('widgetTest.summary()?.range === "321 km"');
  assert.equal(await run('widgetTest.clears'), 0);
  console.log('钥匙串短暂不可读时保留快照，自动恢复会话后再次同步。');

  await run('location.hash = "/home"');
  await until('!!document.querySelector(\'button[aria-label="刷新车况"]:enabled\')');
  await run('widgetTest.rejectSession = true');
  await page.click('button[aria-label="刷新车况"]');
  await until('widgetTest.clears > 0 && document.body.innerText.includes("零跑账号登录已失效")');
  const refusals = await run('widgetTest.rejected');
  for (const denied of ['signal/info/query', 'account/v1/login', 'appuseroperate/getnewtoken']) {
    assert.ok(refusals.includes(denied), '未覆盖授权拒绝步骤 ' + denied);
  }
  assert.equal(await run('widgetTest.summary()'), null);

  await run('sessionStorage.setItem("widget-stage", "logout")');
  await page.reload();
  await until('widgetTest.summary()?.soc === "73%"');
  await run('location.hash = "/mine"');
  await until('!!document.querySelector(".logout-action")');
  assert.equal(await run('widgetTest.clears'), 0);
  // A failed publish can have a pending retry when the user signs out.
  await run('widgetTest.focus(false); widgetTest.failures = 1; widgetTest.focus(true)');
  await until('widgetTest.updates.at(-1)?.ok === false');
  await page.click('.logout-action');
  await until('document.querySelector("dialog[open]")?.innerText.includes("退出登录？")');
  await page.click('dialog[open] .confirm-btns button:last-child');
  await until('widgetTest.removed && widgetTest.clears > 0 && ["#/login", "#/welcome"].includes(location.hash)');
  const signedOut = await run('widgetTest.updates.length');
  await wait(1200);
  assert.equal(await run('widgetTest.updates.length'), signedOut, '退出后不得重试旧车的快照');
  assert.equal(await run('widgetTest.summary()'), null);
  assert.deepEqual(page.errors, []);
  console.log('明确授权失效及主动退出均清除桌面快照。');
} finally {
  await page.close();
}
