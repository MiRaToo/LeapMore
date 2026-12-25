import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chargePosition } from '../src/data/ha/chargePosition.ts';

test('HA charge location accepts valid endpoints only, without guessing coordinates or converting them twice', () => {
  const start = 1800000000000, end = start + 5000;
  const fix = { at_ms: end, coordinate_system: 'gcj02', lat: 31.21, lon: 121.54 };
  assert.deepEqual(chargePosition(fix, start, end), { at: end, coordinate: 'gcj02', lat: fix.lat, lon: fix.lon });
  assert.equal(chargePosition({ ...fix, coordinate_system: 'wgs84' }, end, end)?.coordinate, 'wgs84');
  for (const change of [{ at_ms: start - 1 }, { at_ms: end + 1 }, { lat: 91 }, { lon: -181 }, { lat: '31.2' },
    { coordinate_system: 'unknown' }, { lat: 0, lon: 0 }, { lat: NaN }])
    assert.equal(chargePosition({ ...fix, ...change }, start, end), undefined);
  assert.equal(chargePosition(undefined, start, end), undefined);
});
