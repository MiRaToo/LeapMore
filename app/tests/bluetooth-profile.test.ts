import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bluetoothProfile } from '../src/data/cloud/bluetoothProfile.ts';

test('Bluetooth profiles reject ambiguous versions, conflicting metadata and unsafe distances', () => {
  const vin = 'TEST0000000000000';
  for (const version of ['1', '1.7', '9.6.0', '2.x', '1.9.0;1', 1.9, null]) {
    assert.deepEqual(bluetoothProfile(vin, { version }), {});
  }
  for (const anchorPointParams of ['0;1.00;04;21', '69;0.00;04;21', '69;655.36;04;21', '69;1.00;00;21',
    '69;1.00;05;08', '69;1.00;04;256', '69;1.00;04;21;1', '69;1.00;04;21\n']) {
    assert.deepEqual(bluetoothProfile(vin, { anchorPointParams }), {});
  }
  const a = { version: '1.9', anchorPointParams: '69;1.00;04;21' };
  const b = { protocolVersion: '1.8.2', anchorPointParams: '56;2.00;08;16' };
  assert.deepEqual(bluetoothProfile(vin, a, b), {});
  assert.deepEqual(bluetoothProfile(vin, a, { ...b, vin: 'foreign' }), { protocolMinor: 9, calibration: a.anchorPointParams });
});
