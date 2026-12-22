import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tireSummary } from '../src/data/tirePressure.ts';

test('home shows the lowest available tire pressure and flags any wheel outside the saved inclusive range', () => {
  const range = { min: 210, max: 250 };
  assert.deepEqual(tireSummary([null, 250, 210, 231], range), { lowest: 210, alert: false });
  assert.deepEqual(tireSummary([null, null, null, null], range), { lowest: null, alert: false });
  assert.deepEqual(tireSummary([NaN, -1, Infinity], range), { lowest: null, alert: false });
  assert.deepEqual(tireSummary([209, 250, 225, 222], range), { lowest: 209, alert: true });
  assert.deepEqual(tireSummary([230, 251, 225, 222], range), { lowest: 222, alert: true });
  assert.deepEqual(tireSummary([0, 220, 215, null], range), { lowest: 0, alert: true });
});
