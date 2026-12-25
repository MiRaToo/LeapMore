import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { afterEach, test } from 'node:test';
import { ArchiveError, syncArchive, type Archive } from '../src/data/ha/archive.ts';
import { archiveHead, archiveReader, readChargePositions, clearArchive, restoreLegacyArchive, type ArchiveSnapshot } from '../src/data/ha/archiveStore.ts';
import { archiveKey, archivePointer } from '../src/data/ha/cacheKeys.ts';
import { clearBackend, saveBackend } from '../src/data/ha/backend.ts';
import { exportArchive } from '../src/data/ha/exportArchive.ts';
import type { HAConfig } from '../src/data/ha/schema.ts';
import { datasetTransaction, readDataset, saveDatasets } from '../src/data/localDatabase.ts';

const scope = { source_id: 'archive', dataset_id: 'one', vehicle_id: 'fixture/vehicle' };
const vehicle = scope.vehicle_id;
const url = 'https://archive.invalid';
const start = 1_800_000_000_000;
const realFetch = globalThis.fetch;
const sample = (i: number, value = i) => ({
  observation_id: 'observation:' + i, vehicle_id: vehicle, received_at_ms: start + i,
  origin: 'leapmotor_cloud', fidelity: 'native_raw', layout: 'signal_map', coordinate_system: 'wgs84', field_schema: 'fixture-v1',
  signals_raw: { speed: value, longitude: 120 }, source_timestamps: { collectTimeMs: start + i },
} as const);
const event = (i: number) => ({
  event_id: 'event:' + i, vehicle_id: vehicle, event: 'poll_success', occurred_at_ms: start + i,
});
const record = (n = 1, count = 1) => ({
  record_id: 'trip1', kind: 'trip', vehicle_id: vehicle, phase: 'completed', revision: n,
  membership_revision: n, membership_coverage: 'complete', observation_count: count,
} as const);
const links = (n = 1, ...ids: number[]) => ({
  membership_revision: n, observation_ids: ids.map(i => sample(i).observation_id), coverage: 'complete' as const,
});
const batch = (first: number, count: number) => Array.from({ length: count }, (_, k) => k + first).flatMap(i => [
  { entity_type: 'observation', data: sample(i) }, { entity_type: 'capture_event', data: event(i) }]);
const upsert = (i: number, value = i) => ({ op: 'observation.upsert', entity_id: sample(i).observation_id, data: sample(i, value) });
const changes = (first: number, count: number) => Array.from({ length: count }, (_, k) => k + first).flatMap(i => [
  upsert(i), { op: 'capture_event.append', entity_id: event(i).event_id, data: event(i) }]);
const pull = (next_cursor: string, changes: unknown[] = [], has_more = false) => ({ next_cursor, changes, has_more });
const boot = (cursor: string, items: unknown[] = []) => ({ cursor, items, has_more: false });
type Reply = (operation: string, request: Record<string, unknown>) => object | Promise<object>;
let authorization: HAConfig;
let answer: Reply;
let activeScope = scope;
let supported = true;

async function fixture(name: string) {
  const accountScope = 'backend:fixture:' + name;
  authorization = { url, localScope: accountScope, backendScope: accountScope, backendVehicle: 'car',
    auto: true, days: 30, auth: 'manual', mappings: {} };
  await saveBackend({ url, token: 'test-private-'.repeat(3), kind: 'server', accountScope,
    instanceId: 'fixture', deviceId: name, vehicles: [{ id: 'car', vin: 'TEST0000000000001', nickname: '合成车辆',
      model: 'C10', source: 'live', year: 2026, grants: { mileage: true, location: true, control: false } }] });
  activeScope = scope;
  supported = true;
  globalThis.fetch = async (path, init) => {
    assert.ok(String(path).startsWith(url + '/api/v1/history/'));
    const op = String(path).replace(url + '/api/v1/history/', '');
    const input = JSON.parse(String(init!.body));
    const result = op === 'v1/info' ? { ready: true, protocol_version: 1, archive_page_limit: 1000, supports_omit_location: true,
      membership_contract_version: supported ? 1 : undefined } : await answer(op, input);
    if ('fail' in result) return Response.json({ error: { code: result.fail } }, { status: 400 });
    return Response.json({ result: { ...activeScope, ...result } });
  };
  return archiveHead(authorization, vehicle);
}

function sync(handler: Reply, config = authorization, controller = new AbortController()) {
  answer = handler;
  return syncArchive(config, vehicle, controller.signal);
}

async function read(snapshot: ArchiveSnapshot) {
  const reader = archiveReader(snapshot);
  const result: Archive = { cursor: reader.cursor, observations: {}, events: {}, records: {}, membership: {} };
  for await (const group of reader.observations()) Object.assign(result.observations, group);
  for await (const group of reader.events()) Object.assign(result.events, group);
  for await (const group of reader.records()) for (const row of group) {
    result.records[row.key] = row.record;
    if (row.membership) result.membership[row.key] = row.membership;
  }
  await reader.verify();
  return result;
}

afterEach(async () => {
  globalThis.fetch = realFetch;
  await clearBackend();
  await datasetTransaction<void>('readwrite', store => store.clear());
});

test('a v2 archive survives interrupted migration and resumes from its cursor without a new bootstrap', async t => {
  const head = await fixture('migration');
  const key = archiveKey(authorization, scope.source_id, scope.dataset_id, vehicle);
  const pointer = archivePointer(authorization, vehicle);
  const prior: Archive = {
    cursor: 'old', observations: { 'observation:1': sample(1) }, events: { 'event:1': event(1) },
    records: { 'trip:trip1': record() }, membership: { 'trip:trip1': links(1, 1) },
  };
  await saveDatasets([[pointer, key], [key, prior]]);
  const success: Reply = (operation, request) => {
    assert.equal(operation, 'v1/pull');
    assert.equal(request.cursor, 'old');
    return pull('advanced', changes(2, 1));
  };
  const put = IDBObjectStore.prototype.put;
  const fail = t.mock.method(IDBObjectStore.prototype, 'put', function(this: IDBObjectStore, value: unknown, k: IDBValidKey) {
    if (k === head) throw new DOMException('simulated quota', 'QuotaExceededError');
    return put.call(this, value, k);
  });
  await assert.rejects(sync(success), { name: 'QuotaExceededError' });
  assert.equal(await readDataset(head), undefined);
  assert.deepEqual(await readDataset(key), prior);
  fail.mock.restore();
  const migrated = await sync(success);
  const expected = { ...prior, cursor: 'advanced', observations: { ...prior.observations, 'observation:2': sample(2) },
    events: { ...prior.events, 'event:2': event(2) } };
  assert.deepEqual(await read(migrated), expected);
  assert.deepEqual(await readDataset(key), prior);
  assert.equal(await readDataset(pointer), key);
  t.mock.method(Date, 'now', () => start);
  const file = await exportArchive(archiveReader(migrated), vehicle, 'complete');
  assert.equal(await file.file.text(), await (await exportArchive(expected, vehicle, 'complete')).file.text());
  await clearArchive(authorization, vehicle);
  assert.equal(await readDataset(head), undefined);
  assert.equal(await readDataset(key), undefined);
  assert.equal(await readDataset(pointer), undefined);
  await assert.rejects(read(migrated), { code: 'archive_unavailable' });
});

test('explicit v2 rollback carries every increment and is atomic on cancellation or a full disk', async t => {
  const head = await fixture('rollback');
  const key = archiveKey(authorization, scope.source_id, scope.dataset_id, vehicle);
  const pointer = archivePointer(authorization, vehicle);
  const prior: Archive = {
    cursor: 'old', observations: { 'observation:1': sample(1) }, events: { 'event:1': event(1) },
    records: { 'trip:trip1': record() }, membership: { 'trip:trip1': links(1, 1) },
  };
  await saveDatasets([[pointer, key], [key, prior]]);
  const current = await sync((op, body) => {
    if (op === 'v2/membership') return { ...record(2, 2), ...links(2, 1, 130), has_more: false };
    assert.equal(op, 'v1/pull');
    if (body.cursor === 'old') return pull('advanced', changes(2, 128), true);
    assert.equal(body.cursor, 'advanced');
    return pull('latest', [...changes(130, 130), { op: 'record.upsert', entity_id: 'trip1', data: record(2, 2) }]);
  });
  const expected = await read(current);
  assert.equal(expected.cursor, 'latest');
  assert.deepEqual(expected.membership['trip:trip1'], links(2, 1, 130));
  assert.equal(Object.keys(expected.observations).length, 259);
  const restore = (signal = new AbortController().signal) => restoreLegacyArchive(authorization, vehicle, signal);
  await assert.rejects(restore(AbortSignal.abort()), { name: 'AbortError' });
  const put = IDBObjectStore.prototype.put;
  const fail = t.mock.method(IDBObjectStore.prototype, 'put', function(this: IDBObjectStore, data: unknown, k: IDBValidKey) {
    if (k === pointer) throw new DOMException('simulated quota', 'QuotaExceededError');
    return put.call(this, data, k);
  });
  await assert.rejects(restore(), { name: 'QuotaExceededError' });
  fail.mock.restore();
  assert.deepEqual(await readDataset(key), prior);
  assert.equal(await readDataset(pointer), key);
  assert.deepEqual(await read(current), expected);
  await datasetTransaction<void>('readwrite', store => {
    store.put('crashed-stage', head + ':staging');
    store.put({ partial: true }, ['crashed-stage', 'events', 0]);
  });
  await restore();
  assert.equal(await datasetTransaction<number>('readonly', (store, finish) => {
    const rows = store.count();
    rows.onsuccess = () => finish(rows.result);
  }), 2, 'only the v2 pointer and data remain');
  assert.equal(await readDataset(head), undefined);
  await assert.rejects(read(current), { code: 'archive_unavailable' });
  assert.deepEqual(await readDataset(key), expected);
  assert.equal(await readDataset(pointer), key);
  // Emulate the v2 client advancing before reinstalling the v3 app.
  const downgraded = { ...expected, cursor: 'v2', observations: { ...expected.observations, 'observation:3': sample(3, 99) } };
  await saveDatasets([[pointer, key], [key, downgraded]]);
  const upgraded = await sync((op, request) => {
    assert.equal(op, 'v1/pull');
    assert.equal(request.cursor, 'v2');
    return pull('v2');
  });
  assert.deepEqual(await read(upgraded), downgraded);
  assert.notEqual(upgraded.generation, current.generation);
});

test('a pull only loads and rewrites the affected blocks, and unchanged reports perform no writes', async t => {
  const head = await fixture('small-delta');
  const initial = await sync((op, body) => {
    assert.equal(op, 'v1/bootstrap');
    const i = Number(body.page_token ?? 0), items = batch(i, 500);
    return i < 9500 ? { has_more: true, next_page_token: String(i + 500), items } : boot('start', items);
  });
  assert.equal(initial.observations.count, 10000);
  assert.ok(JSON.stringify(initial).length < 1024);
  const writes: IDBValidKey[] = [], reads: IDBValidKey[] = [];
  const put = IDBObjectStore.prototype.put, get = IDBObjectStore.prototype.get;
  t.mock.method(IDBObjectStore.prototype, 'put', function(this: IDBObjectStore, data: unknown, key: IDBValidKey) {
    writes.push(key);
    return put.call(this, data, key);
  });
  t.mock.method(IDBObjectStore.prototype, 'get', function(this: IDBObjectStore, key: IDBValidKey) {
    reads.push(key);
    return get.call(this, key);
  });
  assert.deepEqual(await sync(() => pull('start')), initial);
  assert.deepEqual(writes, []);
  assert.ok(reads.every(key => key === head));
  reads.length = 0;
  const current = await sync(() => pull('next', changes(10000, 1)));
  assert.ok(writes.length <= 7 && writes.at(-1) === head);
  assert.ok(reads.length <= 10);
  assert.ok(!reads.some(k => typeof k === 'string' && k.startsWith('archive-v2:')));
  assert.equal(current.generation, initial.generation);
  assert.notEqual(current.revision, initial.revision);
  assert.equal(current.events.count, 10001);
  assert.deepEqual((await read(current)).observations['observation:10000'], sample(10000));
  await assert.rejects(read(initial), { code: 'archive_unavailable' });
});

test('multi-page backfill revisits a staged block, handles tombstones, and never publishes partial data', async () => {
  const head = await fixture('interrupted');
  const initial = await sync(() => boot('base', batch(0, 21)));
  const initialCopy = await read(initial);
  const pages = (last: Reply): Reply => async (op, body) => {
    assert.equal(op, 'v1/pull');
    if (body.cursor === 'base') return pull('1', changes(21, 500), true);
    if (Number(body.cursor) < 5) return pull(String(Number(body.cursor) + 1), changes(21 + Number(body.cursor) * 500, 500), true);
    assert.equal(body.cursor, '5');
    assert.deepEqual(await readDataset(head), initial);
    assert.deepEqual(await read(initial), initialCopy);
    return last(op, body);
  };
  await assert.rejects(sync(pages(() => ({ ...pull('6'), dataset_id: 'other' }))), { code: 'scope' });
  assert.deepEqual(await read(initial), initialCopy);
  const interrupted = new AbortController();
  await assert.rejects(sync(pages(() => { interrupted.abort(); return pull('6'); }), authorization, interrupted),
    { name: 'AbortError' });
  assert.deepEqual(await read(initial), initialCopy);
  let denied = false;
  const guarded = { ...authorization, checkHistoryAccess() { if (denied) throw new ArchiveError('forbidden'); } };
  await assert.rejects(sync(pages(() => { denied = true; return pull('6'); }), guarded), { code: 'forbidden' });
  assert.deepEqual(await read(initial), initialCopy);
  const next = await sync(pages(() => pull('6', [
    upsert(2, 90), upsert(21, 91), upsert(2510, 92),
    { op: 'observation.delete', entity_id: sample(1000).observation_id, data: { vehicle_id: vehicle } },
  ])));
  const archive = await read(next);
  assert.equal(Object.keys(archive.observations).length, 2520);
  assert.equal(Object.keys(archive.events).length, 2521);
  assert.deepEqual(archive.observations['observation:2'], sample(2, 90));
  assert.deepEqual(archive.observations['observation:21'], sample(21, 91));
  assert.deepEqual(archive.observations['observation:2510'], sample(2510, 92));
  assert.equal(archive.observations['observation:1000'], undefined);
  assert.equal(next.cursor, '6');
  await clearArchive(authorization, vehicle);
  assert.equal(await datasetTransaction<number>('readonly', (store, finish) => {
    const count = store.count();
    count.onsuccess = () => finish(count.result);
  }), 0, 'no orphan blocks or staging records');
});

test('membership revisions, upgrades and deletions stay aligned with the committed observations', async () => {
  await fixture('membership');
  supported = false;
  const initial = await sync(() => boot('a', [...batch(0, 400), { entity_type: 'record', data: record(1, 2) }]));
  assert.deepEqual((await read(initial)).membership, {});
  supported = true;
  const upgraded = await sync((op, body) => {
    if (op === 'v1/pull') return pull('a');
    assert.equal(op, 'v2/membership');
    return body.page_token ? { ...record(1, 2), ...links(1, 200), has_more: false } :
      { ...record(1, 2), ...links(1, 1), has_more: true, next_page_token: 'more' };
  });
  assert.deepEqual((await read(upgraded)).membership['trip:trip1'], links(1, 1, 200));
  const change = { op: 'record.upsert', entity_id: 'trip1', data: record(2) };
  const deletion = { op: 'observation.delete', entity_id: sample(200).observation_id, data: { vehicle_id: vehicle } };
  await assert.rejects(sync(() => pull('b', [deletion])), { code: 'scope' });
  await assert.rejects(sync(op => op === 'v1/pull' ? pull('b', [change, deletion]) :
    { ...record(2), ...links(2, 200), has_more: false }), { code: 'scope' });
  assert.equal((await read(upgraded)).observations['observation:200'].received_at_ms, start + 200);
  const removed = await sync(op => op === 'v1/pull' ? pull('b', [change, deletion]) :
    { ...record(2), ...links(2, 1), has_more: false });
  assert.deepEqual((await read(removed)).membership['trip:trip1'], links(2, 1));
  const end = await sync(() => pull('c', [{ op: 'record.delete', entity_id: 'trip1', data: { kind: 'trip' } }]));
  assert.deepEqual((await read(end)).records, {});
  assert.deepEqual((await read(end)).membership, {});
  assert.equal(end.observations.count, 399);
});

test('duplicate IDs, looping pages, cursor reset and dataset replacement protect the last complete generation', async () => {
  const head = await fixture('reset');
  const first = await sync(() => boot('a', batch(0, 3)));
  await assert.rejects(sync((op, body) => op === 'v1/pull' ? { fail: 'invalid_cursor' } : body.page_token ?
    boot('duplicate', batch(10, 3)) : { items: batch(10, 3), next_page_token: 'page-2', has_more: true }), { code: 'scope' });
  await assert.rejects(sync(() => pull('a', [], true)), { code: 'pagination' });
  assert.deepEqual(await readDataset(head), first);
  const fresh = await sync(op => op === 'v1/pull' ? { fail: 'reset_required' } : boot('b', batch(9, 4)));
  assert.notEqual(fresh.generation, first.generation);
  assert.equal((await read(fresh)).observations['observation:0'], undefined);
  await assert.rejects(read(first), { code: 'archive_unavailable' });
  activeScope = { ...scope, dataset_id: 'two' };
  const replaced = await sync(op => {
    assert.equal(op, 'v1/bootstrap');
    return boot('c', batch(30, 2));
  });
  assert.notEqual(replaced.scope, fresh.scope);
  assert.equal((await read(replaced)).observations['observation:9'], undefined);
});

test('index splits preserve all rows across overwrites, deletions, reinsertion and sparse IDs', async () => {
  await fixture('split-index');
  const expected: Archive = { cursor: '0', events: {}, observations: {}, records: {}, membership: {} };
  await sync(() => boot('0'));
  let serial = 0, seed = 3291;
  const random = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % n;
  };
  for (const count of [1, 126, 1, 1, 129, 64, 190, 255, 1, 1, 256, 200, 127, 409, 500, 200]) {
    const cursor = String(serial + count);
    const delta: unknown[] = changes(serial, count);
    for (let i = 0; i < count; i++, serial++) {
      expected.observations[sample(serial).observation_id] = sample(serial);
      expected.events[event(serial).event_id] = event(serial);
    }
    for (let i = 0; i < 50; i++) {
      const index = random(serial), id = sample(index).observation_id;
      if (random(5) === 0) {
        delta.push({ op: 'observation.delete', entity_id: id, data: { vehicle_id: vehicle } });
        delete expected.observations[id];
      } else {
        delta.push(upsert(index, serial + i));
        expected.observations[id] = sample(index, serial + i);
      }
    }
    const current = await sync(() => pull(cursor, delta));
    expected.cursor = cursor;
    assert.equal(current.observations.count, Object.keys(expected.observations).length);
    assert.deepEqual(await read(current), expected);
  }
});

test('a denial while IDB persists the final batch rolls back both blocks and the cursor', async t => {
  const head = await fixture('last-check');
  const original = await sync(() => boot('old', batch(0, 3)));
  const expected = await read(original);
  const put = IDBObjectStore.prototype.put;
  let denied = false;
  t.mock.method(IDBObjectStore.prototype, 'put', function(this: IDBObjectStore, data: unknown, k: IDBValidKey) {
    const result = put.call(this, data, k);
    if (k === head) denied = true;
    return result;
  });
  const guarded = { ...authorization, checkHistoryAccess() { if (denied) throw new ArchiveError('forbidden'); } };
  await assert.rejects(sync(() => pull('new', changes(3, 1)), guarded), { code: 'forbidden' });
  assert.equal(denied, true);
  assert.deepEqual(await read(original), expected);
});

test('two writers cannot regress the cursor or bring back a locally cleared archive', async () => {
  const head = await fixture('race');
  await assert.rejects(sync(async op => {
    assert.equal(op, 'v1/bootstrap');
    await clearArchive(authorization, vehicle);
    return boot('cleared', batch(0, 1));
  }), { code: 'conflict' });
  assert.equal(await readDataset(head), undefined);
  await sync(() => boot('initial', batch(0, 2)));
  const blocked = async (action: () => Promise<unknown>) => {
    const wait = Promise.withResolvers<void>(), reached = Promise.withResolvers<void>();
    const late = sync(async () => { reached.resolve(); await wait.promise; return pull('late', changes(4,1)); });
    await reached.promise;
    await action();
    wait.resolve();
    await assert.rejects(late, { code: 'conflict' });
  };
  await blocked(() => sync(() => pull('new', changes(2, 1))));
  assert.equal((await readDataset<ArchiveSnapshot>(head))?.cursor, 'new');
  await blocked(() => clearArchive(authorization, vehicle));
  assert.equal(await readDataset(head), undefined);
});

test('account, vehicle, backend and location scopes never expose another generation or its cached positions', async () => {
  const head = await fixture('account-a');
  const full = await sync(() => boot('a', batch(0, 1)));
  const hidden = { ...authorization, hideLocation: true, localScope: authorization.localScope + ':no-position' };
  const restricted = await sync((op, body) => {
    assert.equal(op, 'v1/bootstrap');
    assert.equal(body.omit_location, true);
    return boot('hidden', [
      { entity_type: 'observation', data: { ...sample(0), legacy_record: { longitude: 122 } } },
      { entity_type: 'capture_event', data: { ...event(0), detail: { longitude: 123 } } },
      { entity_type: 'record', data: { ...record(), membership_coverage: 'unavailable', observation_count: 0,
        boundary_hint: { started_at_ms: start, longitude: 124 }, route: [{ longitude: 125 }] } },
    ]);
  }, hidden);
  const limited = await read(restricted);
  assert.doesNotMatch(JSON.stringify(limited), /longitude|legacy_record/);
  assert.deepEqual(limited.records['trip:trip1'].boundary_hint, { started_at_ms: start });
  const next = await sync(() => pull('hidden2', [
    upsert(1), { op: 'capture_event.append', entity_id: 'event:1', data: { ...event(1), detail: { longitude: 122 } } },
  ]), hidden);
  assert.doesNotMatch(JSON.stringify(await read(next)), /longitude|legacy_record/);
  assert.notEqual(archiveHead(authorization, vehicle + ':other'), head);
  assert.notEqual(archiveHead({ ...authorization, backendVehicle: 'different' }, vehicle), head);
  assert.notEqual(archiveHead({ ...authorization, url: url + '/other' }, vehicle), head);
  const other = await fixture('account-b');
  assert.notEqual(other, head);
  const second = await sync(op => { assert.equal(op, 'v1/bootstrap'); return boot('b', batch(1, 1)); });
  await clearArchive(authorization, vehicle);
  assert.deepEqual(await readDataset(head), full);
  assert.equal((await read(full)).observations['observation:0'].signals_raw.longitude, 120);
  assert.equal(await readDataset(other), undefined);
  await assert.rejects(read(second), { code:'archive_unavailable' });
  await assert.rejects(exportArchive(archiveReader(full, undefined, () => { throw new ArchiveError('forbidden'); }), vehicle), { code: 'forbidden' });
});

test('streaming export matches Node SHA-256, never reads a whole Blob and rejects a changed source', async t => {
  await fixture('export');
  const snapshot = await sync((op, body) => {
    if (op === 'v2/membership') return { ...record(1, 2), ...links(1, 10, 2999), has_more: false };
    const at = Number(body.page_token ?? 0);
    if (at < 2500) return { has_more: true, next_page_token: String(at + 500), items: batch(at, 500) };
    return boot('first', [...batch(2500, 500), { entity_type: 'record', data: record(1, 2) }]);
  });
  const mock = t.mock.method(Blob.prototype, 'arrayBuffer', () => { throw Error('whole-file copy'); });
  const exported = await exportArchive(archiveReader(snapshot), vehicle, 'complete');
  mock.mock.restore();
  const text = await exported.file.text(), end = text.lastIndexOf('{"sha256":');
  assert.equal(createHash('sha256').update(text.slice(0, end)).digest('hex'), exported.sha256);
  assert.ok(text.includes('"refs":[11,3000]'));
  assert.doesNotMatch(text, /observation:|longitude|private|vehicle_id|archive:|fixture/);
  const rows = archiveReader(snapshot).observations();
  await rows.next();
  await sync(() => pull('newer', changes(3000,1)));
  await assert.rejects(exportArchive(archiveReader(snapshot), vehicle), { code: 'archive_unavailable' });
});

test('an older paired HA can recover only fresh parked fixes linked to the exact charge and vehicle', async () => {
  await fixture('charge-fix');
  const charge = { ...record(1, 3), kind: 'charge', record_id: 'test-charge' };
  const fix = (i: number, speed = 0) => ({ entity_type: 'observation', data: {
    ...sample(i), signals_raw: { '1149': 1, '1319': speed, '2': 121.5, '3': 31 + i / 100 },
  } });
  await sync(op => op === 'v2/membership' ? { ...charge, ...links(1, 2, 3, 4), has_more: false } :
    boot('charge', [fix(1), fix(2, 10), { ...fix(3), data: { ...fix(3).data, source_timestamps: { sts: start - 1_000_000 } } },
      fix(4), { entity_type: 'record', data: charge }]));
  const load = (config: HAConfig, id = vehicle, end = start + 4) => readChargePositions(config, id,
    [['test-charge', start, end], ['not-linked', start, end]], new AbortController().signal);
  assert.deepEqual([...(await load(authorization))], [['test-charge', { lat: 31.04, lon: 121.5, at: start + 4, coordinate: 'wgs84' }]]);
  assert.equal((await load({ ...authorization, hideLocation: true })).size, 0);
  assert.equal((await load(authorization, 'other')).size, 0);
  assert.equal((await load(authorization, vehicle, start + 3)).size, 0);
  await assert.rejects(load({ ...authorization, checkHistoryAccess() { throw new ArchiveError('forbidden'); } }), { code: 'forbidden' });
});
