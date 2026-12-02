import assert from 'node:assert/strict';
import { browser, wait } from './cdp.mjs';

const app = process.env.LEAPMORE_DEMO_ORIGIN ?? 'http://127.0.0.1:5175/';
const tab = await browser('about:blank');
const toggle = '[role=switch][aria-label="使用 Key 显示高清底图"]';
const input = '[aria-label="高德地图 Key"]';
const publicTile = '.amap-tiles img:not(.amap-key-image)';
const keyedMap = '.amap-key-image';
const goodKey = '1'.repeat(32), invalidKey = '2'.repeat(32);
const requests = [];
const mockPixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/t7cAAAAASUVORK5CYII=';
const mockErrors = [];

async function until(expression) {
  for (let i = 0; i < 80; i++) {
    const result = await tab.run(expression);
    if (result) return result;
    await wait(100);
  }
  assert.fail('Expected: ' + expression);
}
async function clickText(label) {
  const search = '[...document.querySelectorAll("button")].find(button => button.textContent.trim() === ' + JSON.stringify(label) + ')';
  await until('!!(' + search + ')');
  await tab.run('(' + search + ').click()');
}
async function route(path) {
  await tab.run('location.hash = ' + JSON.stringify(path));
}
async function enterKey(key) {
  await tab.run('(() => { const input = document.querySelector(' + JSON.stringify(input) + '); ' +
    'Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ' + JSON.stringify(key) + '); ' +
    'input.dispatchEvent(new Event("input", { bubbles:true })); })()');
}

tab.on('Fetch.requestPaused', async ({ request, requestId }) => {
  try {
    const url = new URL(request.url);
    let body = mockPixel, type = 'image/png';
    if (url.pathname === '/v3/staticmap') {
      const params = url.searchParams;
      const requestKey = params.get('key');
      const size = /^([0-9]+)\*([0-9]+)$/.exec(params.get('size') ?? '');
      assert.ok(size);
      assert.equal(params.get('scale'), '2');
      assert.match(params.get('location'), /^-?[0-9]+\.[0-9]{6},-?[0-9]+\.[0-9]{6}$/);
      assert.ok(Number(params.get('zoom')) <= 16);
      requests.push(requestKey);
      if (requestKey === goodKey) {
        const [width, height] = size.slice(1).map(n => Number(n) * 2);
        body = await tab.run('(() => { const image = document.createElement("canvas"); image.width = ' + width +
          '; image.height = ' + height + '; return image.toDataURL().split(",")[1]; })()');
      } else {
        type = 'application/json';
        body = Buffer.from(JSON.stringify({ status: '0', info: 'INVALID_USER_KEY' })).toString('base64');
      }
    }
    await tab.send('Fetch.fulfillRequest', { requestId, responseCode: 200,
      responseHeaders: [{ name: 'Content-Type', value: type }], body });
  } catch (error) {
    mockErrors.push(String(error));
    await tab.send('Fetch.failRequest', { requestId, errorReason: 'Failed' }).catch(() => {});
  }
});

try {
  await tab.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 760, deviceScaleFactor: 3, mobile: true });
  await tab.send('Fetch.enable', { patterns: [
    '*://webrd*.is.autonavi.com/*', '*://webst*.is.autonavi.com/*', '*://tile.openstreetmap.org/*',
    'https://restapi.amap.com/v3/staticmap?*',
  ].map(urlPattern => ({ urlPattern })) });
  await tab.send('Storage.clearDataForOrigin', { origin: new URL(app).origin, storageTypes: 'local_storage,indexeddb' });
  await tab.navigate(app);
  await clickText('我知道了');
  await clickText('使用演示账号');
  await clickText('进入车辆');
  await route('/amap');
  await until('document.querySelector(' + JSON.stringify(toggle) + ')?.disabled');
  await enterKey(goodKey);
  await clickText('保存');
  await route('/trips/demo-trip-0');
  await until('!!document.querySelector(' + JSON.stringify(publicTile) + ')');
  assert.ok(await tab.run('(() => { const view = document.querySelector(".amap-view"); const tile = view.querySelector("img"); ' +
    'return Number(new URL(tile.src).searchParams.get("z")) === Math.floor(Number(view.dataset.mapZoom)) + 1 ' +
    '&& parseFloat(tile.style.width) < 256 && !!view.querySelector(".amap-route"); })()'));
  assert.deepEqual(requests, []);

  await route('/amap');
  await until('document.querySelector(' + JSON.stringify(toggle) + ')?.disabled === false');
  assert.equal(await tab.run('document.querySelector(' + JSON.stringify(toggle) + ').getAttribute("aria-checked")'), 'false');
  await tab.click(toggle);
  await clickText('保存');
  await route('/trips/demo-trip-0');
  await until('document.querySelector(' + JSON.stringify(keyedMap) + ')?.style.visibility === "visible"');
  assert.deepEqual(requests, [goodKey]);
  assert.equal(await tab.run('document.querySelectorAll(' + JSON.stringify(publicTile) + ').length'), 0);
  assert.equal(await tab.run('!!document.querySelector(".amap-route")'), true);
  const point = await tab.run('(() => { const area = document.querySelector(".amap-drag"); ' +
    'area.scrollIntoView({ block:"center" }); const box = area.getBoundingClientRect(); return { x: box.x + 32, y: box.y + 30 }; })()');
  const imageLeft = () => tab.run('parseFloat(document.querySelector(' + JSON.stringify(keyedMap) + ').style.left)');
  const previousLeft = await imageLeft();
  const touch = (type, offset) => tab.send('Input.dispatchTouchEvent', { type,
    touchPoints: offset === undefined ? [] : [{ x: point.x + offset, y: point.y }] });
  await touch('touchStart', 0);
  await touch('touchMove', 24);
  await touch('touchEnd');
  await wait(450);
  assert.ok(Math.abs(await imageLeft() - previousLeft - 24) < 1);
  assert.deepEqual(requests, [goodKey]);

  await tab.click('[aria-label="地图设置"]');
  for (let i = 0; i < 4 && await tab.run('document.querySelector(".amap-view").dataset.mapStyle') !== 'satellite'; i++) {
    await tab.click('[aria-label="切换底图"]');
  }
  await until('document.querySelector(".amap-view").dataset.mapStyle === "satellite"');
  assert.equal(await tab.run('!!document.querySelector(' + JSON.stringify(keyedMap) + ')'), false);
  assert.match(await tab.run('document.querySelector(' + JSON.stringify(publicTile) + ').src'), /webst/);

  await tab.click('[aria-label="切换底图"]');
  await route('/amap');
  await until('document.querySelector(' + JSON.stringify(toggle) + ')?.getAttribute("aria-checked") === "true"');
  await enterKey(invalidKey);
  await clickText('保存');
  await route('/trips/demo-trip-0');
  for (let i = 0; i < 80 && !requests.includes(invalidKey); i++) await wait(100);
  await until('!document.querySelector(' + JSON.stringify(keyedMap) + ') && !!document.querySelector(' + JSON.stringify(publicTile) + ')');
  assert.equal(requests.filter(key => key === invalidKey).length, 1);

  await route('/amap');
  await clickText('清除自填 Key');
  await route('/amap');
  await until('document.querySelector(' + JSON.stringify(toggle) + ')?.disabled === true');
  assert.equal(await tab.run('document.querySelector(' + JSON.stringify(toggle) + ').getAttribute("aria-checked")'), 'false');
  assert.deepEqual(mockErrors, []);
  assert.deepEqual(tab.errors, []);
  console.log('高分屏公共瓦片、授权 Key 开关、高清静态图、卫星模式及无效 Key 回退通过。');
} finally {
  await tab.close();
}
