// From app/ with local Vite + a disposable Chromium profile, plus the Python service checkout and its venv.
// This test clears storage for the Vite origin. Use an isolated test browser. Console output contains only aggregates.
// The reported ms span the first archive request to the corresponding IndexedDB readback (75 ms poll interval).
// LEAPMORE_DEMO_ORIGIN=http://127.0.0.1:5242/ LEAPMORE_CDP_ORIGIN=http://127.0.0.1:9542 \
// LEAPMORE_SERVICE_ROOT=../../LeapToHA LEAPMORE_PYTHON=/path/to/python node tests/browser-backend-archive.mjs
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { browser, wait } from './cdp.mjs';
import { input, pressButton, shows, until, capture, homeReady } from './backend-integration.mjs';

function loopback(name) {
  const endpoint = new URL(process.env[name]);
  assert.equal(endpoint.hostname, '127.0.0.1');
  assert.equal(endpoint.protocol, 'http:');
  assert.ok(endpoint.port && !endpoint.username && !endpoint.password);
  return endpoint.origin;
}
const origin = loopback('LEAPMORE_DEMO_ORIGIN');
loopback('LEAPMORE_CDP_ORIGIN');
const repository = resolve(process.env.LEAPMORE_SERVICE_ROOT);
const python = process.env.LEAPMORE_PYTHON || 'python3.12';
const seedFile = fileURLToPath(new URL('./backend-archive-fixture.py', import.meta.url));
const archiveOps = ['v1/bootstrap', 'v1/pull', 'v2/membership', 'v2/memberships'];
const positionKeys = ['2', '3', '3724', '3725', '2190', '2191', 'longitude', 'latitude', 'legacy_latitude_wgs84', 'legacy_longitude_wgs84'];

async function seed(env) {
  const child = spawn(python, ['-I', '-B', seedFile, repository], {
    cwd: repository, env, stdio: ['ignore', 'pipe', 'inherit'], timeout: 900_000,
  });
  const result = once(child, 'close');
  let latest;
  for await (const line of createInterface({input: child.stdout})) {
    latest = JSON.parse(line);
    console.log('seed', JSON.stringify(latest));
  }
  assert.equal((await result)[0], 0, 'commute fixture failed');
  assert.equal(latest.day, 7);
  return latest;
}

// Observe the real HTTP traffic. The app handles requests, parsing, storage and cursor selection unmodified.
// Do not log credentials, vehicle references, response bodies, coordinates or opaque pagination tokens.
async function monitor(phone, base, vehicle) {
  const inflight = new Map();
  const pending = new Set();
  const api = base + '/api/v1/';
  const prefix = api + 'history/';
  let current;
  await phone.send('Network.enable', {maxTotalBufferSize: 64 * 1024 * 1024, maxResourceBufferSize: 4 * 1024 * 1024});
  await phone.send('Network.setBlockedURLs', {urls: ['https://*', 'wss://*']});
  phone.on('Network.requestWillBeSent', ({requestId, request}) => {
    if (request.method === 'POST' && request.url.startsWith(api) && request.url.slice(api.length).startsWith('control/')) {
      current.errors.push('unexpected control request');
    }
    if (request.method !== 'POST' || !request.url.startsWith(prefix)) return;
    const op = request.url.slice(prefix.length);
    const params = JSON.parse(request.postData);
    const row = {op, at: performance.now(), params};
    current.history.push(row);
    if (params.vehicle_ref !== vehicle || !!params.omit_location !== current.hidden) current.errors.push('scope:' + op);
    if (current.hidden && op === 'trips/track') current.errors.push('unauthorized track');
    inflight.set(requestId, {phase:current, row});
  });
  phone.on('Network.responseReceived', ({requestId, response}) => {
    const pending = inflight.get(requestId);
    if (pending && response.status !== 200) pending.phase.errors.push(pending.row.op + ':' + response.status);
    if (current && response.url.startsWith(api) && response.status >= 400) {
      current.httpErrors.push(response.url.slice(api.length).split('?')[0] + ':' + response.status);
    }
  });
  phone.on('Network.loadingFailed', ({requestId}) => {
    const pending = inflight.get(requestId);
    if (pending) pending.phase.errors.push('cancelled:' + pending.row.op);
    inflight.delete(requestId);
  });
  phone.on('Network.loadingFinished', ({requestId, encodedDataLength}) => {
    const entry = inflight.get(requestId);
    if (!entry) return;
    inflight.delete(requestId);
    const {row, phase} = entry;
    const older = row.op === 'charging/records/v1';
    if (!older && !archiveOps.includes(row.op)) return;
    if (!older) phase.bytes += encodedDataLength;
    const job = phone.send('Network.getResponseBody', {requestId}).then(({body, base64Encoded}) => {
      const {result} = JSON.parse(base64Encoded ? Buffer.from(body, 'base64').toString() : body);
      if (older) {
        row.coverage = result.coverage;
        row.reason = result.coverage_reason;
        row.count = result.rows.length;
        return;
      }
      const {source_id, dataset_id, vehicle_id} = result;
      phase.scope ??= {source_id, dataset_id, vehicle_id};
      if (!vehicle_id || source_id !== phase.scope.source_id || dataset_id !== phase.scope.dataset_id ||
          vehicle_id !== phase.scope.vehicle_id || row.params.vehicle_id !== vehicle_id) phase.errors.push('wrong page scope');
      row.nextPage = result.next_page_token;
      row.more = result.has_more;
      row.cursor = result.cursor ?? result.next_cursor;
      row.count = (result.items ?? result.changes ?? []).length;
      for (const item of result.items ?? result.changes ?? []) {
        const data = item.data;
        if ((item.entity_type ?? item.op.split('.')[0]) !== 'observation') continue;
        if (phase.ids.has(data.observation_id)) phase.errors.push('duplicate observation');
        phase.ids.add(data.observation_id);
        if (positionKeys.some(k => Object.hasOwn(data.signals_raw, k))) phase.wirePositions++;
      }
      row.parsed = true;
    }).catch(() => phase.errors.push('unreadable page:' + row.op)).finally(() => pending.delete(job));
    pending.add(job);
  });
  return (label, hidden) => {
    const phase = current = {label, hidden, history:[], errors:[], httpErrors:[], ids:new Set(), bytes:0, wirePositions:0};
    phase.calls = op => phase.history.filter(row => row.op === op);
    phase.settled = () => !pending.size && !inflight.size;
    return phase;
  };
}

// This function is evaluated inside the fresh test page. Report only counts and equality checks.
async function stored(scope, hidden, cursor, keys) {
  const {loadBackend} = await import('/src/data/ha/backend.ts');
  const {readDataset} = await import('/src/data/localDatabase.ts');
  const {archiveKey, ledgerKey} = await import('/src/data/ha/cacheKeys.ts');
  const {archiveHead, archiveReader} = await import('/src/data/ha/archiveStore.ts');
  const connection = await loadBackend();
  if (!connection || connection.vehicles.length !== 1) return;
  const [vehicle] = connection.vehicles;
  const config = {url: connection.url, localScope: connection.accountScope + (hidden ? ':no-position' : ''),
    backendVehicle:vehicle.id,hideLocation:hidden,days:30};
  const key = archiveKey(config, scope.source_id, scope.dataset_id, scope.vehicle_id);
  const snapshot = await readDataset(archiveHead(config, scope.vehicle_id));
  if (snapshot?.scope !== key || snapshot.cursor !== cursor) return;
  const archive = {observations:{},records:{},membership:{}};
  const reader = archiveReader(snapshot);
  for await (const block of reader.observations()) Object.assign(archive.observations,block);
  for await (const group of reader.records()) for (const row of group) {
    archive.records[row.key]=row.record;
    archive.membership[row.key]=row.membership;
  }
  await reader.verify();
  const ledger = await readDataset(ledgerKey(config, vehicle.vin));
  if (!ledger) return;
  const frames = Object.values(archive.observations);
  const records = Object.entries(archive.records);
  let links = 0, invalid = 0;
  for (const [id, record] of records) {
    const member = archive.membership[id];
    const ids = member?.observation_ids ?? [];
    // The recorder reports partial coverage for appended membership hints. Verify every ID it advertises.
    if (member?.membership_revision !== record.membership_revision || !ids.length ||
        member.coverage !== record.membership_coverage || !['partial', 'complete'].includes(member.coverage) ||
        record.observation_count !== ids.length ||
        ids.length !== new Set(ids).size || ids.some(k => !Object.hasOwn(archive.observations, k))) invalid++;
    links += ids.length;
  }
  return {
    observations: frames.length, times: new Set(frames.map(f => f.received_at_ms)).size,
    wrongVehicle: frames.filter(f => f.vehicle_id !== scope.vehicle_id).length,
    positions: frames.filter(f => keys.some(k => Object.hasOwn(f.signals_raw, k))).length,
    trips: records.filter(([, row]) => row.kind === 'trip').length,
    charges: records.filter(([, row]) => row.kind === 'charge').length,
    memberships: Object.keys(archive.membership).length, links, invalid,
    partialMemberships: records.filter(([, row]) => row.membership_coverage === 'partial').length,
    ledgerTrips: ledger.trips.length, ledgerCharges: ledger.charges.length,
    uniqueTrips: new Set(ledger.trips.map(t => t.id)).size, uniqueCharges: new Set(ledger.charges.map(t => t.id)).size,
    trackPoints: ledger.trips.reduce((total, trip) => total + (trip.pointCount ?? 0), 0),
    grants: vehicle.grants, scoped: !!config.localScope,
  };
}
async function committed(phone, phase, known, before) {
  const full = !before;
  const op = full ? 'v1/bootstrap' : 'v1/pull';
  const deadline = Date.now() + 120_000;
  for (;;) {
    assert.equal(phone.errors.length, 0, 'browser exception');
    assert.deepEqual(phase.errors, []);
    const pages = phase.calls(op);
    const final = pages.at(-1);
    if (Date.now() > deadline) throw Error('archive timeout: ' + phase.label + ', pages=' + pages.length);
    if (!final?.parsed || !final.cursor || final.more || !phase.settled()) { await wait(75); continue; }
    const args = JSON.stringify([phase.scope, phase.hidden, final.cursor, positionKeys]);
    const counts = await phone.run('(' + stored.toString() + ')(...' + args + ')');
    if (!counts) { await wait(75); continue; }
    const ms = Math.round(performance.now() - pages[0].at);
    if (full) {
      assert.ok(pages.length > 1 && !pages[0].params.page_token);
      assert.equal(phase.calls('v1/pull').length, 0);
      assert.ok(phase.calls('v2/memberships').length >= 1, 'expected batched record membership');
      assert.ok(phase.calls('v2/membership').length >= 1, 'expected follow-up pages for long drives');
      for (const [i, page] of pages.entries()) {
        assert.equal(page.more, i + 1 !== pages.length);
        if (i) assert.ok(page.params.page_token && page.params.page_token === pages[i-1].nextPage, 'broken page chain');
      }
    } else {
      assert.equal(phase.calls('v1/bootstrap').length, 0, 'incremental reload must not bootstrap');
      assert.equal(phase.calls('v2/memberships').length + phase.calls('v2/membership').length, 0);
      assert.ok(pages[0].params.cursor === before.cursor, 'must resume from committed cursor');
      assert.ok(final.cursor !== before.cursor && phase.ids.size > 0, 'expected new samples after service restart');
    }
    assert.equal(counts.observations, (before?.observations ?? 0) + phase.ids.size);
    assert.ok(counts.observations >= known.polls);
    assert.equal(counts.times, counts.observations);
    assert.equal(counts.wrongVehicle + counts.invalid, 0);
    assert.equal(counts.grants.location, !phase.hidden);
    assert.equal(counts.grants.control, false);
    assert.ok(counts.scoped && counts.grants.mileage);
    for (const key of ['trips', 'ledgerTrips', 'uniqueTrips']) assert.equal(counts[key], known.trips, key);
    for (const key of ['charges', 'ledgerCharges', 'uniqueCharges']) assert.equal(counts[key], known.charges, key);
    assert.equal(counts.memberships, known.trips + known.charges);
    assert.ok(counts.links > 0);
    if (phase.hidden) assert.equal(counts.positions + counts.trackPoints + phase.wirePositions, 0);
    else assert.ok(counts.positions >= known.polls && counts.trackPoints > 0 && phase.wirePositions > 0);
    const report = {phase:phase.label, ms, archiveBytes:phase.bytes, pages:pages.length,
      wireObservations:phase.ids.size, wirePositions:phase.wirePositions,
      membershipBatches:phase.calls('v2/memberships').length, membershipPages:phase.calls('v2/membership').length, ...counts};
    return {cursor:final.cursor, observations:counts.observations, report};
  }
}

async function summary(phone, phase, charges, count) {
  await phone.run('location.hash=' + JSON.stringify(charges ? '/records?tab=charges' : '/records'));
  await until(phone, '!!document.querySelector(".record-range-toggle")', 'record list');
  if (!await phone.run('document.querySelector(".record-range-toggle").textContent.includes("全部")')) {
    await phone.click('.record-range-toggle');
    await phone.run('[...document.querySelectorAll(".range-menu button")].find(b=>b.textContent==="全部").click()');
  }
  const title = charges ? '全部充电统计' : '全部行程统计';
  await until(phone, `document.querySelector('[aria-label="${title}"] .record-summary-top > span:nth-child(2) .dm-source')?.textContent === '${count}'`, title);
  await until(phone, '!document.querySelector(".record-summary-note[role=status]")', 'record history loaded');
  if (charges) {
    // "All" also asks for sessions older than 31 days. This window predates the new seven-day index.
    await shows(phone, '部分充电记录暂不可用');
    const older = phase.calls('charging/records/v1').at(-1);
    assert.equal(older?.coverage, 'partial');
    assert.equal(older.reason, 'range_may_predate_index_start');
    assert.equal(older.count, 0);
  } else assert.ok(!await phone.run('!!document.querySelector(".record-summary-note")'));
}

async function verifyArchive(env, known) {
  assert.equal(env.LEAPMORE_SIMULATE, '1');
  assert.equal(env.LEAPMORE_SCENARIO, 'commute');
  assert.equal(env.LEAPMORE_BIND, '127.0.0.1');
  assert.equal(env.LEAPMORE_TEST_ORIGIN, origin);
  assert.match(env.LEAPMORE_DATA_DIR, /\/leapmore-archive-[a-zA-Z0-9_-]+$/);
  const temp = createServer().listen(0, '127.0.0.1');
  await once(temp, 'listening');
  const port = temp.address().port;
  temp.close();
  await once(temp, 'close');
  const base = 'http://127.0.0.1:' + port;
  let child, phone;
  const admin = async (op, body = {}) => {
    const response = await fetch(base + '/admin/v1/' + op, {
      method: 'POST', headers:{'Content-Type':'application/json', Authorization:'Bearer ' + env.LEAPMORE_ADMIN_TOKEN},
      body:JSON.stringify(body), signal:AbortSignal.timeout(10_000), redirect:'error',
    });
    assert.equal(response.status, 200, 'admin ' + op);
    return (await response.json()).result;
  };
  async function start(previousSamples = known.polls) {
    child = spawn(python, ['-B', '-m', 'server'], {
      cwd:repository, env:{...env, PORT:String(port)}, stdio:['ignore', 'ignore', 'inherit'],
    });
    for (let i = 0; i < 150; i++) {
      if (child.exitCode != null) throw Error('standalone process exited');
      if (await fetch(base + '/healthz', {redirect:'error',signal:AbortSignal.timeout(2000)}).then(r=>r.ok).catch(()=>false)) {
        const status = await admin('status');
        assert.ok(status.simulated && status.scenario === 'commute' && status.archive_ready);
        assert.equal(status.vehicles.length, 2);
        const car = status.vehicles.find(v => v.trips === known.trips);
        assert.ok(car && car.charges === known.charges && !car.problem);
        // The current state is published before the archive transaction commits.
        // Wait for both so a restart really adds a new sample for cursor testing.
        if (car.received_at && car.samples > previousSamples) return car;
      }
      await wait(100);
    }
    throw Error('standalone startup timed out');
  }
  async function stop() {
    if (!child || child.exitCode != null) return;
    const exited = once(child, 'exit');
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 12_000);
    try { await exited; } finally { clearTimeout(timer); }
  }
  const press = label => pressButton(phone, label);
  async function verifyPhase(phase, before) {
    await homeReady(phone);
    if (phase.hidden) await shows(phone, '车辆定位未授权');
    const result = await committed(phone, phase, known, before);
    await summary(phone, phase, false, known.trips);
    await summary(phone, phase, true, known.charges);
    await phone.run('location.hash="/home"');
    await homeReady(phone);
    await wait(350);
    assert.deepEqual(phase.errors, []);
    assert.deepEqual(phase.httpErrors, []);
    assert.equal(phase.calls('v1/bootstrap').length, before ? 0 : result.report.pages);
    assert.equal(phase.calls('v1/pull').length, before ? result.report.pages : 0);
    assert.equal(phone.errors.length, 0);
    Object.assign(result.report, {historyRequests:phase.history.length, olderThan31Days:'partial',
      historyErrors:phase.errors.length, browserErrors:phone.errors.length, httpErrors:phase.httpErrors});
    console.log('commit', JSON.stringify(result.report));
    return result;
  }
  async function verifyExport(result, label) {
    const dir = await mkdtemp(join(env.LEAPMORE_DATA_DIR, 'download-'));
    await phone.send('Page.setDownloadBehavior', {behavior:'allow',downloadPath:dir});
    await phone.run('location.hash="/records-source"');
    await shows(phone,'数据管理');
    await phone.click('.records-source a[href$="/data-management"]');
    await shows(phone,'导出后端历史档案');
    await phone.click('button[aria-label="导出后端历史档案"]');
    await press('同步并核对');
    await until(phone,'/已核对|不一致|未能获取完整档案/.test(document.body.innerText)','export ready',90_000);
    await capture(phone,'archive-seven-'+label);
    await press('保存档案');
    let file;
    for (let i=0; i<200 && !file; i++) {
      file = (await readdir(dir)).find(name => /^leapmore-archive-\d{8}-\d{6}\.txt$/.test(name));
      if (!file) await wait(80);
    }
    assert.ok(file,'archive file saved');
    const path = join(dir,file);
    const counts = JSON.parse(execFileSync(python,['-I','-B',join(repository,'tools','check_history_export.py'),path],{encoding:'utf8'}));
    assert.ok(counts.samples>=result.observations);
    assert.equal(counts.links,result.report.links);
    assert.equal(counts.trips,known.trips);
    assert.equal(counts.charges,known.charges);
    await phone.send('Page.setDownloadBehavior',{behavior:'default'});
    console.log('PASS offline archive verification',label,JSON.stringify({samples:counts.samples,links:counts.links,
      events:counts.events,trips:counts.trips,charges:counts.charges,incomplete:counts.incomplete,bytes:(await stat(path)).size}));
  }
  async function restart(phase, result) {
    await stop();
    const fresh = await start(result.observations);
    assert.ok(fresh.samples > result.observations);
    const next = phase(result.report.grants.location ? 'reload' : 'reload-no-location', !result.report.grants.location);
    await phone.reload();
    return verifyPhase(next, result);
  }
  async function pair(car, hidden) {
    const grant = ['state','mileage', ...(!hidden ? ['location'] : [])];
    const invitation = await admin('invite', {grants:{[car.vehicle_ref]: grant}});
    await press('连接个人后端');
    await press('Docker');
    await input(phone, '#backend-address', base);
    await input(phone, '#backend-code', invitation.code);
    await press('验证并查看车辆');
    await shows(phone, '确认授权范围');
    await press('确认连接');
    await until(phone, 'document.querySelectorAll(".vcard").length===1', 'only the authorized car');
    await press('进入车辆');
    await until(phone, 'document.body.innerText.includes("稍后设置") || !!document.querySelector(".hero-tire")', 'home or setup');
    if (await phone.run('document.body.innerText.includes("稍后设置")')) await press('稍后设置');
  }
  try {
    const car = await start();
    phone = await browser('about:blank', 375, 812);
    const phase = await monitor(phone, base, car.vehicle_ref);
    await phone.send('Storage.clearDataForOrigin', {origin,storageTypes:'all'});
    const full = phase('first', false);
    await phone.navigate(origin + '/#/login');
    await pair(car, false);
    const first = await verifyPhase(full);
    await verifyExport(await restart(phase, first), 'full');

    // No local data should change after cancelling any of the management actions.
    await until(phone, '!document.querySelector("dialog[open]")', 'archive saved');
    await phone.click('button[aria-label="合并本机历史"]');
    await shows(phone,'完整车架号相同的记录会自动显示');
    await press('取消');
    await until(phone, '!document.querySelector("dialog[open]") && location.hash === "#/data-management"', 'transfer cancel');
    await phone.click('button[aria-label="清除本机记录"]');
    await shows(phone,'输入「清除本机记录」');
    await input(phone,'[aria-label="输入清除本机记录"]','清除本机记录');
    await until(phone, '!!document.querySelector("dialog[open] button.danger:enabled")', 'confirmation accepted');
    await press('取消');
    await until(phone, '!document.querySelector("dialog[open]") && location.hash === "#/data-management"', 'clear cancel');
    await phone.click('[data-page-back]');
    await until(phone, 'location.hash === "#/records-source"', 'management returns to sync');
    await summary(phone, full, false, known.trips);

    // Keep the browser's IndexedDB intact. Re-pair this same phone and VIN without location.
    await phone.run('location.hash="/mine"');
    await shows(phone,'账号与连接');
    await phone.click('.mine-page a[href$="/backend"]');
    await shows(phone,'后端接收');
    assert.equal(await phone.run('document.querySelectorAll(".connection-times dd").length'), 2);
    assert.equal(await phone.run('document.body.innerText.includes("最近有效采样")'),false);
    await phone.click('[data-page-back]');
    await until(phone,'location.hash === "#/mine" && !!document.querySelector(".mine-page")','connection returns to mine');
    await phone.click('.mine-page a[href$="/backend"]');
    await press('断开这部手机');
    await press('前往合并本机历史');
    await until(phone, 'location.hash === "#/data-management?open=transfer" && document.querySelector("dialog[open]")?.innerText.includes("合并本机历史")', 'transfer opens directly');
    await press('取消');
    await until(phone, 'location.hash === "#/backend" && !document.querySelector("dialog[open]")', 'deep link returns to connection');
    await press('断开这部手机');
    await press('断开连接');
    await until(phone, '!!document.querySelector("#login-phone")', 'disconnected');
    const restricted = phase('no-location', true);
    await pair(car, true);
    const hidden = await verifyPhase(restricted);
    await verifyExport(await restart(phase, hidden), 'restricted');
    console.log('PASS 7-day archive bootstrap, UI totals, incremental restart, same-VIN device reauthorization and location isolation');
  } finally {
    if (phone) {
      await phone.navigate('about:blank').catch(() => {});
      await phone.send('Storage.clearDataForOrigin', {origin,storageTypes:'all'}).catch(() => {});
      await phone.close().catch(() => {});
    }
    await stop();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = await mkdtemp(join(tmpdir(), 'leapmore-archive-'));
  const env = {
    PATH:process.env.PATH, HOME:dir, LEAPMORE_DATA_DIR:dir, LEAPMORE_SIMULATE:'1', LEAPMORE_SCENARIO:'commute',
    LEAPMORE_BIND:'127.0.0.1', LEAPMORE_TEST_ORIGIN:origin,
    LEAPMORE_ADMIN_TOKEN:randomBytes(32).toString('base64url'), LEAPMORE_DATA_KEY:randomBytes(32).toString('base64url'),
  };
  try {
    await verifyArchive(env, await seed(env));
  } finally {
    await rm(dir, {recursive:true, force:true});
  }
}
