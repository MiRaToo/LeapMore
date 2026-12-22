import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { datasetTransaction, readDataset, saveDataset } from '../src/data/localDatabase.ts';
import { CloudFrameStore, readCloudFrames } from '../src/data/cloud/frameStore.ts';
import { FrameQueue } from '../src/data/cloud/frameQueue.ts';
import { appendCloudFrame, mergeTripFrames } from '../src/data/cloud/records.ts';
import { deriveTrips, liveTripReplay, type Frame } from '../src/data/ha/measurements.ts';
import { sampledCharges, liveChargeReplay } from '../src/data/cloud/charges.ts';

const at = 1_800_000_000_000;
function frame(n: number): Frame {
  const driving = n % 60 < 30;
  return { at: at + 6_000 * n, changed: ['speed', 'odometer', 'soc', 'motion', 'charge', 'power'],
    data: { speed: driving ? 30 : 0, soc: 80 - (n % 60) / 100, motion: driving ? 'driving' : 'parked',
      charge: (n % 60 >= 50) ? 'charging' : 'unplugged', odometer: Math.floor(n / 60) * 3 + Math.min(30, n % 60) / 10 } };
}

test('frame migration, rollback, concurrent windows and clears never cross vehicle keys', async () => {
  const key = 'cloud-frames:scope:car';
  const original = Array.from({length: 480}, (_, i) => frame(i));
  await saveDataset(key, original);
  const first = new CloudFrameStore(key), second = new CloudFrameStore(key), sibling = new CloudFrameStore(key + ':2');
  assert.deepEqual(await first.read(), original);
  await sibling.append([frame(3)]);
  await first.append([frame(480)]);
  assert.equal(await readDataset(key), undefined);
  await second.read();
  await Promise.all([first.append([frame(481)]), second.append([frame(482)])]);
  const expected = original.concat(frame(480), frame(481), frame(482));
  assert.deepEqual(await readCloudFrames(key), expected);
  assert.deepEqual(await first.restoreLegacy(), expected);
  assert.deepEqual(await readDataset(key), expected);
  await saveDataset(key, [...expected, frame(483)]);
  assert.deepEqual(await second.append([frame(484)]), [...expected, frame(483), frame(484)]);
  await saveDataset('charges-key', [1, 2]);
  await first.clear(['charges-key']);
  assert.equal(await readDataset('charges-key'), undefined);
  assert.deepEqual(await readCloudFrames(key), []);
  assert.deepEqual(await second.append([frame(485)]), [frame(485)]);
  assert.deepEqual(await sibling.read(), [frame(3)]);
});

test('an interrupted multi-block migration retains v1 and cannot acknowledge native work', async t => {
  const key = 'cloud-frames:interrupted:car';
  const initial = Array.from({length: 360}, (_, i) => frame(i));
  await saveDataset(key, initial);
  const frames = new CloudFrameStore(key);
  let acknowledgements = 0, writes = 0;
  const native = new FrameQueue(async batch => { await frames.append(batch); }, {
    stage: async () => {},
    batch: async () => acknowledgements ? { cursor: 0, frames: [] } : { cursor: 17, frames: [frame(360)] },
    ack: async cursor => { assert.equal(cursor, 17); acknowledgements++; },
  });
  const put = IDBObjectStore.prototype.put;
  const mock = t.mock.method(IDBObjectStore.prototype, 'put', function(this: IDBObjectStore, data: unknown, id: IDBValidKey) {
    if (++writes === 2) throw new DOMException('full', 'QuotaExceededError');
    return put.call(this, data, id);
  });
  await assert.rejects(native.flush(), /full/);
  assert.equal(acknowledgements, 0);
  assert.deepEqual(await readDataset(key), initial);
  assert.deepEqual(await readCloudFrames(key), initial);
  mock.mock.restore();
  await native.flush();
  assert.equal(acknowledgements, 1);
  assert.deepEqual(await readCloudFrames(key), [...initial, frame(360)]);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(frames.append([frame(361)], controller.signal), { name: 'AbortError' });
  assert.deepEqual(await frames.read(), [...initial, frame(360)]);
});

test('compacting an empty marker never deletes the last unchanged full block', async () => {
  for (const n of [127, 128, 129, 256]) {
    const key = 'cloud-frames:full-block:' + n;
    const store = new CloudFrameStore(key);
    const expected = Array.from({ length: n }, (_, i) => frame(i));
    await saveDataset(key, expected);
    await store.append([{ at: frame(n).at, data: {}, changed: [] }]);
    assert.deepEqual(await store.append([{ ...frame(0), chargeOnly: true }]), expected);
    assert.deepEqual(await readCloudFrames(key), expected);
    assert.deepEqual(await new CloudFrameStore(key).restoreLegacy(), expected);
  }
});

test('an empty compacted window drops the partial first block even with a nonzero offset', async () => {
  const key = 'cloud-frames:empty:car';
  const store = new CloudFrameStore(key);
  const marker = { at: at + 10_000, data: {}, changed: [] };
  await store.append([frame(0)]);
  await store.append([marker]);
  await store.append([{ ...marker, at: at + 90 * 86_400_000 + 5_000 }]);
  assert.equal((await readCloudFrames(key)).length, 2);
  assert.deepEqual(await store.append([]), []);
  assert.deepEqual(await readCloudFrames(key), []);
  await store.append([frame(1)]);
  assert.deepEqual(await readCloudFrames(key), [frame(1)]);
});

test('trimming and replay preserve the chronological window across a block boundary', async () => {
  const key = 'cloud-frames:window:car';
  const store = new CloudFrameStore(key);
  let expected = Array.from({length: 40_000}, (_, i) => frame(i));
  await saveDataset(key, expected);
  const extra = Array.from({length: 129}, (_, i) => frame(40_000 + i));
  await store.append(extra);
  expected = mergeTripFrames(expected, extra);
  for (let i = 0; i < 5; i++) {
    await store.append([frame(40_129+i)]);
    expected = appendCloudFrame(expected, frame(40_129+i));
  }
  const patch = [frame(1001), { ...frame(1002), data: { soc: 12 } }];
  expected = mergeTripFrames(expected, patch);
  await store.append(patch);
  const disk = await readCloudFrames(key);
  assert.equal(disk.length, 40000);
  assert.deepEqual(disk, expected);
  const later = { ...frame(0), at: at + 100 * 86400000 };
  await store.append([later]);
  assert.deepEqual(await readCloudFrames(key), [later]);
  await datasetTransaction<void>('readwrite', db => db.delete(IDBKeyRange.bound(['cloud-frames-v2', key, 0], ['cloud-frames-v2', key, Infinity])));
  await assert.rejects(readCloudFrames(key), /采样不完整/);
});

test('closed-run replay equals full replay for late reports, charging, trims, markers and timeouts', () => {
  const trips = liveTripReplay(55), charges = liveChargeReplay(55);
  let frames = Array.from({ length: 1550 }, (_, i) => frame(i));
  let initialTrip: unknown;
  for (let i = 0; i < 36; i++) {
    const now = frames.at(-1)!.at + (i % 2 ? 3600000 : 1000);
    const cached = trips(frames, now);
    assert.deepEqual(cached, deriveTrips(frames, 'live', 55, now));
    assert.deepEqual(charges(frames, now), sampledCharges(frames, 55, now));
    if (!i) initialTrip = cached.at(-3);
    if (i === 1) assert.equal(cached.at(-3), initialTrip);
    if (i === 2) frames = mergeTripFrames(frames, [{ ...frame(60*6+20), tripBoundary: 'manual', tripStartedAt: frame(60*6).at }]);
    else if (i === 3) frames = mergeTripFrames(frames, [{ ...frame(820), data: { odometer: 2200, motion: 'driving' } }]);
    else if (i === 4) frames = mergeTripFrames(frames, [{ ...frame(999), chargeBoundary: true, chargeOnly: true }]);
    else if (i === 5) frames = mergeTripFrames(frames, [{ ...frame(240), tripBoundary: 'interrupted' }]);
    else if (i === 6) frames = mergeTripFrames(frames, [{ ...frame(116), data: { charge: 'charging', chargeType: 'dc' } }]);
    else frames = appendCloudFrame(frames.slice(i > 6 ? 11 : 0), frame(1550+i));
  }
});

test('a compacted idle tail is replaced in its old slot and survives restart', async () => {
  const key = 'cloud-frames:idle:car';
  const store = new CloudFrameStore(key);
  for (const i of [30, 31, 32]) await store.append([frame(i)]);
  assert.deepEqual(await readCloudFrames(key), [frame(30), frame(32)]);
});
