import assert from 'node:assert/strict';
import { test } from 'node:test';
import { c10Pose, isReviewC10 } from '../src/features/appearance/c10Review.ts';

const origin = 'http://127.0.0.1:17860';
const backend = { kind: 'server', url: origin };
const access = { media: true, bluetoothStatus: false, historyOnly: false };
const car = { vin: 'TEST0000000000001', carType: 'C10', backendAccess: access };

test('offline C10 assets only match the two fake C10s on the opted-in loopback server', () => {
  assert.ok(isReviewC10(origin, backend, car));
  assert.ok(isReviewC10(origin, backend, { ...car, vin: 'TEST0000000000002' }));
  assert.equal(isReviewC10('', backend, car), false);
  assert.equal(isReviewC10(origin, null, car), false);
  assert.equal(isReviewC10(origin, backend, undefined), false);
  assert.equal(isReviewC10(origin, { ...backend, kind: 'ha' }, car), false);
  assert.equal(isReviewC10(origin, { ...backend, url: origin + '0' }, car), false);
  for (const url of ['https://example.test', 'http://127.0.0.1:17860.evil', origin + '/redirect', 'http://192.168.1.2:17860'])
    assert.equal(isReviewC10(url, { ...backend, url }, car), false);
  for (const change of [{ carType: 'B10' }, { vin: 'TEST0000000000003' }, { vin: 'OTHER000000000001' },
    { backendAccess: undefined }, { backendAccess: { ...access, historyOnly: true } }, { backendAccess: { ...access, media: false } }])
    assert.equal(isReviewC10(origin, backend, { ...car, ...change }), false);
});

test('C10 projects reported percentages in LF, RF, LR, RR order and does not invent missing positions', () => {
  assert.deepEqual(c10Pose(true, [20, 50, 0, 100], 42, true),
    { t: 'vehicle', trunk: 1, lf: .2, rf: .5, lr: 0, rr: 1, speed: 42 });
  assert.deepEqual(c10Pose(null, [null, -1, 101, NaN], null, false),
    { t: 'vehicle', trunk: undefined, lf: undefined, rf: undefined, lr: undefined, rr: undefined, speed: 0 });
  assert.equal(c10Pose(false, [], 90, false).trunk, 0);
  assert.equal(c10Pose(false, [], 90, false).speed, 0);
  for (const speed of [null, NaN, -10, Infinity]) assert.equal(c10Pose(true, [], speed, true).speed, 0);
  assert.equal(c10Pose(true, [], 310, true).speed, 200);
});
