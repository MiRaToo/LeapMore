import assert from 'node:assert/strict';
import test from 'node:test';
import { isToday, pressureBar } from '../src/features/vehicle/homeSummary.ts';
import { tireSummary } from '../src/data/tirePressure.ts';

test('header shows the lowest real pressure in bar and still warns for any wheel in kPa', () => {
  const range = { min: 210, max: 270 };
  const mixed = tireSummary([242, null, 251, 289], range);
  assert.equal(pressureBar(mixed.lowest), '2.42');
  assert.equal(mixed.alert, true);
  assert.equal(pressureBar(tireSummary([null, 0, 242, 248], range).lowest), '0.00');
  assert.equal(pressureBar(tireSummary([NaN, -1, null, Infinity], range).lowest), '—');
  assert.equal(pressureBar(230), '2.30');
});

test('the home update time may omit the date only for the same local day', () => {
  const midnight = new Date(2026, 0, 1).getTime();
  assert.equal(isToday(midnight - 1, midnight), false);
  assert.equal(isToday(midnight, midnight + 120_000), true);
  assert.equal(isToday(undefined, midnight), false);
});
