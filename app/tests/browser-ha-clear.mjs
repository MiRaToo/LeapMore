// Disposable local Vite and Chromium only. Never use an existing profile or HA instance.
import assert from 'node:assert/strict';
import { browser } from './cdp.mjs';
import { input, until } from './backend-integration.mjs';

const app = new URL(process.env.LEAPMORE_DEMO_ORIGIN);
assert.equal(app.hostname, '127.0.0.1');
assert.match(process.env.LEAPMORE_CDP_ORIGIN ?? '', /^http:\/\/127\.0\.0\.1:\d+$/);

// HA uses one vehicle slot. Simulate a previous sync of A followed by a switch to B,
// with automatic discovery paused and either a current or a stale local binding.
async function seed(mode) {
  const { saveDataset } = await import('/src/data/localDatabase.ts');
  const { trackPrefix, archivePointer, archiveKey, historyKey } = await import('/src/data/ha/cacheKeys.ts');
  const { archiveHead } = await import('/src/data/ha/archiveStore.ts');
  const config = { localScope: 'qa-clear', url: 'http://127.0.0.1:9', mappings: {}, days: 30, auth: 'manual', auto: false };
  const previous = 'LFA00000000000001', selected = 'LFA00000000000002';
  const local = (key, value) => localStorage.setItem('leapmore.' + key, JSON.stringify(value));
  const binding = mode === 'matching' ? selected : previous;
  const authorized = mode === 'matching' || mode === 'cross-car';
  local('mode', 'ha');
  local('activeVehicle', 'ha-local');
  local('source', authorized ? 'off' : 'ha');
  if (mode !== 'unconfigured') local('haSettings', config);
  local('haSelectedCars.v2', { [JSON.stringify([config.localScope, config.url])]: selected });
  local('haAutoBindings.v2', { [JSON.stringify([config.localScope, config.url, 'ha-local'])]:
    { vin: binding, mapping: {}, archiveId: 'archive-' + binding } });
  if (authorized) await (await import('/src/platform/secure.ts')).secureSet('ha-credential',
    { access: 'synthetic-qa', origin: config.url });
  const keys = [];
  for (const vin of [previous, selected]) {
    const id = 'archive-' + vin;
    const track = trackPrefix(config, vin) + 'synthetic';
    const archive = archiveKey(config, 'qa', 'qa', id), pointer = archivePointer(config, id);
    const head = archiveHead(config, id), generation = 'synthetic-' + id;
    await saveDataset(track, [1]);
    await saveDataset(archive, { test: true });
    await saveDataset(pointer, archive);
    await saveDataset(head, { generation });
    keys.push([track, pointer, archive, head]);
  }
  const unscoped = historyKey(config, 'ha-local');
  await saveDataset(unscoped, { test: true });
  return [...keys, [unscoped]];
}

for (const mode of ['matching', 'cross-car', 'signed-out', 'unconfigured']) {
  const tab = await browser('about:blank', 360, 780);
  const valid = mode === 'matching';
  const authorized = valid || mode === 'cross-car';
  try {
    await tab.send('Network.enable');
    await tab.send('Network.setBlockedURLs', { urls: ['https://*', 'http://127.0.0.1:9/*', 'http://192.*'] });
    await tab.send('Storage.clearDataForOrigin', { origin: app.origin, storageTypes: 'all' });
    await tab.navigate(app.href + '#/login');
    await until(tab, '!!document.querySelector("#login-phone")', 'synthetic login');
    const keys = await tab.run(`(${seed.toString()})(${JSON.stringify(mode)})`);
    await tab.reload();
    await tab.run('location.hash="/records-source"');
    const status = authorized ? '已连接' : '未连接';
    await until(tab, `document.querySelector('a[href="#/ha"]')?.innerText.includes("${status}")`, 'HA session restored');
    await tab.click('a[href="#/data-management"]');
    await until(tab, '!!document.querySelector("button[aria-label=清除本机记录]")', 'account data');
    await tab.click('button[aria-label=清除本机记录]');
    await input(tab, '[aria-label="输入清除本机记录"]', '清除本机记录');
    if (authorized) assert.ok(await tab.run('document.querySelector("dialog[open]").innerText.includes("尾号 0002")'));
    await until(tab, '!!document.querySelector("dialog[open] .danger:enabled")', 'confirmed');
    await tab.click('dialog[open] .danger');
    await until(tab, '/已清除本机记录|清除未完成|无法核对当前车辆/.test(document.body.innerText)', 'clear result');
    assert.equal(await tab.run('document.body.innerText.includes("已清除本机记录")'), valid);
    if (!valid) assert.ok(await tab.run('document.querySelector("dialog[open] [role=alert]")?.innerText.includes("无法核对当前车辆")'));
    await tab.reload();
    const remain = await tab.run(`(async keys => {
      const { readDataset } = await import('/src/data/localDatabase.ts');
      return Promise.all(keys.map(row => Promise.all(row.map(async key => !!await readDataset(key)))));
    })(${JSON.stringify(keys)})`);
    assert.ok(remain[0].every(Boolean), 'another car must remain unchanged');
    assert.ok(remain[1].every(exists => exists === !valid), 'clearing requires a verified selected car');
    assert.ok(remain[2][0], 'an old unqualified HA history key cannot be attributed to this car');
    if (!authorized) assert.equal(await tab.run('JSON.parse(localStorage.getItem("leapmore.source"))'), 'ha');
    assert.deepEqual(tab.errors, []);
    console.log('PASS', mode, 'track, archive and pointer ownership after reload');
  } finally { await tab.close(); }
}
