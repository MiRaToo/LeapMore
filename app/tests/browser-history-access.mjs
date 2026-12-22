// Run with Vite and a disposable Chromium profile. No user login, server, or vehicle.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { browser, wait } from './cdp.mjs';

const app = process.env.LEAPMORE_DEMO_ORIGIN ?? 'http://127.0.0.1:5175/';
assert.equal(new URL(app).hostname, '127.0.0.1');
const page = await browser('about:blank', 375, 810);
const recordKey = 'backend-records:' + createHash('md5').update('demo-user').digest('hex');

// Use the same React and QueryClient modules as the mobile application. The test
// component exposes only its public hook results to the assertions below.
async function mount(recordKey) {
  const module = async name => {
    const entry = performance.getEntriesByType('resource').find(row => new URL(row.name).pathname.endsWith('/' + name));
    if (!entry) throw Error('Vite module not loaded: ' + name);
    return import(entry.name);
  };
  const { default: React } = await module('react.js');
  const { default: { createRoot } } = await module('react-dom_client.js');
  const { QueryClient, QueryClientProvider } = await module('@tanstack_react-query.js');
  const { useHA } = await module('useHA.ts');
  const { useRecordBackend } = await module('useRecordBackend.ts');
  const { secureGet, secureSet } = await module('secure.ts');
  const { haTripTrack } = await module('ledger.ts');
  const { applyRecordEnergy } = await module('recordEnergy.ts');
  const { saveDataset } = await module('localDatabase.ts');
  const { trackPrefix } = await module('cacheKeys.ts');
  const vin = 'LFA00000000000002';
  const car = { id: 'fixture-car', vin, nickname: '授权测试', model: 'C10', year: 2026, source: 'live',
    shared: true, grants: { control: false, mileage: true, location: true } };
  const link = id => ({ kind: 'server', url: location.origin + '/fixture', instanceId: 'fixture', deviceId: id,
    accountScope: 'backend:fixture:' + id, token: 'demo-token-only-for-local-tests-' + id, vehicles: [car] });
  await secureSet('leapmotor-session', { account: { userId: 'demo-user' } });
  await secureSet(recordKey, link('records'));
  const scope = { protocol_version: 1, source_id: 'test-source', dataset_id: 'test-set', vehicle_id: 'archive-ref' };
  const at = Math.floor(Date.now() / 1000);
  const api = {
    failures: {}, calls: [], issues: [], enabled: true, recordsOnly: true, link: null,
    cars: [car], car, archiveFault: '', expiry: 0, tab: 'trips', period: 'recent', ranges: [],
    async switchTo(id) {
      api.recordsOnly = !id;
      api.link = id ? link(id) : null;
      if (id) await secureSet('leapmore-backend', api.link);
      api.render();
    },
    async check() {
      const { ha, sync } = api;
      const vehicles = api.recordsOnly ? await sync.refresh() : api.cars;
      await ha.recheckHistory(vehicles);
    },
    async phoneActive() {
      return (await secureGet('leapmotor-session'))?.account.userId === 'demo-user';
    },
    energy(capacityKwh) {
      const { trips, charges } = applyRecordEnergy(api.ha.records, { capacityKwh, acEfficiency: 80, dcEfficiency: 90 });
      return [trips[0]?.energyKwh, charges[0]?.kwh, charges.find(row => row.id === 'ha-charge-older')?.energyBasis];
    },
    async cachedTrack() {
      const { config } = api.ha;
      await saveDataset(trackPrefix(config, vin) + JSON.stringify('test-trip') + ':20000',
        [{ at: Date.now(), position: { coordinate: 'wgs84', lat: 40, lon: 116 } }]);
      return haTripTrack(config, vin, 'test-trip', new AbortController().signal);
    },
    async remount() {
      api.root.unmount();
      api.client.clear();
      api.ha = null;
      api.start();
    },
  };
  const fetch = window.fetch.bind(window);
  window.fetch = async (input, options) => {
    const url = new URL(input instanceof Request ? input.url : input, location.href);
    if (url.origin !== location.origin) throw new Error('External services disabled');
    if (!url.pathname.startsWith('/fixture/api/v1/')) return fetch(input, options);
    const op = url.pathname.slice('/fixture/api/v1/'.length);
    const body = JSON.parse(options.body);
    api.calls.push(op);
    if (body.days) api.ranges.push([op, body.days]);
    if (op !== 'vehicles' && (!op.startsWith('history/') || body.vehicle_ref !== car.id)) api.issues.push(op);
    const fault = api.failures[op];
    if (op === api.pause) {
      api.pause = '';
      await new Promise(resolve => { api.resume = resolve; });
    }
    if (fault === 'offline') throw new TypeError('offline');
    if (typeof fault === 'number') return new Response('', { status: fault });
    if (fault) return Response.json({ error: { code: fault } });
    const answers = {
      vehicles: api.cars.map(c => ({ ...c, shareExpiresAt: api.expiry })),
      'history/v1/info': { ...scope, ready: true, supports_omit_location: true },
      'history/v1/vehicles': { ...scope, vehicles: api.archiveFault === 'empty' ? [] :
        [{ vehicle_id: scope.vehicle_id, vin: api.archiveFault === 'mismatch' ? 'OTHER000000000001' : vin }] },
      'history/v1/bootstrap': { ...scope, items: [], has_more: false, cursor: 'c1' },
      'history/v1/pull': { ...scope, changes: [], has_more: false, next_cursor: 'c2' },
      'history/trips/list': { vin, trips: [{ id: 'test-trip', started_at: at - 2300, ended_at: at - 1100,
        distance_km: 47.6, point_count: 2, energy_source: 'soc', start_soc: 85, end_soc: 75, energy_kwh: 6.7 }] },
      'history/charging/history': { vin, sessions: [{ id: 'test-charge', started_at: at - 6300,
        ended_at: at - 3800, charge_type: 'ac', kwh: 18.6, energy_source: 'soc', soc_start: 30, soc_end: 50 }] },
      'history/charging/records/v1': { ...scope, vin, contract_version: 1, snapshot_id: 'test', coverage: 'partial',
        requested_range: { from_ms: body.from_ms, to_ms: body.to_ms }, has_more: false,
        rows: [{ record_id: 'older', started_at_ms: (at - 45 * 86400) * 1000,
          ended_at_ms: (at - 45 * 86400 + 600) * 1000, phase: 'completed', charge_type: 'dc',
          energy: { kwh: 9, basis: 'battery_vehicle_estimate', coverage: 'complete', evidence: 'estimated', sources: ['power'] } }] },
    };
    if (!Object.hasOwn(answers, op)) api.issues.push(op);
    return Response.json({ result: answers[op] });
  };
  function Fixture() {
    const sync = useRecordBackend(api.recordsOnly ? 'demo-user' : undefined, vin, api.enabled);
    const ha = useHA({ cloudVin: vin, vehicleId: api.recordsOnly ? 'phone-ref' : car.id,
      backend: api.link ?? sync.connection, recordsOnly: api.recordsOnly, reloadRecords: sync.refresh, enabled: api.enabled,
      location: true, mileage: true, standalone: false, viewingRecords: true, viewingSettings: false,
      viewingLocation: false, viewingCharging: false, viewingTripDetail: false, recordTab: api.tab, recordPeriod: api.period });
    api.sync = sync;
    api.ha = ha;
    api.active = api.enabled;
    return null;
  }
  api.start = () => {
    api.root = createRoot(document.body.appendChild(document.createElement('div')));
    api.client = new QueryClient({ defaultOptions: { queries: { staleTime: 15000, retry: 1 } } });
    api.render = () => api.root.render(React.createElement(QueryClientProvider, { client: api.client }, React.createElement(Fixture)));
    api.render();
  };
  window.fixture = api;
  api.start();
}

const run = source => page.run('(async () => { const f = window.fixture; ' + source + ' })()');
const read = expr => run('return ' + expr);
async function until(expr, timeout = 6500) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    assert.deepEqual(page.errors, []);
    if (await read(expr)) return;
    await wait(50);
  }
  throw Error(expr + ' timed out: ' + JSON.stringify(await read(
    '({ calls: f.calls?.slice(-10), history: f.ha?.historyIssue, error: f.ha?.error, sync: f.sync?.issue })')));
}
const ready = 'f.ha?.archiveExport && !f.ha.syncing && f.ha.records.trips[0]?.distanceKm === 47.6 && f.ha.records.charges[0]?.kwh === 18.6';
const blocked = '!!f.ha?.historyIssue && !f.ha.connected && !f.ha.archiveExport && !f.ha.vin && !f.ha.records.trips.length && !f.ha.records.charges.length';
async function rejected(command) {
  const status = await run('try { await ' + command + '; return false; } catch { return true; }');
  assert.equal(status, true, command + ' must reject');
}

async function manualHistory(recordsOnly) {
  const first = await read('f.ha.lastRecordSync');
  assert.ok(first > 0);
  // Pause during a real request, then complete the old response after the
  // switch. Neither cancellation nor focus/invalidation may mark a success.
  await run("f.pause='history/charging/history'; f.resume=null; f.pending=f.ha.refresh()");
  await until('!!f.resume');
  await run('f.ha.setConfig({...f.ha.config, auto:false})');
  await until('!f.ha.autoSync && !f.ha.syncing');
  await run('f.resume(); await f.pending; f.resume=null');
  const historyCount = () => read("f.calls.filter(op=>op.startsWith('history/')).length");
  const paused = await historyCount();
  await run('await f.remount()');
  await until('f.ha?.canSync && !f.ha.autoSync && ' + ready);
  assert.equal(await read('f.ha.lastRecordSync'), first, 'persist only successfully completed syncs');
  for (const tab of ['charges', 'energy', 'trips']) {
    await run('f.tab=' + JSON.stringify(tab) + '; f.period="all"; f.render()');
    await wait(100);
    await run("window.dispatchEvent(new Event('online')); document.dispatchEvent(new Event('visibilitychange'));" +
      "await f.client.invalidateQueries({queryKey:['ha']}); await f.ha.refresh()");
  }
  await wait(200);
  assert.equal(await historyCount(), paused, 'no history reads on remount, route, focus, reconnect, invalidation or ordinary refresh');
  await run("f.tab='trips'; f.period='recent'; f.render(); f.failures={'history/charging/history':'offline'}");
  assert.equal(await read('f.ha.syncNow()'), false, 'partial request failure must not count as a successful sync');
  await until(ready);
  assert.equal(await read('f.ha.lastRecordSync'), first);
  await run('f.failures={}; f.oldSync=f.ha.syncNow; f.ha.setConfig({...f.ha.config,days:7})');
  await until('f.ha.config.days===7 && !f.ha.lastRecordSync && ' + ready);
  const seven = await historyCount();
  assert.equal(await read('f.oldSync()'), false, 'a stale button cannot resync another window');
  assert.equal(await historyCount(), seven);
  await run('f.ranges=[]');
  assert.deepEqual(await read('Promise.all([f.ha.syncNow(),f.ha.syncNow()])'), [true, true]);
  await until('f.ha.lastRecordSync > ' + first + ' && !f.ha.syncing');
  assert.deepEqual(await read('f.ranges.sort()'), [['history/charging/history', 7], ['history/trips/list', 7]]);
  assert.equal(await historyCount(), seven + 4, 'one binding check and one ledger with no full archive in manual mode');
  await run('f.ranges=[]; f.ha.setConfig({...f.ha.config, days:90})');
  await until('f.ha.config.days===90 && !f.ha.lastRecordSync && ' + ready);
  assert.equal(await read('f.ha.syncNow()'), true);
  await until('f.ha.lastRecordSync && f.ha.partialRecordSync && f.ha.records.charges.some(c=>c.kwh===9)');
  assert.deepEqual(await read('f.ranges.sort()'), [['history/charging/history', 31], ['history/trips/list', 90]]);
  const longSync = await read('f.ha.lastRecordSync');
  await run("f.failures={'history/charging/records/v1':'offline'}");
  assert.equal(await read('f.ha.syncNow()'), false);
  await run('f.failures={}; await f.remount()');
  await until('f.ha?.config?.days===90 && f.ha.partialRecordSync && f.ha.records.charges.some(c=>c.kwh===9) && ' + ready);
  assert.equal(await read('f.ha.lastRecordSync'), longSync);
  const beforeProjection = await historyCount();
  assert.deepEqual(await read('f.energy(50)'), [5, 10, 'power']);
  assert.deepEqual(await read('f.energy(null)'), [null, null, 'power']);
  assert.deepEqual(await read('f.energy(60)'), [6, 12, 'power']);
  assert.deepEqual(await read('[f.ha.records.trips[0].energyKwh, f.ha.records.charges[0].kwh]'), [6.7, 18.6]);
  assert.equal(await historyCount(), beforeProjection, 'changing capacity reuses raw facts without a server write or refresh');
  assert.equal(await read('!!(await f.ha.archiveExport.read(new AbortController().signal)).data.cursor'), true);
  assert.equal(await read('f.ha.lastRecordSync'), longSync, 'explicit archive export is not a trip/charge sync');
  await run('f.enabled=false; f.render()');
  await until('!f.active && f.ha.canSync === ' + !recordsOnly);
  assert.equal(await read('f.ha.syncNow()'), !recordsOnly, 'legacy disabled full connection allows a one-off sync only');
  await run('f.enabled=true; f.ha.setConfig({...f.ha.config, days:30, auto:true}); f.render()');
  await until('f.ha.autoSync && f.ha.config.days===30 && ' + ready);
  console.log('PASS manual-only history, cache, persisted time, scope, partial failures and explicit archive', recordsOnly ? 'records only' : 'full connection');
}

try {
  await page.send('Network.enable');
  await page.send('Network.setBlockedURLs', { urls: ['https://*', 'wss://*'] });
  await page.send('Storage.clearDataForOrigin', { origin: new URL(app).origin, storageTypes: 'all' });
  await page.navigate(app + '#/login');
  await until('!!document.querySelector("#login-phone")');
  await page.run('(' + mount.toString() + ')(' + JSON.stringify(recordKey) + ')');
  await until(ready);
  await manualHistory(true);
  assert.equal(await read('!!(await f.ha.archiveExport.read(new AbortController().signal)).data.cursor'), true);
  await run("f.failures = {'history/trips/list':'offline', 'history/charging/history':'offline'}; await f.ha.refresh()");
  await until(ready);
  assert.equal(await read('!!f.ha.historyIssue'), false);
  console.log('PASS offline ledger keeps the last authorized records');

  for (const [op, error, explanation] of [['trips/list', 403, '记录访问被拒绝'], ['charging/history', 401, '本机的身份验证'],
    ['v1/info', 'vehicle_unavailable', '无法匹配当前车辆'], ['v1/info', 'ha_auth', 'Home Assistant 授权'],
    ['trips/list', 'upstream_auth', '后端的零跑登录'], ['v1/vehicles', 'empty', '无法匹配当前车辆'],
    ['v1/vehicles', 'mismatch', '无法匹配当前车辆']]) {
    const differentVehicle = op === 'v1/vehicles';
    await run('f.previous = f.ha.archiveExport; f.failures = ' + JSON.stringify(differentVehicle ? {} : { ['history/' + op]: error })
      + '; f.archiveFault = ' + JSON.stringify(differentVehicle ? error : '') + '; await f.ha.refresh()');
    await until(blocked);
    assert.ok((await read('f.ha.historyIssue')).includes(explanation), 'explain this specific rejection');
    await rejected('f.previous.read(new AbortController().signal)');
    assert.equal(await read('f.phoneActive()'), true);
    const count = await read('f.calls.length');
    await run('await f.ha.refresh()');
    await wait(1250);
    assert.equal(await read('f.calls.length'), count, 'no retries while denied');
    if (error === 401) {
      await run('await f.remount()');
      await until('f.ha?.ready && f.sync.connection && (' + blocked + ')');
    }
    await rejected('f.check()');
    await until(blocked);
    await run('f.failures = {}; f.archiveFault = ""; await f.check()');
    await until(ready);
    await rejected('f.previous.read(new AbortController().signal)');
    console.log('PASS', op, error, 'blocks cache and export until explicit successful recovery');
  }
  await run("f.pause = 'history/v1/pull'; f.export = f.ha.archiveExport.read(new AbortController().signal).then(() => true, () => false)");
  await until('!!f.resume');
  await run("f.failures = {'history/trips/track':'forbidden'}");
  await rejected('f.cachedTrack()');
  await until(blocked);
  assert.equal(await run('f.resume(); return f.export'), false, 'reject a previously started export');
  await run('f.failures = {}; await f.check()');
  await until(ready);
  await run('f.expiry = Date.now() + 1200; await f.sync.refresh(); f.enabled = false; f.render()');
  await until('!f.ha?.connected && !f.ha.records.trips.length && !!f.sync.issue');
  await run('f.expiry = 0; await f.check(); f.enabled = true; f.render()');
  await until(ready);
  console.log('PASS no denied track cache fallback, shared grant expires with sync paused');

  for (const change of ['f.cars = []', 'f.failures = {vehicles:403}', 'f.cars = [{...f.car, grants:{...f.car.grants, mileage:false}}]']) {
    await run(change + '; await f.sync.refresh()');
    await until('!f.ha.connected && !f.ha.records.trips.length && !f.ha.archiveExport && !!f.sync.issue');
    assert.equal(await read('f.phoneActive()'), true);
    await run('f.cars = [f.car]; f.failures = {}; await f.check()');
    await until(ready);
  }
  console.log('PASS loss of vehicle, 403 or mileage downgrade immediately hides records; manual check can recover');

  for (const fault of ['empty', 'vehicle_unavailable']) {
    await run(fault === 'empty' ? 'f.cars=[]; await f.sync.refresh()' :
      "f.failures={vehicles:'vehicle_unavailable'}; await f.sync.refresh()");
    await until(blocked + ' && f.sync.waitingForMatch && f.ha.autoRecovery');
    if (fault === 'empty') {
      await run('await f.remount()');
      await until(blocked + ' && f.ha.ready && f.sync.waitingForMatch && f.ha.autoRecovery');
    }
    await run("f.cars=[f.car]; f.failures={}; window.dispatchEvent(new Event('online'))");
    await until(ready);
    assert.equal(await read('f.phoneActive()'), true);
  }
  console.log('PASS a temporarily missing record-only vehicle survives restart and recovers without a login');

  await run("f.archiveFault = 'empty'; await f.ha.refresh()");
  await until(blocked + ' && f.ha.autoRecovery');
  const paused = await read('f.calls.length');
  await run("window.dispatchEvent(new Event('pagehide')); f.archiveFault = ''");
  await wait(8300);
  assert.equal(await read('f.calls.length'), paused, 'no polling while the app is hidden');
  await run("window.dispatchEvent(new Event('pageshow'))");
  await until(ready);
  assert.equal(await read('f.phoneActive()'), true);
  assert.equal(await read(`f.calls.slice(${paused}).filter(s=>s==='vehicles').length`), 1, 'one vehicle check');
  console.log('PASS record-only match auto-recovers after foreground without logging the phone out');

  await run("f.archiveFault = 'mismatch'; await f.ha.refresh()");
  await until(blocked);
  await run("f.ha.setConfig({...f.ha.config,auto:false}); f.archiveFault = ''");
  await until('!f.ha.autoRecovery');
  const manualOnly = await read('f.calls.length');
  await run("window.dispatchEvent(new Event('online'))");
  await wait(1500);
  assert.equal(await read('f.calls.length'), manualOnly, 'manual sync must remain manual');
  await run("f.ha.setConfig({...f.ha.config,auto:true}); f.failures={'history/charging/history':403}");
  await until('f.ha.autoRecovery');
  await run("window.dispatchEvent(new Event('online'))");
  await until(blocked + ' && f.ha.historyIssue.includes("记录访问被拒绝") && !f.ha.autoRecovery');
  await run("f.failures={}; window.dispatchEvent(new Event('online'))");
  await wait(1600);
  assert.ok(await read(blocked), 'positive denial stops automatic checks');
  await run('await f.check()');
  await until(ready);
  console.log('PASS disabled auto stays paused and a later 403 ends automatic checks');

  await run("await f.switchTo('device-a')");
  await until('f.ha?.config?.backendScope.endsWith("device-a") && ' + ready);
  await manualHistory(false);
  await run("f.failures = {'history/v1/info':'vehicle_unavailable'}; await f.ha.refresh()");
  await until(blocked + ' && f.ha.autoRecovery');
  await run("f.failures = {}; f.pause='history/charging/history'; f.resume = null");
  await until('!!f.resume && f.ha.historyChecking', 12000);
  assert.ok(await read(blocked));
  await run("await f.switchTo('new-device')");
  await until('f.ha?.config?.backendScope.endsWith("new-device") && ' + ready);
  await run("f.resume(); await f.switchTo('device-a')");
  await until('f.ha?.config?.backendScope.endsWith("device-a") && ' + blocked);
  await until(ready, 12000);
  console.log('PASS timer restores full backend records and ignores a late check for another pairing');
  await run('f.old = f.ha.config; f.failures = {"history/trips/list":403}; await f.ha.refresh()');
  await until(blocked);
  await run("f.failures = {}; await f.switchTo('device-b')");
  await until('f.ha?.config?.backendScope.endsWith("device-b") && ' + ready);
  await run('f.old.denyHistoryAccess("unauthorized")');
  await until(ready);
  await run("await f.switchTo('device-a')");
  await until(blocked);
  await run('await f.check()');
  await until(ready);
  assert.deepEqual(await read('f.issues'), []);
  assert.deepEqual(page.errors, []);
  console.log('PASS a re-pairing cannot read or release another device authorization');
} finally {
  await page.close();
}
