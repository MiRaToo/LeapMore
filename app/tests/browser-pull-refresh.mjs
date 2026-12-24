// Run only against a loopback development server in a disposable Chromium profile.
import assert from 'node:assert/strict';
import { browser, wait } from './cdp.mjs';
import { until } from './backend-integration.mjs';

const app = new URL(process.env.LEAPMORE_DEMO_ORIGIN ?? 'http://127.0.0.1:5175/');
assert.equal(app.hostname, '127.0.0.1');
const tab = await browser('about:blank', 390, 844);
const { run, send } = tab;
const move = async (type, dy) => {
  await send('Input.dispatchTouchEvent', { type, touchPoints: dy == null ? [] : [{ x: 233, y: 105 + dy }] });
  await wait(28);
};
async function start(distance) {
  await move('touchStart', 0);
  await move('touchMove', 32);
  await move('touchMove', distance);
}
async function release(cancel = false) {
  await move(cancel ? 'touchCancel' : 'touchEnd');
  await wait(260);
  assert.equal(await run('!!document.querySelector(".app-view [data-pull], .app-view .scroll-pulling")'), false);
}
const motion = value => send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] });
const count = () => run('window.pulls.length');
const button = '.app-view button[data-pull-refresh]';
const indicator = '.app-view .pull-indicator';

try {
  await send('Storage.clearDataForOrigin', { origin: app.origin, storageTypes: 'local_storage,indexeddb' });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await tab.navigate(app.href);
  await until(tab, '!!document.querySelector(".app-view")', 'app shell');
  await run(`localStorage.setItem('leapmore.mode', '"demo"');
    localStorage.setItem('leapmore.activeVehicle', '"demo-c10"');
    localStorage.setItem('leapmore.recordPeriod', '"week"'); location.hash='/home'`);
  await tab.reload();
  await run(`window.pulls = [];
    document.addEventListener('click', e => {
      if (e.target.matches('button[data-pull-refresh]')) window.pulls.push(e.target.ariaLabel);
    }, true)`);

  for (const [path, page, action, message] of [
    ['/home', '.home .hero', '刷新车况', '演示车况已更新'],
    ['/records', '.records-page', '刷新记录', '当前为本机演示记录'],
    ['/records?tab=charges', '.records-page', '刷新记录', '当前为本机演示记录'],
    ['/energy', '.energy-page', '刷新统计', '当前为本机演示数据'],
  ]) {
    await motion('no-preference');
    await run('location.hash=' + JSON.stringify(path));
    await until(tab, `document.querySelector('${button}:enabled')?.ariaLabel === '${action}'`, action);
    await wait(300);
    await run(`window.pulls.length = 0; document.querySelector('.app-view').scrollTop = 0`);
    assert.equal(await run(`document.querySelectorAll('${button}').length`), 1, 'Only the active page can refresh');
    assert.equal(await run(`getComputedStyle(document.querySelector('${button}')).clipPath`), 'inset(50%)');
    const y = () => run(`document.querySelector('${page}').getBoundingClientRect().top`);
    const mark = () => run(`document.querySelector('${indicator}').dataset.pull`);
    const top = await y();

    await move('touchStart', 0);
    await move('touchMove', 32);
    assert.equal(await run(`getComputedStyle(document.querySelector('${indicator}')).opacity`), '0');
    await move('touchMove', 83);
    assert.equal(await mark(), 'dragging');
    await release();

    await start(110);
    await move('touchMove', 35);
    await release();
    await start(110);
    await release(true);
    await start(110);
    await run('window.dispatchEvent(new Event("blur"))');
    await release();
    assert.equal(await count(), 0, 'Short, reversed, cancelled and interrupted gestures must not refresh');
    assert.equal(await y(), top);

    await start(84);
    assert.equal(await mark(), 'ready');
    assert.equal(await count(), 0, 'Wait until release');
    assert.ok(Math.abs(await y() - top - 84 / (3 + 84 / 36)) < .2, path + ' should follow the statistics curve');
    assert.equal(await run(`getComputedStyle(document.querySelector('${indicator}')).backgroundColor`), 'rgba(0, 0, 0, 0)');
    await release();
    assert.equal(await y(), top);
    assert.equal(await count(), 1);
    assert.ok(await run(`document.body.innerText.includes('${message}')`), path + ' dispatches its own operation');

    await motion('reduce');
    await start(120);
    assert.equal(await mark(), 'ready');
    assert.equal(await y(), top);
    assert.equal(await run(`document.querySelector('${indicator} svg').getAnimations().length`), 0);
    await release();
    assert.equal(await count(), 2);
    if (path.startsWith('/records')) {
      assert.equal(await run('document.querySelector(".record-summary-top").ariaExpanded'), 'false', 'Pull must not toggle the summary');
    }
    await run(`document.querySelector('${button}').focus()`);
    for (const type of ['keyDown', 'keyUp']) {
      await send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13,
        text: type === 'keyDown' ? '\r' : '' });
    }
    assert.deepEqual(await run('window.pulls'), [action, action, action], path + ' accessible refresh');
    console.log('PASS', path, 'threshold, release, cancellation, reduced motion and keyboard');
  }

  await motion('no-preference');
  assert.equal(await run('!!document.querySelector(".stats-actions [aria-label=刷新统计]")'), false);
  await run('document.querySelector(".app-view").scrollTop = 80');
  assert.ok(await run('document.querySelector(".app-view").scrollTop > 0'));
  await start(190);
  await release();
  assert.equal(await count(), 3, 'Reaching the top mid-scroll is not a refresh');
  await tab.click('.stats-actions [aria-label=编辑]');
  await until(tab, '!!document.querySelector(".energy-card.editing")', 'edit mode');
  assert.equal(await run(`!!document.querySelector('${button}')`), false);
  await start(120);
  await release();
  assert.equal(await count(), 3, 'Editing cards must not refresh');
  await tab.click('.stats-actions [aria-label=完成]');
  await until(tab, `!!document.querySelector('${button}:enabled')`, 'edit complete');
  await start(120);
  await run('location.hash="/records"');
  await until(tab, '!!document.querySelector(".records-page")', 'switch while pulling');
  await release();
  assert.equal(await count(), 3, 'A retained page must not complete an old pull');
  await tab.click('.record-range-toggle');
  await tab.click('.record-range .range-menu button[aria-label="最近一次"]');
  await until(tab, '!!document.querySelector(".trip-metrics-handle")', 'latest trip metrics');
  const handle = await run(`(() => {
    const { left, width, top, height } = document.querySelector('.trip-metrics-handle').getBoundingClientRect();
    return { x: left + width / 2, y: top + height / 2 };
  })()`);
  assert.equal(await run('document.querySelector(".app-view").scrollTop'), 0);
  for (const dy of [0, 25, 70, 105]) {
    await send('Input.dispatchTouchEvent', { type: dy ? 'touchMove' : 'touchStart', touchPoints: [{ x: handle.x, y: handle.y - dy }] });
    await wait(28);
  }
  await release();
  assert.equal(await run('document.querySelector(".trip-metrics-handle").ariaExpanded'), 'true');
  assert.equal(await count(), 3, 'Expanding the trip metrics must not trigger a refresh');
  assert.deepEqual(tab.errors, []);
  console.log('PASS mid-scroll, editing, route change and trip detail drag guards');
} finally { await tab.close(); }
