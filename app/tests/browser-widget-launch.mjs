import assert from 'node:assert/strict';
import { browser, wait } from './cdp.mjs';

const origin = process.env.LEAPMORE_DEMO_ORIGIN ?? 'http://127.0.0.1:5175/';
const prefix = 'com.leapmore.app://widget/action?action=';
const review = '.confirm-sheet';

function install({ platform, launchUrl, mailbox, startupDelay = 0 }) {
  if (platform === 'ios') window.webkit = { messageHandlers: { bridge: {} } };
  else if (platform === 'android') window.androidBridge = {};
  else window.CapacitorCustomPlatform = { name: platform };
  localStorage.setItem('leapmore.mode', JSON.stringify('demo'));
  localStorage.setItem('leapmore.activeVehicle', JSON.stringify('demo-c10'));
  localStorage.setItem('leapmore.source', JSON.stringify('off'));
  const plugins = {
    App: ['getLaunchUrl', 'getInfo', 'addListener', 'removeListener'],
    LeapSettings: ['addListener', 'removeListener', 'setBackState'],
    LeapWidget: ['update', 'clear', 'take', 'takeDemo', 'publishQuick', 'closeControl'],
    LeapVault: ['get'],
    CapacitorHttp: ['request'],
  };
  const listeners = new Map();
  const transport = { vehicleRequests: 0, takes: 0, firstTakeAt: undefined, concurrent: 0, maxConcurrent: 0 };
  window.widgetFixture = transport;
  let pending = mailbox;
  let blocked;
  let resolveTake;
  let hidden = false;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  window.widgetHidden = value => {
    hidden = value;
    document.dispatchEvent(new Event('visibilitychange'));
  };
  window.widgetLaunch = (value, hold = false) => {
    pending = value;
    blocked = hold;
  };
  window.widgetRelease = () => resolveTake?.();
  window.widgetEmit = (event, payload) => {
    for (const item of listeners.values()) if (item.event === event) item.callback(payload);
  };
  const originalFetch = window.fetch.bind(window);
  window.fetch = (input, options) => {
    const url = new URL(input instanceof Request ? input.url : input, location.href);
    if (url.origin === location.origin) return originalFetch(input, options);
    return Promise.resolve(new Response(null, { status: 404 }));
  };
  window.Capacitor = {
    PluginHeaders: Object.entries(plugins).map(([name, methods]) => ({
      name, methods: methods.map(name => ({ name, rtype: name === 'addListener' ? 'callback' : 'promise' })),
    })),
    nativeCallback(plugin, method, { eventName }, callback) {
      const id = crypto.randomUUID();
      if (method === 'addListener') {
        listeners.set(id, { event: eventName, callback });
        if (eventName === 'appUrlOpen') transport.listenerAt = performance.now();
        if (eventName === 'appUrlOpen' && startupDelay) {
          setTimeout(() => callback({ url: 'com.leapmore.app://widget/action?action=find' }), 10);
        }
      }
      return id;
    },
    async nativePromise(plugin, method, options) {
      if (method === 'removeListener') listeners.delete(options.callbackId);
      if (plugin === 'App' && method === 'getLaunchUrl') {
        if (startupDelay) await new Promise(resolve => setTimeout(resolve, startupDelay));
        transport.restored = true;
        return { url: launchUrl };
      }
      if (plugin === 'LeapWidget' && method === 'take') {
        transport.takes++;
        transport.firstTakeAt ??= performance.now();
        transport.maxConcurrent = Math.max(transport.maxConcurrent, ++transport.concurrent);
        if (blocked) await new Promise(resolve => { resolveTake = resolve; });
        const result = pending && { ...pending, receivedAt: Date.now() - 30 };
        pending = undefined;
        blocked = false;
        transport.concurrent--;
        return result ?? {};
      }
      if (method === 'takeDemo') return { effects: '[]' };
      if (plugin === 'CapacitorHttp') {
        const url = new URL(options.url);
        if (url.hostname.includes('leapmotor') || /control|verifyoperate|sendcommand/i.test(url.pathname)) transport.vehicleRequests++;
        return { status: 404, data: {} };
      }
      return {};
    },
  };
}

async function until(page, expression) {
  for (let i = 0; i < 100; i++) {
    if (await page.run(expression)) return;
    await wait(40);
  }
  assert.fail('Timed out waiting for ' + expression);
}

async function confirm(page, title) {
  await until(page, `document.querySelector('${review}')?.textContent.includes(${JSON.stringify(title)})`);
  assert.equal(await page.run('widgetFixture.vehicleRequests'), 0);
}

async function fixture(options, run, search = '') {
  const page = await browser('about:blank', 390, 844);
  try {
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + install + ')(' + JSON.stringify(options) + ')' });
    await page.navigate(new URL(search, origin).href);
    await run(page);
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); }
}

const cancel = page => page.click(review + ' .btn.ghost');
const mark = (name, prop = 'startTime') => `performance.getEntriesByName('leapmore.widget.${name}')[0]?.${prop}`;

await fixture({ platform: 'ios', mailbox: { action: 'find' } }, async page => {
  await confirm(page, '鸣笛寻车');
  assert.ok(await page.run('widgetFixture.firstTakeAt - widgetFixture.listenerAt < 800'), 'first read starts before the interval');
  assert.equal(await page.run(mark('launch', 'detail.receivedToWebMs')) >= 30, true);
  await page.click(review + ' .btn.accent');
  for (const phase of ['sending', 'accepted', 'waiting', 'confirmed']) {
    await until(page, `!!${mark(phase)}`);
  }
  const timings = await page.run(`[widgetFixture.firstTakeAt, ${mark('launch')}, ${mark('state-ready')}, ${mark('review')}, ${mark('sending')}, ${mark('accepted')}, ${mark('waiting')}, ${mark('confirmed')}]`);
  assert.deepEqual(timings, timings.slice().sort((a, b) => a - b));
  console.log('iOS mock timing (ms) first take/launch/state ready/review/sending/accepted/waiting/confirmed:', timings.map(Math.round).join('/'));
});

await fixture({ platform: 'ios', launchUrl: prefix + 'find' }, async page => {
  await confirm(page, '鸣笛寻车');
  await cancel(page);
  await page.reload();
  await until(page, 'widgetFixture.restored && location.hash === "#/home"');
  assert.equal(await page.run(`!!document.querySelector('${review}')`), false);
  assert.equal(await page.run(mark('launch')), undefined);
  await page.run(`widgetEmit('appUrlOpen', {url: ${JSON.stringify(prefix + 'find')}})`);
  await confirm(page, '鸣笛寻车');
  const dispatchedAt = await page.run(mark('launch'));
  await page.run(`widgetEmit('appUrlOpen', {url: ${JSON.stringify(prefix + 'find')}})`);
  assert.equal(await page.run(mark('launch')), dispatchedAt);
});

await fixture({ platform: 'android', launchUrl: prefix + 'lock', startupDelay: 700 }, async page => {
  await confirm(page, '鸣笛寻车');
  await cancel(page);
  await until(page, 'widgetFixture.restored');
  assert.equal(await page.run(`!!document.querySelector('${review}')`), false);
  assert.equal(await page.run('widgetFixture.takes'), 0);
});

await fixture({ platform: 'openharmony' }, async page => {
  await until(page, 'widgetFixture.takes > 0 && widgetFixture.concurrent === 0');
  await page.run(`widgetLaunch({ action: 'find' }, true); widgetEmit('appStateChange', {isActive: true});`);
  assert.equal(await page.run('widgetFixture.concurrent'), 1);
  await page.run(`widgetHidden(true); widgetEmit('appStateChange', {isActive: false}); widgetRelease();`);
  await until(page, 'widgetFixture.concurrent === 0');
  assert.equal(await page.run(mark('launch')), undefined);
  await page.run('widgetHidden(false)');
  await confirm(page, '鸣笛寻车');
  assert.equal(await page.run('widgetFixture.maxConcurrent'), 1);
});

await fixture({ platform: 'ios', mailbox: { action: 'climate-heat', target: JSON.stringify(['demo', 'demo-c10', 'DEMO••8821']) } }, async page => {
  await confirm(page, '极速升温');
  await cancel(page);
});

await fixture({ platform: 'ios', mailbox: { action: 'climate-heat', target: 'invalid-fixture-target' } }, async page => {
  await until(page, 'document.body.textContent.includes("绑定的车辆或预设已不可用")');
  assert.equal(await page.run(`!!document.querySelector('${review}')`), false);
  assert.equal(await page.run('widgetFixture.vehicleRequests'), 0);
});

await fixture({ platform: 'android' }, async page => {
  await confirm(page, '鸣笛寻车');
  assert.equal(await page.run('widgetFixture.takes'), 0);
}, '?widget-control=find&vehicle=demo%3Ademo-c10');

await fixture({ platform: 'android' }, async page => {
  await until(page, 'document.body.textContent.includes("桌面卡片里的车辆已切换")');
  assert.equal(await page.run(`!!document.querySelector('${review}')`), false);
  assert.equal(await page.run('widgetFixture.vehicleRequests'), 0);
}, '?widget-control=find&vehicle=demo%3Aold');

console.log('Widget launch, recovery, polling and confirmation scenarios passed');
