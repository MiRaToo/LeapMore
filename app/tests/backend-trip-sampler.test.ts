import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import vm from 'node:vm';
import { buildQuickWorker } from '../scripts/quick-worker.mjs';

let create: (id: string, at: number) => (state: object, location: boolean) => {
  frame?: { at: number; data: { position?: { lat: number }; motion: string }; tripBoundary?: string } | null;
  report?: { latitude?: number | null; longitude?: number | null; mileageAllowed?: boolean;
    locationAllowed?: boolean; controlAllowed?: boolean };
  delay?: number;
  interrupt?: string;
  note?: string;
};
before(async () => {
  const js = (await buildQuickWorker(false, 'ios'))[0].output[0].code;
  // A paired conversion must not depend on the direct sampler's vault, cloud transport, or session.
  const ctx = vm.createContext({ QuickHost: Object.freeze({}) });
  vm.runInContext(js, ctx);
  create = ctx.LeapDirect.backendTripSampler;
});

function state(at: number) {
  return { vehicleId: 'vehicle', mileageAllowed: true, locationAllowed: true, controlAllowed: false,
    freshness: 'fresh', updatedAt: at, reportedAt: at, soc: 52, odometer: 100,
    charging: 'unplugged', latitude: 31, longitude: 121, tirePressureKpa: [],
    gear: 3, isDriving: true, speedKmh: 25 };
}

test('paired iOS trips require the selected vehicle and explicit mileage and location grants', () => {
  const now = Date.now(), sample = create('vehicle', now);
  assert.match(sample({ ...state(now), vehicleId: 'other' }, true).interrupt!, /车辆/);
  for (const value of [false, undefined, 1, 'true']) {
    assert.match(sample({ ...state(now), mileageAllowed: value }, true).interrupt!, /授权/);
    const hidden = sample({ ...state(now), locationAllowed: value }, true);
    assert.equal(hidden.frame?.data.position, null);
    assert.equal(hidden.report?.latitude, null);
    assert.equal(hidden.report?.longitude, null);
    assert.equal(hidden.report?.locationAllowed, false);
  }
  assert.equal(sample(state(now), false).frame?.data.position, null);
  const granted = sample(state(now), true);
  assert.equal(granted.frame?.data.position?.lat, 31);
  assert.equal(granted.frame?.data.motion, 'driving');
  assert.equal(granted.delay, 6_000);
  assert.equal(granted.report?.longitude, 121);
  assert.equal(granted.report?.mileageAllowed, true);
  assert.equal(granted.report?.locationAllowed, true);
  assert.equal(granted.report?.controlAllowed, false);
});

test('paired iOS trips preserve the vehicle clock, T03 fallback and parking transition', () => {
  const now = Date.now(), sample = create('vehicle', now);
  for (const reportedAt of [null, now - 2000, now + 90_000]) {
    assert.equal(sample({ ...state(now), reportedAt, receivedAt: now }, true).frame, null);
  }
  for (const freshness of ['offline', 'unknown', 'stale']) {
    assert.equal(sample({ ...state(now), freshness }, true).frame, null);
  }
  assert.ok(sample({ ...state(now), latitude: 200 }, true).note);
  const fallback = sample({ ...state(now), reportedAt: null, recordingFallbackAt: now }, true);
  assert.equal(fallback.frame?.at, now);
  const plugged = { ...state(now), isDriving: false, parked: true, gear: 0, speedKmh: 0, charging: 'charging' };
  const parked = sample(plugged, true);
  assert.equal(parked.frame?.tripBoundary, 'parked');
  assert.equal(parked.frame?.at, now + 1);
  assert.equal(sample(plugged, true).frame?.tripBoundary, undefined);
});
