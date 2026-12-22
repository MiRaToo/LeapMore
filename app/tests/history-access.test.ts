import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import { archiveVehicles } from '../src/data/ha/archive.ts';
import { clearBackend, rememberBackendVehicles, saveBackend, type BackendConnection } from '../src/data/ha/backend.ts';
import { HA_KEY, type HAConfig } from '../src/data/ha/schema.ts';
import { historyDenial } from '../src/data/ha/historyAccess.ts';
import { saveSetting } from '../src/data/localDatabase.ts';
import { secureRemove, secureSet } from '../src/platform/secure.ts';

const url = 'https://fixture.invalid';
const car = { id: 'sim-2', vin: 'DEMO0000000000002', model: 'C10', nickname: '测试车', year: 2026,
  shared: true, source: 'live' as const, grants: { control: false, mileage: true, location: true } };
const connection: BackendConnection = { kind: 'server', url, accountScope: 'backend:fixture:phone',
  instanceId: 'fixture', deviceId: 'phone', token: 'token-for-local-history-fixture', vehicles: [car] };
const storage = new Map<string, string>();
const nativeFetch = globalThis.fetch, nativeSocket = globalThis.WebSocket;
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v),
}});
afterEach(async () => {
  globalThis.WebSocket = nativeSocket;
  globalThis.fetch = nativeFetch;
  await Promise.all([clearBackend(), secureRemove(HA_KEY)]);
  storage.clear();
});

async function denied(expected: string | undefined) {
  const rejected: string[] = [];
  const config: HAConfig = { url, days: 30, auth: 'manual', auto: false, mappings: {},
    backendVehicle: car.id, backendScope: connection.accountScope,
    denyHistoryAccess: code => rejected.push(code) };
  await assert.rejects(archiveVehicles(config, undefined, car.vin), error => historyDenial(error) === expected);
  assert.deepEqual(rejected, expected ? [expected] : []);
}

test('history reads respect a queued permission refresh in both directions', async () => {
  const restricted = { ...car, grants: { ...car.grants, location: false } };
  await saveBackend({ ...connection, vehicles: [restricted] });
  const rejected: string[] = [];
  const config: HAConfig = { url, days: 30, auth: 'manual', auto: false, mappings: {},
    backendVehicle: car.id, backendScope: connection.accountScope,
    denyHistoryAccess: code => rejected.push(code) };
  let requests = 0;
  globalThis.fetch = async () => {
    requests++;
    return Response.json({ result: { protocol_version: 1, source_id: 'fixture', dataset_id: 'one', ready: true,
      vehicles: [{ vehicle_id: 'vehicle-1', vin: car.vin }] } });
  };
  const [, list] = await Promise.all([
    rememberBackendVehicles(connection, [car]),
    archiveVehicles(config, undefined, car.vin),
  ]);
  assert.equal(list[0].vin, car.vin);
  assert.deepEqual(rejected, []);
  assert.equal(requests, 2);
  await Promise.all([
    rememberBackendVehicles(connection, [restricted]),
    denied('vehicle_unavailable'),
  ]);
  assert.equal(requests, 2, 'a queued downgrade must prevent a location-bearing request');
});

test('history HTTP errors retain denial semantics even through a proxy', async () => {
  await saveBackend(connection);
  for (const [status, code, expected] of [
    [401, 'proxy_login_required', 'unauthorized'], [403, 'unavailable', 'forbidden'],
    [403, 'forbidden', 'forbidden'], [409, 'vehicle_unavailable', 'vehicle_unavailable'],
    [409, 'upstream_auth', 'upstream_auth'], [503, 'unavailable', undefined],
    [404, 'unsupported', undefined], [429, 'rate_limited', undefined],
  ] as const) {
    globalThis.fetch = async () => Response.json({ error: { code } }, { status });
    await denied(expected);
  }
});

test('HA history rejects expired WebSocket auth and device errors, while transport errors remain offline-readable', async () => {
  saveSetting('haSettings', { url, days: 30, auth: 'manual', auto: true, mappings: {} });
  await secureSet(HA_KEY, { origin: url, access: 'fixture-ha-token' });
  await saveBackend({ ...connection, kind: 'ha' });
  for (const [reason, expected] of [
    ['auth_invalid', 'unauthorized'], ['unauthorized', 'unauthorized'], ['forbidden', 'forbidden'],
    ['vehicle_unavailable', 'vehicle_unavailable'], ['upstream_auth', 'upstream_auth'],
    ['unavailable', undefined], ['unknown_command', undefined],
  ] as const) {
    class FixtureSocket {
      static OPEN = 1;
      readyState = 1;
      onmessage?: (frame: { data: string }) => void;
      constructor() { this.reply({ type: 'auth_required' }); }
      reply(message: unknown) { queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(message) })); }
      send(data: string) {
        const command = JSON.parse(data);
        if (command.type === 'auth') this.reply({ type: reason === 'auth_invalid' ? reason : 'auth_ok' });
        else {
          assert.equal(command.type, 'leapmotor/app/v1/history/v1/info');
          this.reply({ type: 'result', id: command.id, success: false, error: { code: reason } });
        }
      }
      close() {}
    }
    globalThis.WebSocket = FixtureSocket as unknown as typeof WebSocket;
    await denied(expected);
  }
});
