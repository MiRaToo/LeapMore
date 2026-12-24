import assert from 'node:assert/strict';
import { browser, wait } from './cdp.mjs';

const app = process.env.LEAPMORE_DEMO_ORIGIN ?? 'http://127.0.0.1:5175/';
const b = await browser('about:blank', 320, 700);
async function until(expression) {
  for (let i = 0; i < 80; i++) {
    if (await b.run(expression)) return;
    await wait(60);
  }
  assert.fail(expression + ' at ' + await b.run("location.hash + ' ' + document.querySelector('.record-range-toggle')?.ariaLabel"));
}
const collapsed = `document.querySelectorAll('.record-month').length > 0 &&
  !document.querySelector('.record-month [aria-expanded=true], .record-day')`;
const expanded = `document.querySelectorAll('.record-month').length > 0 &&
  !document.querySelector('.record-month [aria-expanded=false], .record-day:not([open])') &&
  document.querySelectorAll('.record-day .trip-row').length ===
    [...document.querySelectorAll('.record-month > button > span')].reduce((n, el) => n + parseInt(el.textContent), 0)`;
async function choose(label) {
  await b.click('.record-view-toggle');
  await until("!!document.querySelector('.record-fold-options')");
  const rect = await b.run("document.querySelector('.record-view .range-menu').getBoundingClientRect().toJSON()");
  assert.ok(rect.left >= 0 && rect.right <= 320);
  await b.click('.record-fold-options [aria-label="' + label + '"]');
}
try {
  await b.navigate(app);
  await until('!!document.querySelector(".app-view")');
  await b.run(`localStorage.setItem('leapmore.mode', '"demo"');
    localStorage.setItem('leapmore.activeVehicle', '"demo-c10"');
    localStorage.setItem('leapmore.recordPeriod', '"all"');
    for (const kind of ['trips','charges']) localStorage.removeItem('leapmore.recordDefaultExpanded.' + kind);`);
  await b.reload();
  await until("!!document.querySelector('.home-cards')");
  await b.run("location.hash = '/records?tab=trips'");
  await until(collapsed);
  await choose('默认展开');
  await until(expanded);
  await b.click('.record-day summary');
  await until("!!document.querySelector('.record-day:not([open])')");
  await b.click('#record-tab-1');
  await until(collapsed);
  await choose('默认展开');
  await until(expanded);
  await choose('默认收起');
  await until(collapsed);
  await b.click('.record-month > button');
  await b.click('#record-tab-0');
  await until(expanded);
  await b.click('.record-month > button');
  await b.run("location.hash = '/home'");
  await until("!!document.querySelector('.home-cards')");
  await b.run("location.hash = '/records?tab=trips'");
  await until(expanded);
  await b.reload();
  await until(expanded);
  await b.click('#record-tab-1');
  await until(collapsed);
  await b.click('.record-range-toggle');
  await b.click('.record-range [aria-label="本月"]');
  // During the first hour of a month the newest demo charge can still be last month's.
  await until("!!document.querySelector('.record-day, .record-period-empty')");
  assert.equal(await b.run("!!document.querySelector('.record-day[open]')"), false);
  if (await b.run("!!document.querySelector('.record-day')")) {
    await choose('默认展开');
    await until("!!document.querySelector('.record-day .trip-row') && !document.querySelector('.record-day:not([open])')");
  }
  assert.deepEqual(b.errors, []);
  console.log('记录分组通过：跨月逐条展开、分别记忆、切换、刷新、本月、窄屏');
} finally { await b.close(); }
