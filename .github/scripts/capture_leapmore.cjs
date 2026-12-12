#!/usr/bin/env node
/**
 * Manually refresh the site from an already-built local LeapMore App.
 *   node .github/scripts/capture_leapmore.cjs ../LeapLink/app/dist [--write]
 * Use a build with the local C10 model (LEAPMORE_LOCAL_3D_DEMO=1).
 * Requires Node 20+, Playwright 1.51+ (Chromium), cwebp and ffmpeg with libx264.
 * Set CHROMIUM_PATH to use an installed Chromium/Edge instead of Playwright's browser.
 * Without --write all outputs stay in a temporary directory. No release or App files change.
 */
'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

const [build, write] = process.argv.slice(2);
assert(build && (!write || write === '--write'), 'Usage: capture_leapmore.cjs <app/dist> [--write]');
const site = path.resolve(__dirname, '../..');
const dist = fs.realpathSync(build);
const entry = path.join(dist, 'index.html');
const appHTML = fs.readFileSync(entry, 'utf8');
assert(appHTML.includes('<title>LeapMore</title>'), 'Expected the local LeapMore build');
assert(fs.existsSync(path.join(dist, 'car3d-demo/view.html')), 'Use a build that includes the local C10 demo model');
const work = fs.mkdtempSync(path.join(tmpdir(), 'leapmore-preview-'));
const assets = path.join(work, 'assets');
fs.mkdirSync(assets);
const out = name => path.join(assets, name);
const raw = name => path.join(work, name + '.png');
const origin = 'http://127.0.0.1:5325';

async function localApp(route) {
  const url = new URL(route.request().url());
  if (url.origin !== origin || route.request().method() !== 'GET') return route.abort();
  const file = path.resolve(dist, '.' + (url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname)));
  if (!file.startsWith(dist + path.sep) || !fs.existsSync(file) ||
      !fs.realpathSync(file).startsWith(dist + path.sep)) return route.abort();
  return route.fulfill({ path: file });
}

async function capture(browser) {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
    locale: 'zh-CN', timezoneId: 'Asia/Shanghai', colorScheme: 'dark', reducedMotion: 'reduce',
    serviceWorkers: 'block',
  });
  const context = page.context();
  await context.route('**/*', localApp);
  await context.routeWebSocket('**/*', socket => socket.close());
  await page.addInitScript(() => {
    localStorage.setItem('leapmore.mode', '"demo"');
    localStorage.setItem('leapmore.activeVehicle', '"demo-c10"');
  });
  // The fixture's evening trip and charging session should have finished.
  const day = fs.statSync(entry).mtime.toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
  await page.clock.setFixedTime(new Date(day + 'T21:42:00+08:00'));
  const el = selector => page.locator(selector).first();
  const settle = () => page.evaluate(() => new Promise(resolve => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  }));
  async function go(route, selector) {
    if (page.url() === 'about:blank') await page.goto(origin + '/#/' + route);
    else await page.evaluate(next => { location.hash = '/' + next; }, route);
    await el(selector).waitFor();
    await settle();
  }
  async function click(selector) {
    await el(selector).click();
    await settle();
  }
  async function shot(key, text) {
    await page.getByText(text, { exact: false }).filter({ visible: true }).first().waitFor({ timeout: 8000 });
    await settle();
    await page.evaluate(async () => { await document.fonts.ready; });
    await page.screenshot({ path: raw(key), animations: 'disabled' });
    console.log('Captured', key);
  }

  await go('records', '.trip-row');
  await click('[aria-label=行程显示] [aria-label=卡片]');
  await shot('trip-cards', '行程记录');
  await click('.trip-row');
  const axis = el('[aria-label=行程采样时间轴]');
  await axis.waitFor();
  const points = Number(await axis.getAttribute('aria-valuemax'));
  assert(points > 1, 'Expected a demo trip with a route');
  // Follow the actual timeline with the App's point selector. No reconstructed UI.
  const rect = await axis.boundingBox();
  await page.touchscreen.tap(rect.x + 1, rect.y + rect.height / 2);
  for (let i = 0; i < points; i++) {
    await axis.press(i === 0 ? 'Home' : 'ArrowRight');
    await axis.evaluate(node => node.blur());
    await el('[aria-label=行程采样时间轴][aria-valuenow="' + (i + 1) + '"]').waitFor();
    await settle();
    await page.screenshot({ path: raw('route-' + i) });
  }
  await page.touchscreen.tap(rect.x + .48 * rect.width, rect.y + rect.height / 2);
  await settle();
  await shot('trips', '车速');
  await click('[aria-label=导出轨迹]');
  await click('.track-export-sheet .seg button:last-child');
  await shot('track-export', '导出长图');
  const downloading = page.waitForEvent('download');
  await click('.track-export-sheet .accent');
  await (await downloading).saveAs(raw('track-poster'));
  await el('.track-export-sheet').waitFor({ state: 'hidden' });
  await page.getByText('已导出轨迹长图').waitFor({ state: 'hidden' });
  await click('[aria-label=显示行程数据]');
  if (await el('.trip-metrics-handle[aria-expanded=false]').isVisible()) await click('.trip-metrics-handle');
  await shot('trip-data', '续航达成率');

  await go('records?tab=charges', '[aria-label=充电显示]');
  await click('[aria-label=充电显示] [aria-label=卡片]');
  await shot('charges', '充电记录');
  await go('charges/demo-charge-0', '.record-stack');
  await el('.charge-info[aria-busy=false]').waitFor({ state: 'attached' });
  if (await el('.record-stack[data-active=data]').isVisible()) await click('.record-face-switch');
  await shot('charge-detail', '电池最低温');
  await click('.record-face-switch');
  if (await el('.trip-metrics-handle[aria-expanded=false]').isVisible()) await click('.trip-metrics-handle');
  await shot('charge-fees', '估算取电');
  await click('[aria-label=修改本次电费]');
  await el('[aria-label=本次实付金额]').fill('46.80');
  await shot('edit-fee', '修改本次电费');
  await page.keyboard.press('Escape');

  await go('energy', '.energy-grid');
  await shot('statistics', '里程与能耗');
  await click('[aria-label=编辑]');
  for (const key of ['breakdownRing', 'monthDriveMap']) {
    await click('.card-edit-toolbar button');
    await click('[aria-label=卡片类别] button:nth-child(3)');
    if (key === 'breakdownRing') await shot('choose-stats', '添加统计卡片');
    await click('[data-card-option=' + key + ']');
  }
  // Use the demo account's card editor so the three charts fit without clipping.
  const keep = ['cost', 'breakdownRing', 'monthDriveMap'];
  const cards = await page.locator('[data-energy-card]').evaluateAll(nodes => nodes.map(node => node.dataset.energyCard));
  for (const key of cards) {
    if (!keep.includes(key)) await click('[data-energy-card=' + key + '] .card-del');
  }
  await click('[aria-label=完成]');
  await el('.drive-grid').waitFor();
  await el('.app-view').evaluate(node => node.scrollTo({ top: 0, behavior: 'instant' }));
  await settle();
  await shot('energy-map', '近三月行驶图');

  await go('widgets?from=mine', '.widget-picker');
  await click('.widget-picker button:last-child');
  await shot('widgets', '桌面宽度');
  await click('.widget-picker button:nth-child(2)');
  await click('.widget-columns button:last-child');
  await shot('widget-medium', '5×2');
  await click('.widget-picker button:first-child');
  await shot('widget-small', '2×2');
  await go('quick-controls', '.app-view');
  await shot('shortcuts', '选择绑定车辆');

  await go('records-source', '.source-opt');
  await click('.source-opt:has-text("手机记录 + HA 同步")');
  await shot('data-sources', '登录 Home Assistant');
  await click('[aria-label=导出记录]');
  await shot('records-export', '导出 CSV');
  await page.keyboard.press('Escape');
  await go('records-source?setting=tariff', 'dialog[open]');
  await shot('tariff', '保存电价');
  await page.keyboard.press('Escape');
  await go('ha', '[aria-label="HA 地址"]');
  await shot('ha-connect', '服务器地址');
  await go('location', '.location-position');
  await shot('location', '步行到车');
  await go('climate', '[aria-label=空调电源]');
  await click('[aria-label=主驾座椅加热]');
  await click('[aria-label=空调电源]');
  await shot('climate', '发送座舱设置');

  await go('home', '.home-entries');
  await el('.home-model[data-model-status=full]').waitFor({ timeout: 90000 });
  await shot('vehicle', '我的 C10');
  await click('.home-entries .entry:has-text("胎压")');
  await shot('tires', '四轮胎压');
  await click('.tire-sheet [aria-label=关闭]');
  await click('.home-entries .entry:has-text("控制")');
  await shot('controls', '车辆控制');
  await page.keyboard.press('Escape');
  await go('appearance', '.appearance-sheet');
  await click('[aria-label=背景] button:last-child');
  await el('.c3d-stage[data-model-status=full]').waitFor();
  await shot('appearance', '本地车模');

  await go('charging', '.charging-status');
  await click('[aria-label=模拟插枪状态]');
  await click('dialog[open] .charge-option:has-text("充电中")');
  await shot('charging', '结束充电');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await settle();
  // Sample the two native CSS waves at a fixed cadence independent of capture speed.
  const waves = await page.evaluateHandle(() => document.getAnimations().filter(a => a.animationName === 'uc-pool-drift'));
  assert.equal(await waves.evaluate(list => list.length), 2);
  for (let i = 0; i < 108; i++) {
    await waves.evaluate((list, frame) => {
      for (const animation of list) { animation.pause(); animation.currentTime = frame * 1000 / 24; }
    }, i);
    await page.screenshot({ path: raw('wave-' + i) });
  }
  await context.close();
  return points;
}

function clip(input, name, rate) {
  execFileSync('ffmpeg', ['-v', 'error', '-framerate', String(rate), '-i', raw(input + '-%d'),
    '-vf', 'scale=624:-2:flags=lanczos,setsar=1', '-c:v', 'libx264', '-preset', 'slow', '-threads', '3',
    '-crf', '18', '-pix_fmt', 'yuv420p', '-an', '-movflags', '+faststart', out(name + '.mp4')]);
}

async function renderSite(browser, points) {
  const page = await browser.newPage({ viewport: { width: 1320, height: 630 }, reducedMotion: 'reduce' });
  await page.goto(pathToFileURL(path.join(site, 'index.html')).href);
  const keys = await page.evaluate(() => features.app.flatMap(group => Object.keys(group.screens)));
  assert.equal(new Set(keys).size, keys.length);
  for (const key of keys) {
    assert(/^[a-z-]+$/.test(key));
    execFileSync('cwebp', ['-quiet', '-lossless', '-m', '5', raw(key), '-o', out(key + '.webp')]);
  }
  clip('route', 'trip-replay', Math.ceil(points / 4.5));
  clip('wave', 'charging-live', 24);
  // Use the staged screenshots for both covers, even in preview-only mode.
  await page.locator('.handset img').evaluateAll((images, base) => Promise.all(images.map(image => {
    image.src = base + new URL(image.src).pathname.split('/').pop();
    return image.decode();
  })), pathToFileURL(assets + path.sep).href);
  await page.addStyleTag({ content: '.site-head,.hero .version,.hero-actions{display:none} .hero-inner{min-height:630px} .hero-copy p{color:#c1cfd3} .platform-note{margin-top:22px;font-size:16px;color:#92a7ab}' });
  await page.screenshot({ path: out('leapmore-cover.jpg'), quality: 96 });
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.addStyleTag({ content: '.hero-actions{display:flex} .feature-list{height:170px} .feature{justify-content:center}' });
  await page.screenshot({ path: raw('app-overview') });
  execFileSync('cwebp', ['-quiet', '-m', '6', '-q', '93', '-sharp_yuv', raw('app-overview'), '-o', out('app-overview.webp')]);
  await page.close();
}

async function main() {
  console.log('Working directory', work);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true });
  try {
    const points = await capture(browser);
    await renderSite(browser, points);
  } finally {
    await browser.close();
  }
  assert.equal(fs.readFileSync(entry, 'utf8'), appHTML, 'App build changed during capture. Please retry.');
  if (write) {
    const digest = createHash('sha256');
    const files = fs.readdirSync(assets).sort();
    for (const name of files) digest.update(fs.readFileSync(out(name)));
    const version = digest.digest('hex').slice(0, 12);
    const index = path.join(site, 'index.html');
    const html = fs.readFileSync(index, 'utf8').replace(
      /((?:leapmore-cover\.jpg|style\.css|app\.js|(?:trips|charging)\.webp)\?v=)[\w-]+/g,
      (_, url) => url + version);
    for (const name of files) fs.copyFileSync(out(name), path.join(site, 'assets', name));
    fs.writeFileSync(index, html);
    console.log('Updated', files.length, 'site assets. Review the descriptions in app.js for any UI changes.');
  } else console.log('Preview only. Review', assets);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
