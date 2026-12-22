// Test the production split and one failed local resource request without using a real account.
import assert from 'node:assert/strict';
import { preview } from 'vite';
import { browser, wait } from './cdp.mjs';

const site = await preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 0, strictPort: true } });
const base = 'http://127.0.0.1:' + site.httpServer.address().port + '/';
let tab;
async function until(expression) {
  for (let n = 0; n < 200; n++) {
    if (await tab.run(expression)) return;
    await wait(50);
  }
  assert.fail('Page did not reach ' + expression);
}
async function press(label) {
  const find = `[...document.querySelectorAll('button,a')].find(e =>
    e.getClientRects().length && e.textContent.trim() === ${JSON.stringify(label)})`;
  await until('!!' + find);
  await tab.run(find + '.click()');
}

try {
  tab = await browser('about:blank', 390, 844);
  await tab.send('Network.enable');
  await tab.send('Network.setCacheDisabled', { cacheDisabled: true });
  const external = ['https://*', 'wss://*'];
  await tab.send('Network.setBlockedURLs', { urls: [...external, base + 'assets/Energy-*.js'] });
  await tab.navigate(base);
  for (const label of ['我知道了', '使用演示账号', '进入车辆']) await press(label);
  await until('document.body.innerText.includes("我的 C10")');
  assert.equal(await tab.run('performance.getEntriesByType("resource").some(r => r.name.includes("/assets/Energy-"))'), false);
  const failed = 'document.querySelector("[role=alert]")?.textContent.includes("重新加载")';
  await tab.run('location.hash="/energy"');
  await until(failed);
  await tab.click('.tabbar [aria-label="车辆"]');
  await until('document.body.innerText.includes("我的 C10")');
  await tab.click('.tabbar [aria-label="统计"]');
  await until(failed);
  await tab.send('Network.setBlockedURLs', { urls: external });
  await press('重新加载');
  await until('!!document.querySelector(".energy-card .card")');
  await tab.click('.tabbar [aria-label="我的"]');
  await until('document.body.innerText.includes("故障诊断与导出")');
  assert.deepEqual(tab.errors, []);
  console.log('PASS packaged demo, deferred statistics, navigation during failure and recovery on reload');
} finally {
  await tab?.close();
  await site.close();
}
