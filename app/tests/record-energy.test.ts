import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyRecordEnergy, backendEnergyBasis, chargeEnergy, chargeEnergyFacts, dailyReading } from '../src/data/recordEnergy.ts';
import { combineCharges, combineTrips } from '../src/data/combinedRecords.ts';
import type { Charge, Trip } from '../src/data/ha/measurements.ts';
import { copyHistory } from '../src/data/historyCopy.ts';
import { chargeCostTotals, displayedChargeFee } from '../src/data/tariff.ts';
import type { Tariff } from '../src/data/types.ts';

const settings = { capacityKwh: 28.4, acEfficiency: 80, dcEfficiency: 95 };
const hour = 3_600_000, at = 1_800_000_000_000;
const trip: Trip = { id: 'ha-trip-1', source: 'ha', startedAt: at, endedAt: at + hour, durationMin: 60,
  distanceKm: 20, energyKwh: 6.7, efficiency: 33.5, energyBasis: 'soc', socStart: 80, socEnd: 70,
  avgSpeedKmh: 20, complete: true, gap: false, route: [], speeds: [], pointCount: 0 };
const charge: Charge = { id: 'ha-charge-1', source: 'ha', type: 'ac', startedAt: at, endedAt: at + hour,
  kwh: 13.4, gridKwh: 16.75, energyBasis: 'soc', socStart: 30, socEnd: 50, cost: 999, partial: false, powers: [] };
const tariff: Tariff = { ac: { peak: 1, valley: 1, valleyStart: '23:00', valleyEnd: '07:00', efficiency: 80 },
  dc: { periods: [{ start: '00:00', end: '23:59', price: 1 }], efficiency: 95 } };
const close = (actual: number | null | undefined, expected: number) =>
  assert.ok(actual != null && Math.abs(actual - expected) < 1e-9, String(actual) + ' vs ' + expected);

test('change capacity offline without mutating the ledger, even with no GPS permission', () => {
  const raw = { trips: [Object.freeze({ ...trip, gap: true })], charges: [Object.freeze(charge)] };
  const first = applyRecordEnergy(raw, settings);
  close(first.trips[0].energyKwh, 2.84);
  close(first.trips[0].efficiency, 14.2);
  close(first.charges[0].kwh, 5.68);
  close(first.charges[0].gridKwh, 7.1);
  const next = applyRecordEnergy(raw, { ...settings, capacityKwh: 50 });
  assert.equal(next.trips[0].energyKwh, 5);
  assert.equal(next.charges[0].kwh, 10);
  assert.equal(raw.trips[0].energyKwh, 6.7);
  assert.equal(raw.charges[0].kwh, 13.4);
  assert.equal(raw.charges[0].cost, 999);
});

test('SOC estimates fail closed for missing capacity, invalid endpoints, gaps and short trips', () => {
  for (const capacityKwh of [null, 0, -1, 1000, NaN, Infinity]) {
    const result = applyRecordEnergy({ trips: [trip], charges: [charge] }, { ...settings, capacityKwh });
    assert.equal(result.trips[0].energyKwh, null);
    assert.equal(result.trips[0].efficiency, null);
    assert.equal(result.charges[0].kwh, null);
    assert.equal(result.charges[0].gridKwh, null);
  }
  for (const change of [{ socStart: -1 }, { socEnd: 101 }, { socEnd: 80 }, { socEnd: null }, { socEnd: 90 },
    { reconstructed: true }, { endedAt: null }, { mileageRemainder: true }]) {
    const result = applyRecordEnergy({ trips: [{ ...trip, ...change }], charges: [] }, settings);
    assert.equal(result.trips[0].energyKwh, null);
    assert.equal(result.trips[0].efficiency, null);
  }
  for (const change of [{ partial: true }, { active: true }, { endedAt: null }, { endedAt: at + 100 },
    { socEnd: null }, { socStart: -1 }, { socEnd: 101 }, { socEnd: 20 }, { socEnd: 30 }]) {
    assert.equal(chargeEnergy({ ...charge, ...change }, settings).kwh, null);
  }
  const short = applyRecordEnergy({ trips: [{ ...trip, distanceKm: 0.25 }], charges: [] }, settings).trips[0];
  close(short.energyKwh, 2.84);
  assert.equal(short.efficiency, null);
});

test('preserve official, power, mixed and legacy unknown facts without inventing a capacity', () => {
  for (const energyBasis of ['official', 'power', 'mixed', 'unknown', undefined] as const) {
    const projected = applyRecordEnergy({ trips: [{ ...trip, energyBasis }], charges: [{ ...charge, energyBasis }] },
      { ...settings, capacityKwh: null });
    assert.equal(projected.trips[0].energyKwh, 6.7);
    assert.equal(projected.trips[0].efficiency, 33.5);
    assert.equal(projected.trips[0].energyBasis, energyBasis ?? 'unknown');
    assert.equal(projected.charges[0].kwh, 13.4);
    assert.equal(projected.charges[0].energyBasis, energyBasis ?? 'unknown');
  }
  assert.equal(backendEnergyBasis('estimated'), 'unknown');
  assert.equal(backendEnergyBasis('measured'), 'unknown');
  const raw = { energy_source: 'soc', kwh: 8, official_energy_kwh: 9, soc_start: 20, soc_end: 50 };
  const reported = chargeEnergyFacts(raw);
  assert.equal(reported.energyBasis, 'official');
  assert.equal(reported.kwh, 9);
  assert.equal(chargeEnergyFacts({ ...raw, official_energy_kwh: 0 }).kwh, 0);
  assert.equal(chargeEnergyFacts({ energy_basis: 'official', kwh: 8 }).energyBasis, 'official');
  assert.equal(chargeEnergyFacts({ energy_basis: 'estimated', kwh: 8, soc_start: 20, soc_end: 50 }).energyBasis, 'unknown');
});

test('read legacy index evidence, including incomplete coverage and unrecognized contributors', () => {
  const energy = { basis: 'battery_vehicle_estimate', evidence: 'estimated', coverage: 'complete', sources: ['soc'], kwh: 13.4 };
  const index = { phase: 'completed', energy, soc_start: 30, soc_end: 50 };
  const project = (fields: object) => chargeEnergy({ ...charge, ...chargeEnergyFacts({ ...index, energy: { ...energy, ...fields } }) }, settings);
  close(project({}).kwh, 5.68);
  assert.equal(project({ coverage: 'partial' }).kwh, null);
  assert.equal(project({ sources: ['power'] }).kwh, 13.4);
  assert.equal(project({ sources: ['power', 'soc'] }).energyBasis, 'mixed');
  assert.equal(chargeEnergyFacts({ ...index, energy: { ...energy, sources: ['power', 'soc'] },
    power_kwh: 1, soc_delta_pct: 2 }).energyComponents, undefined);
  assert.equal(project({ sources: ['soc', 'unrecognized'] }).energyBasis, 'unknown');
  assert.equal(project({ evidence: 'unknown' }).energyBasis, 'unknown');
  assert.equal(project({ basis: 'official_charge_record' }).energyBasis, 'official');
});

test('a mixed session adds only the independent SOC segments and never the entire percentage gain', () => {
  const facts = { energy_source: 'mixed', power_kwh: 0.1, soc_delta_pct: 2, soc_start: 10, soc_end: 13, kwh: 1.44 };
  const row = { ...charge, ...chargeEnergyFacts(facts) };
  close(chargeEnergy(row, settings).kwh, 0.668);
  close(chargeEnergy(row, { ...settings, capacityKwh: 50 }).kwh, 1.1);
  assert.equal(chargeEnergy(row, { ...settings, capacityKwh: null }).kwh, null);
  assert.equal(chargeEnergy({ ...row, partial: true }, settings).kwh, null);
  for (const invalid of [{ power_kwh: -1 }, { soc_delta_pct: 101 }, { power_kwh: null }]) {
    const kept = chargeEnergy({ ...charge, ...chargeEnergyFacts({ ...facts, ...invalid }) }, settings);
    assert.equal(kept.energyBasis, 'mixed');
    assert.equal(kept.kwh, 1.44);
  }
  const copy = copyHistory({ trips: [trip], charges: [row] }, false);
  const replay = applyRecordEnergy(copy, { ...settings, capacityKwh: 50 });
  close(replay.charges[0].kwh, 1.1);
  assert.equal(replay.trips[0].energyKwh, 5);
});

test('hybrid duplicate matching keeps official evidence ahead of power and SOC, with one charging loss', () => {
  const reported: Charge = { ...charge, id: 'reported', source: 'live', energyBasis: 'official', kwh: 8, gridKwh: 10 };
  const power: Charge = { ...charge, id: 'power', energyBasis: 'power', kwh: 7.5 };
  for (const [local, remote, expected] of [[reported, charge, 8], [reported, power, 8], [power, reported, 8],
    [power, charge, 7.5], [charge, power, 7.5]] as const) {
    const combined = combineCharges([local], [remote]);
    assert.equal(combined.charges.length, 1);
    const projected = chargeEnergy(combined.charges[0], settings);
    close(projected.kwh, expected);
    close(displayedChargeFee(projected, tariff).gridKwh, expected / 0.8);
    close(chargeCostTotals([projected], tariff, () => undefined).total, expected / 0.8);
    close(displayedChargeFee(projected, tariff, 0, 2).amount, 0);
    close(displayedChargeFee(projected, tariff, undefined, 0.5).amount, expected / 0.8 * 0.5);
  }
  const phone: Trip = { ...trip, id: 'mobile-trip', source: 'live', energyBasis: 'official', energyKwh: 3.5 };
  const merged = combineTrips([phone], [trip]);
  assert.equal(applyRecordEnergy({ trips: merged.trips, charges: [] }, settings).trips[0].energyKwh, 3.5);
  const incomplete = { ...trip, socEnd: null };
  const split = combineTrips([{ ...phone, energyBasis: 'soc', socStart: null }], [incomplete]);
  assert.equal(applyRecordEnergy({ trips: split.trips, charges: [] }, settings).trips[0].energyKwh, null);
  const missing = combineCharges([{ ...charge, id: 'local', socStart: null }], [{ ...charge, socEnd: null }]);
  assert.equal(chargeEnergy(missing.charges[0], settings).kwh, null);
});

test('complete official daily totals take precedence, and incomplete trip subtotals never masquerade as a full day', () => {
  const day = { day: '2026-12-21', kwh: 8, km: 42, efficiency: null };
  const fallback = { ...day, estimatedFromTrips: true };
  const trips = { km: 42, kwh: 5 };
  assert.equal(dailyReading(day, fallback, undefined, trips, 42), 8);
  assert.equal(dailyReading(undefined, day, undefined, { ...trips, missing: true }, 42), 8);
  assert.equal(dailyReading({ ...day, kwh: 0 }, fallback, undefined, trips, 42), 0);
  assert.equal(dailyReading(undefined, fallback, undefined, { ...trips, missing: true }, 42), null);
  assert.equal(dailyReading(undefined, fallback, undefined, { ...trips, km: 10 }, 42), null);
  assert.equal(dailyReading(undefined, fallback, undefined, trips, 42), 5);
});
