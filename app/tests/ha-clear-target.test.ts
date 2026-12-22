import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveClearTarget, UnverifiedClearTarget } from '../src/data/ha/clearTarget.ts';

const vin = 'LFB1A2B3C4D000001';
const other = 'LFB1A2B3C4D000002';
const binding = { vin, archiveId: 'old' };
const selection = { requestedVin: vin, activeVin: vin, binding };

test('local clearing resolves only the current VIN and takes a snapshot of the archive ID', () => {
  const archives = [{ vin: other, vehicle_id: 'other' }, { vin, vehicle_id: 'current' }];
  const target = resolveClearTarget({ ...selection, requestedVin: ' ' + vin.toLowerCase(), archives });
  archives[1].vehicle_id = 'later';
  assert.deepEqual(target, { vin, archiveId: 'current' });
  assert.deepEqual(resolveClearTarget({ ...selection, activeVin: '' }), { vin, archiveId: binding.archiveId });
  assert.deepEqual(resolveClearTarget({ ...selection, binding: undefined }), { vin, archiveId: undefined });
});

test('an earlier HA vehicle binding cannot identify the selected vehicle, including offline', () => {
  for (const activeVin of [other, '']) {
    assert.throws(() => resolveClearTarget({ ...selection, requestedVin: other, activeVin }), UnverifiedClearTarget);
  }
  assert.throws(() => resolveClearTarget({ ...selection, activeVin: other }), UnverifiedClearTarget);
  assert.throws(() => resolveClearTarget({ ...selection, activeVin: '', binding: undefined }), UnverifiedClearTarget);
  for (const requestedVin of ['', '0001', 'INV@LID']) {
    assert.throws(() => resolveClearTarget({ requestedVin, activeVin: requestedVin }), UnverifiedClearTarget);
  }
});

test('ambiguous archive matches and a cached ID reassigned to a different VIN block clearing', () => {
  for (const archives of [
    [{ vin, vehicle_id: 'one' }, { vin, vehicle_id: 'two' }],
    [{ vin, vehicle_id: 'one' }, { vin: other, vehicle_id: 'one' }],
    [{ vin: other, vehicle_id: 'old' }],
    [{ vin, vehicle_id: '' }],
  ]) assert.throws(() => resolveClearTarget({ ...selection, archives }), UnverifiedClearTarget);
});
