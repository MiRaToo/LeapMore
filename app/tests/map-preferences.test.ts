import test from 'node:test';
import assert from 'node:assert/strict';
import { parkingPhotoPolicy } from '../src/features/vehicle/parkingPhotoPolicy.ts';

test('parking photos require the selected car, location and media, independent of upload state', () => {
  const backendAccess = { media: true, historyOnly: false, bluetoothStatus: false };
  for (const parkingPhotoSupported of [true, undefined, false]) {
    const car = { parkingPhotoSupported, backendAccess };
    const expected = parkingPhotoSupported !== false;
    for (const mode of ['cloud', 'backend'] as const) {
      const state = parkingPhotoPolicy(mode, car, true, true);
      assert.equal(state.visible, expected);
      assert.equal(state.canRead, expected);
      assert.equal(state.support, parkingPhotoSupported === undefined ? 'unknown' : expected ? 'supported' : 'unsupported');
      assert.equal(parkingPhotoPolicy(mode, car, false, true).visible, false);
      const hidden = parkingPhotoPolicy(mode, car, true, false);
      assert.equal(hidden.canRead || hidden.visible, false);
      assert.equal(hidden.configurable, expected);
    }
  }
  for (const access of [undefined, { ...backendAccess, media: false }, { ...backendAccess, historyOnly: true }]) {
    const state = parkingPhotoPolicy('backend', { backendAccess: access }, true, true);
    assert.ok(state.visible && state.mediaDenied && !state.canRead);
  }
  assert.equal(parkingPhotoPolicy('cloud', undefined, true, true).canRead, false);
  assert.equal(parkingPhotoPolicy('ha', {}, true, true).visible, false);
  assert.equal(parkingPhotoPolicy('demo', {}, true, true).visible, true);
});

test('parking photo entries use ability 49 or legacy carPer 422, independent of the model and upload signal', () => {
  const backendAccess = { media: true, historyOnly: false, bluetoothStatus: false };
  for (const mode of ['cloud', 'backend', 'demo'] as const) {
    for (const [abilitySource, code, unrelated] of [
      ['abilities', '49', '422'], ['legacy', '422', '49'],
    ] as const) {
      const car = { abilitySource, abilities: ['12', unrelated, '3638'], backendAccess };
      const unsupported = parkingPhotoPolicy(mode, car, true, true);
      assert.equal(unsupported.support, 'unsupported');
      assert.ok(!unsupported.visible && !unsupported.canRead && !unsupported.configurable);
      const equipped = { ...car, abilities: ['12', code] };
      const supported = parkingPhotoPolicy(mode, equipped, true, true);
      assert.equal(supported.support, 'supported');
      assert.ok(supported.visible && supported.canRead);
      assert.equal(parkingPhotoPolicy(mode, equipped, false, true).visible, false);
      assert.equal(parkingPhotoPolicy(mode, equipped, true, false).visible, false);
      assert.equal(parkingPhotoPolicy(mode, { ...equipped, parkingPhotoSupported: false }, true, true).visible, false);
      assert.equal(parkingPhotoPolicy(mode, { ...car, parkingPhotoSupported: true }, true, true).canRead, true);
    }
  }
  for (const car of [{}, { abilities: ['12'] }, { abilitySource: 'legacy' as const, abilities: [] }]) {
    const fallback = parkingPhotoPolicy('cloud', car, true, true);
    assert.equal(fallback.support, 'unknown');
    assert.ok(fallback.visible && fallback.configurable);
  }
  const b10 = { model: 'B10', abilitySource: 'abilities' as const, abilities: [] };
  assert.equal(parkingPhotoPolicy('cloud', b10, true, true).visible, false);
  assert.equal(parkingPhotoPolicy('cloud', { ...b10, abilities: ['49'] }, true, true).visible, true);
  const noMedia = { abilitySource: 'abilities' as const, abilities: ['49'], backendAccess: { ...backendAccess, media: false } };
  assert.equal(parkingPhotoPolicy('backend', noMedia, true, true).canRead, false);
});
