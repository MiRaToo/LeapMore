import assert from 'node:assert/strict';
import test from 'node:test';
import type { Vehicle } from '../src/data/types.ts';
import type { RemoteCommand } from '../src/data/cloud/remote.ts';
import { backendCapabilities, backendChargeRight, backendCommandKey, backendRecordingState, backendState, backendVehicles, commandPayload, imageSource, newestPermittedState, restrictVehicle, shareExpired, type BackendState } from '../src/data/backend/protocol.ts';
import { frameWithoutLocation } from '../src/data/cloud/records.ts';
import { parseInvitation, receiveInvitation, takeInvitation, pairingAddress } from '../src/data/backend/pairing.ts';
import { favoriteScope } from '../src/data/favoriteScope.ts';

const car: Vehicle = { id: 'ref-2', vin: 'LFF00000000000002', nickname: '样车', model: 'C10', year: 2026, source: 'live',
  shared: true, grants: { control: true, location: false, mileage: false } };
const at = 1_770_000_000_000;
test('paired Bluetooth capability defers to this phone without turning a denial into permission', () => {
  const row = { key: 'bluetooth', label: '蓝牙钥匙', status: 'unavailable' as const, reason: 'device_binding_unverified' };
  const access = { bluetoothStatus: true, media: false, historyOnly: false };
  const vehicle = { ...car, carType: 'C10', commandRights: ['110'], boundOwner: false, shareExpiresAt: 0, backendAccess: access };
  assert.equal(backendCapabilities([row], vehicle)[0].status, 'pending');
  for (const carType of ['C11', 'C01', 'T03', 'C16', 'B01', '', 'new']) {
    const candidate = { ...vehicle, carType, model: carType };
    assert.equal(backendCapabilities([row], candidate)[0].status, 'pending');
    assert.equal(backendCapabilities([row], { ...candidate, commandRights: [] })[0].status, 'unavailable');
  }
  for (const overrides of [{ commandRights: [] }, { shareExpiresAt: 1 },
    { backendAccess: { ...access, historyOnly: true } }, { backendAccess: { ...access, bluetoothStatus: false } }])
    assert.equal(backendCapabilities([row], { ...vehicle, ...overrides })[0].status, 'unavailable');
  assert.equal(backendCapabilities([{ ...row, reason: 'forbidden' }], vehicle)[0].status, 'unavailable');
  assert.equal(backendCapabilities([{ ...row, key: 'lock' }], vehicle)[0].status, 'unavailable');
});
const snapshot: BackendState = {
  locationAllowed: true, mileageAllowed: true, controlAllowed: true,
  vehicleId: car.id, updatedAt: at, reportedAt: at - 5, receivedAt: at + 1, freshness: 'fresh',
  soc: 0, rangeKm: 0, fuelPercent: null, fuelRangeKm: null, locked: false, sentry: null, trunkOpen: false,
  windowOpen: false, windowPercent: [0, 0, 0, null], sunshadeOpen: false, insideTempC: 0, outsideTempC: -2,
  tirePressureKpa: [0, 240, 231, null], charging: 'unplugged', climateOn: false, isDriving: false, stationaryGear: true,
  odometer: 121, speedKmh: 0, longitude: 20, latitude: 30,
};

test('pairing link is a one-use prefill and never an automatic connection', () => {
  const url = 'com.leapmore.app://pair#kind=ha&url=https%3A%2F%2Fha.invalid%2F&code=ABCD12345678';
  assert.equal(receiveInvitation(url), true);
  assert.deepEqual(takeInvitation(), { kind: 'ha', url: 'https://ha.invalid', code: 'ABCD12345678' });
  assert.equal(takeInvitation(), null);
  for (const value of [url + '&code=other', url + '&studioToken=should-not-be-here', url + '&token=forbidden',
    url.replace('kind=ha', 'kind=other'), url.replace('https', 'http'),
    url.replace('pair#', 'pair?'), url.replace('ABCD12345678', 'bad%0Acode')]) assert.equal(parseInvitation(value), null);
  for (const address of ['https://name:password@server.invalid', 'http://10.2.3.4', 'https://server.invalid?token=foo',
    'https://server.invalid#code', 'https://server.invalid?#', 'https://server.invalid:', 'https://server.invalid:0',
    'https://server.invalid/dev space', 'https://@server.invalid', 'https://%73erver.invalid', 'http://127.1',
    'http://2130706433', 'http://[0:0:0:0:0:0:0:1]', 'file:///tmp', 'javascript:alert(0)']) assert.throws(() => pairingAddress(address));
  assert.equal(pairingAddress('http://127.0.0.1:1234/'), 'http://127.0.0.1:1234');
  assert.equal(pairingAddress('http://[::1]:7860/'), 'http://[::1]:7860');
  assert.equal(pairingAddress('http://localhost:7860/'), 'http://localhost:7860');
});

test('backend owners and shared users require explicit, independent charge plan and health rights', () => {
  for (const shared of [true, false]) {
    for (const commandRights of [undefined, [], ['190'], ['480'], ['190', '480']]) {
      for (const control of [true, false]) {
        const vehicle = { ...car, shared, commandRights, grants: { control, location: false, mileage: true } };
        assert.equal(backendChargeRight(vehicle, 'charge'), control && !!commandRights?.includes('190'));
        assert.equal(backendChargeRight(vehicle, 'healthCharging'), control && !!commandRights?.includes('480'));
      }
    }
  }
});

test('recording reports only describe a mileage-authorized vehicle and never revive on stale samples', () => {
  const report = { enabled: true, collecting: true, lastSampleAt: at, gapCount: 0, archiveReady: true, problem: null };
  const enabled = { ...car, recording: report, grants: { ...car.grants!, mileage: true } };
  assert.deepEqual(backendVehicles([enabled])[0].recording, report);
  assert.equal(backendVehicles([{ ...car, recording: report }])[0].recording, undefined);
  assert.equal(restrictVehicle(enabled, { ...snapshot, mileageAllowed: false }).recording, undefined);
  assert.equal(backendVehicles([{ ...enabled, recording: { ...report, enabled: false } }])[0].recording?.collecting, false);
  for (const pauseReason of ['forbidden', 'vehicle_unavailable', 'logout'] as const) {
    const stopped = { ...report, enabled: false, pauseReason };
    assert.equal(backendVehicles([{ ...enabled, recording: stopped }])[0].recording?.pauseReason, pauseReason);
    assert.equal(backendVehicles([{ ...car, recording: stopped }])[0].recording, undefined);
    assert.deepEqual(backendVehicles([{ ...enabled, recording: { ...report, pauseReason } }])[0].recording, report);
  }
  for (const pauseReason of ['private details', null, 123]) {
    const stopped = { ...report, enabled: false, pauseReason };
    assert.deepEqual(backendVehicles([{ ...enabled, recording: stopped as never }])[0].recording,
      { ...report, enabled: false, collecting: false });
  }
  assert.equal(backendVehicles([{ ...enabled, recording: { ...report, archiveReady: false } }])[0].recording?.collecting, false);
  assert.equal(backendVehicles([{ ...enabled, recording: { ...report, problem: 'rate_limited' } }])[0].recording?.collecting, false);
  for (const invalid of [{ collecting: 'yes' }, { gapCount: -1 }, { lastSampleAt: 45 }, { problem: 'non-public-error' }]) {
    assert.equal(backendVehicles([{ ...enabled, recording: { ...report, ...invalid } as never }])[0].recording, undefined);
  }
  assert.equal(backendVehicles([{ ...enabled, recording: { ...report, collecting: null } }])[0].recording?.collecting, null);
});

test('vehicle identities, expiring grants and command capabilities fail closed', () => {
  assert.equal(backendVehicles([car])[0].id, car.id);
  assert.throws(() => backendVehicles([car, car]));
  assert.throws(() => backendVehicles([car, { ...car, id: 'other-ref', vin: car.vin.toLowerCase() }]));
  assert.throws(() => backendVehicles([{ ...car, grants: undefined }]));
  assert.throws(() => backendVehicles([{ ...car, carType: {} as never }]));
  assert.throws(() => backendVehicles([{ ...car, hvac: { fan: { min: 8, max: 1 } } }]));
  assert.throws(() => backendVehicles([{ ...car, grants: { ...car.grants!, location: 'false' as unknown as boolean } }]));
  assert.equal(shareExpired({ ...car, shareExpiresAt: 0 }, at), false);
  assert.equal(shareExpired({ ...car, shareExpiresAt: -1 }, at), true);
  assert.equal(shareExpired({ ...car, shareExpiresAt: at }, at), true);
  assert.equal(shareExpired({ ...car, shareExpiresAt: at + 1 }, at), false);
  assert.throws(() => backendCapabilities([{ key: 'lock', label: '锁车', status: 'yes' as never }]));
  assert.notEqual(favoriteScope('backend', 'same', '', '', ''), favoriteScope('cloud', 'same', '', '', ''));
  assert.notEqual(favoriteScope('backend', 'first', '', '', ''), favoriteScope('backend', 'second', '', '', ''));
});

test('a cached snapshot may only serve its own vehicle, with current grants and valid state flags', () => {
  const state = backendState(snapshot, car);
  assert.deepEqual(state, { ...snapshot, latitude: null, longitude: null, odometer: null });
  assert.deepEqual(backendState(snapshot, { ...car, grants: { control: true, location: true, mileage: true } }), snapshot);
  assert.throws(() => backendState({ ...snapshot, vehicleId: 'ref-1' }, car));
  const doors = [true, null, false, false];
  assert.deepEqual(backendState({ ...snapshot, doorOpen: doors, windshieldDefrost: true }, car).doorOpen, doors);
  assert.throws(() => backendState({ ...snapshot, doorOpen: [true] }, car));
  for (const bad of [{ locked: 'false' }, { updatedAt: null }, { receivedAt: 0 }, { tirePressureKpa: false }, { longitude: 185 },
    { mileageAllowed: undefined }, { controlAllowed: undefined }, { locationAllowed: undefined }, { seatLevels: { driver: null } },
    { fridges: { front: { power: 'false' } } }, { rangeReadings: { live: {} } }]) {
    assert.throws(() => backendState({ ...snapshot, ...bad } as BackendState, car));
  }
  assert.equal(imageSource('data:image/svg+xml;base64,UEs='), false);
  assert.equal(imageSource('data:image/png;base64,iVBORw=='), true);
  assert.equal(imageSource('https://server.invalid/private-image'), false);
});

test('recorder enforces current grants on incoming reports and replayed journal frames', () => {
  assert.throws(() => backendRecordingState(undefined, car.id, true));
  assert.throws(() => backendRecordingState({ ...snapshot, mileageAllowed: undefined }, car.id, true));
  assert.throws(() => backendRecordingState(snapshot, 'other', true));
  assert.throws(() => backendRecordingState({ ...snapshot, mileageAllowed: false }, car.id, true));
  assert.throws(() => backendRecordingState({ ...snapshot, locationAllowed: 'false' as never }, car.id, true));
  assert.deepEqual(backendRecordingState(snapshot, car.id, true), snapshot);
  assert.deepEqual(backendRecordingState(snapshot, car.id, false), { ...snapshot, latitude: null, longitude: null });
  const unknown = { ...snapshot, updatedAt: 0, reportedAt: null, freshness: 'unknown' as const };
  assert.equal(backendState(unknown, car).freshness, 'unknown');
  assert.throws(() => backendState({ ...unknown, freshness: 'fresh' }, car));
  const cleaned = frameWithoutLocation({ at, data: { latitude: 30, longitude: 20, tracker: 'home', speed: 35,
    position: { at, lat: 30, lon: 20, coordinate: 'gcj02' } }, changed: ['latitude', 'longitude', 'tracker', 'speed'] });
  assert.deepEqual(cleaned, { at, data: { speed: 35 }, changed: ['speed'] });
});

test('live permissions can only narrow vehicle-list privileges, including owner and lock access', () => {
  const owner = { ...car, shared: false, boundOwner: true, grants: { control: true, mileage: true, location: true } };
  const revoked = { ...snapshot, controlAllowed: false, mileageAllowed: false, locationAllowed: false };
  assert.deepEqual(restrictVehicle(owner, revoked).grants, { control: false, mileage: false, location: false });
  assert.equal(restrictVehicle(owner, { ...revoked, vehicleId: 'other' }), owner);
  assert.equal(restrictVehicle(car, { ...snapshot, mileageAllowed: true, locationAllowed: true }), car);
  assert.deepEqual(backendState(revoked, owner), { ...revoked, latitude: null, longitude: null, odometer: null });
  assert.equal(backendCommandKey('window'), 'windows');
  assert.equal(backendCommandKey('seat', { kind: 'seat', feature: 'vent', level: 1 }), 'seat_vent');
  assert.equal(backendCommandKey('charge', { kind: 'charge', health: true }), 'healthCharging');
  assert.equal(backendCommandKey('cabinHeat', { kind: 'cabinHeat', feature: 'mirrorHeat', on: true }), 'mirrorHeat');
  assert.equal(backendCapabilities([{ key: 'lock', label: '锁车', status: 'unavailable', reason: 'forbidden' }])[0].reason, '未授予此项权限');
});

test('a delayed report can revoke permissions without replacing newer measurements or restoring an old grant', () => {
  const current = { ...snapshot, reportedAt: at };
  const reduced = newestPermittedState(current, { ...snapshot, soc: 60, locationAllowed: false, mileageAllowed: false, controlAllowed: false });
  assert.deepEqual(reduced, { ...current, latitude: null, longitude: null, odometer: null, locationAllowed: false, mileageAllowed: false, controlAllowed: false });
  assert.equal(newestPermittedState(reduced, snapshot), reduced);
  const newer = { ...snapshot, reportedAt: at + 10 };
  assert.equal(newestPermittedState(reduced, newer), newer);
  const direct = { ...current, locationAllowed: undefined, mileageAllowed: undefined, controlAllowed: undefined };
  assert.equal(newestPermittedState(direct, { ...direct, reportedAt: at - 1 }), direct);
});

test('all 16 actions preserve typed parameters and bind the request to one vehicle with a short expiry', () => {
  const commands: RemoteCommand[] = [
    { kind: 'lock', locked: true }, { kind: 'trunk', open: false }, { kind: 'shade', open: true }, { kind: 'window', position: 'half' },
    { kind: 'find' }, { kind: 'climate', on: true, mode: 'heat', temp: 25, fan: 2 }, { kind: 'seat', position: 'driver', feature: 'vent', level: 2 },
    { kind: 'cabinHeat', feature: 'mirrorHeat', on: true }, { kind: 'charge', plan: { days: [0, 5], start: '00:00', enabled: true } },
    { kind: 'charge', health: false }, { kind: 'stopCharge' }, { kind: 'unlockChargeConnector' }, { kind: 'sentry', on: true },
    { kind: 'prepare', content: { air_condition: { enable: true } } },
    { kind: 'prepareSchedule', edit: { action: 'save', time: '14:12', days: [0] } },
    { kind: 'preheat', edit: { enabled: true, start: '04:00', days: [] } },
    { kind: 'navigation', destination: { name: '演示地点', address: '模拟', lat: 30, lon: 20 } },
  ];
  assert.equal(new Set(commands.map(row => row.kind)).size, 16);
  for (const command of commands) {
    const request = { requestId: crypto.randomUUID(), submittedAt: at };
    assert.deepEqual(commandPayload(car, command, '0000', request), {
      vehicle_ref: car.id, vin: car.vin, command, pin: '0000', request_id: request.requestId, expires_at: at + 60_000,
    });
  }
});
