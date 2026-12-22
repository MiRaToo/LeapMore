import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isPressureReading, tireSummary } from '../src/data/tirePressure.ts';
import { tireProjection } from '../src/features/appearance/tireView.ts';

test('home shows the lowest available tire pressure and flags any wheel outside the saved inclusive range', () => {
  const range = { min: 210, max: 250 };
  assert.deepEqual(tireSummary([null, 250, 210, 231], range), { lowest: 210, alert: false });
  assert.deepEqual(tireSummary([null, null, null, null], range), { lowest: null, alert: false });
  assert.deepEqual(tireSummary([NaN, -1, Infinity], range), { lowest: null, alert: false });
  assert.deepEqual(tireSummary([209, 250, 225, 222], range), { lowest: 209, alert: true });
  assert.deepEqual(tireSummary([230, 251, 225, 222], range), { lowest: 222, alert: true });
  assert.deepEqual(tireSummary([0, 220, 215, null], range), { lowest: 0, alert: true });
});

test('missing and invalid readings keep their original wheel positions, including a real zero', () => {
  assert.deepEqual([undefined, null, -1, NaN, Infinity, 0, 242].map(isPressureReading),
    [false, false, false, false, false, true, true]);
});

test('accept only four finite axle coordinates in the correct quadrants', () => {
  const valid = { left: .41, right: .59, front: .23, rear: .77 };
  assert.deepEqual(tireProjection({ ...valid, extra: 'not a coordinate' }), valid);
  for (const invalid of [undefined, null, [], {}, { ...valid, front: 2 }, { ...valid, rear: .2 },
    { ...valid, left: -.1 }, { ...valid, right: 1 }, { ...valid, front: NaN },
    { ...valid, left: .7, right: .3 }, { ...valid, rear: '0.77' }]) {
    assert.equal(tireProjection(invalid), null);
  }
});
