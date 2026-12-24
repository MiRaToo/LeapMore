import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cloudFrame } from '../src/data/cloud/records.ts';
import { combineTrips } from '../src/data/combinedRecords.ts';
import { haTripRange, type Trip } from '../src/data/ha/measurements.ts';
import { copyHistory } from '../src/data/historyCopy.ts';
import { displayedRange, isC10, powertrainRanges, preferenceKey, resolvePowertrain } from '../src/data/powertrain.ts';
import { displayTripRange } from '../src/data/tripRange.ts';
import { tripSampleMetrics, weeklyRangeAchievement } from '../src/data/tripSampleMetrics.ts';
import type { CarState } from '../src/data/types.ts';

const at = Date.UTC(2026, 11, 24);
const old = { start_range_km: 1726, end_range_km: 1717, start_range_basis: 'WLTC:total', end_range_basis: 'WLTC:total' };
const alt = { start_bev_km: 316, end_bev_km: 307, start_bev_basis: 'live', end_bev_basis: 'live',
  start_reev_km: 1726, end_reev_km: 1717, start_reev_basis: 'WLTC:total', end_reev_basis: 'WLTC:total' };
const trip = (fields = {}): Trip => ({
  id: 'history', startedAt: at, endedAt: at + 600000, distanceKm: 7, source: 'ha', complete: true, gap: false,
  energyKwh: 2, durationMin: 10, efficiency: null, avgSpeedKmh: null, pointCount: null, route: [], speeds: [],
  ...haTripRange({ ...old, ...fields }, true),
});

test('manual vehicle choice follows the VIN and overrides remembered REEV or model hints', () => {
  const vin = 'LFZ00000000000001';
  assert.equal(preferenceKey('a', vin), preferenceKey('b', ' ' + vin.toLowerCase() + ' '));
  assert.notEqual(preferenceKey('a', vin), preferenceKey('a', 'LFZ00000000000002'));
  assert.notEqual(preferenceKey('a', 'masked'), preferenceKey('b', 'masked'));
  assert.equal(resolvePowertrain('bev', 'reev', 'fuel-range', true).type, 'bev');
  assert.equal(resolvePowertrain('reev', 'bev', null, false).type, 'reev');
  assert.ok(isC10({ model: '零跑C10 纯电' }));
  assert.ok(!isC10({ model: 'C100' }));
});

test('home and phone sampling agree for C10 without applying the electric filter to other models', () => {
  const rangeReadings = powertrainRanges({ 2188: 1717, 3260: 307, 3261: 1717, 3259: 1410 });
  assert.equal(displayedRange('bev', rangeReadings, true).km, 307);
  assert.equal(displayedRange('bev', rangeReadings, false).km, 1717);
  assert.equal(displayedRange('reev', rangeReadings, true).km, 1717);
  const state = { rangeReadings, reportedAt: at, rangeKm: 1717 } as CarState;
  const sample = cloudFrame(state, false, at, undefined, 'bev', true)!.data;
  assert.equal(sample.range, 307);
  assert.equal(sample.rangeBasis, 'WLTC:ev');
  assert.equal(sample.rangeOptions?.reev?.km, 1717);
  assert.equal(cloudFrame(state, false, at, undefined, 'reev', true)!.data.range, 1717);
  assert.equal(displayedRange('bev', powertrainRanges({ 2188: 0, 3261: 1717 }), true).km, 0);
});

test('changing display reselects actual endpoints without replacing the saved history', () => {
  const row = Object.freeze(trip(alt));
  const view = displayTripRange(row, 'bev', true);
  const metrics = tripSampleMetrics(view, []);
  assert.deepEqual([metrics.rangeStart, metrics.rangeEnd], [316, 307]);
  assert.equal(weeklyRangeAchievement([view], '2026-12-24', 'UTC').count, 1);
  assert.equal(row.rangeEndKm, 1717);
  assert.equal(displayTripRange(view, 'reev', true).rangeEndKm, 1717);
  const mixed = displayTripRange(trip({ ...alt, end_bev_basis: 'CLTC:ev' }), 'bev', true);
  assert.equal(weeklyRangeAchievement([mixed], '2026-12-24', 'UTC').count, 0);
  assert.equal(haTripRange(alt, false).rangeEndOptions, undefined);
});

test('old summaries remain intact and only unsupported C10 electric outliers are unavailable', () => {
  const row = trip();
  const view = displayTripRange(row, 'bev', true);
  assert.deepEqual([view.rangeStartKm, view.rangeEndKm], [null, null]);
  assert.equal(weeklyRangeAchievement([view], '2026-12-24', 'UTC').count, 0);
  assert.equal(displayTripRange(row, 'reev', true), row);
  assert.equal(displayTripRange(row, 'bev', false), row);
  assert.equal(displayTripRange(trip({ end_range_km: 307 }), 'bev', true).rangeEndKm, 307);
  assert.equal(row.rangeStartKm, 1726);
});

test('VIN history copies keep only whitelisted readings and require exact timestamps for repair', () => {
  const row = trip(alt);
  Object.assign(row.rangeStartOptions!.bev!, { private: 'never export' });
  const phone = copyHistory({ trips: [row], charges: [] }, false).trips[0];
  assert.deepEqual(phone.rangeStartOptions?.bev, { km: 316, basis: 'live' });
  const merged = combineTrips([phone], [trip()]).trips[0];
  assert.equal(displayTripRange(merged, 'bev', true).rangeStartKm, 316);
  const shifted = combineTrips([{ ...phone, startedAt: at + 1000 }], [trip()]).trips[0];
  assert.equal(displayTripRange(shifted, 'bev', true).rangeStartKm, null);
});
