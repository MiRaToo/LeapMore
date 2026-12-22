import assert from 'node:assert/strict';
import test from 'node:test';

test('native pairing registers an installation only for full iOS and Android sessions and never enrolls a vehicle key', async t => {
  // Capacitor captures method headers on import. Keep this bridge in its own test process.
  const calls: string[] = [];
  const publicKey = 'A'.repeat(122) + '==';
  const server = 'https://fixture.invalid';
  let platform = 'ios', registrationFails = false, history = false;
  const vehicle = { id: 'one', vin: 'TEST0000000000001', nickname: '测试车', model: 'C10', year: 2026,
    carType: 'C10', source: 'live', grants: { control: true, mileage: true, location: true },
    backendAccess: { media: true, bluetoothStatus: true, historyOnly: false, control: true } };
  const reader = { ...vehicle, grants: { control: false, location: false, mileage: true },
    backendAccess: { media: false, bluetoothStatus: false, historyOnly: true, control: false } };
  const token = 'synthetic-device-token-for-pairing';
  const plugins = { CapacitorHttp: ['request'], LeapNet: ['request'],
    DelegatedVehicleBluetooth: ['registration', 'beginAuthorization', 'finishAuthorization'] };
  Object.assign(globalThis, { Capacitor: {
    PluginHeaders: Object.entries(plugins).map(([name, methods]) => ({ name,
      methods: methods.map(name => ({ name, rtype: 'promise' })) })),
    async nativePromise(plugin: string, method: string, options: {
      url: string; body: string; data: Record<string, unknown>; headers: Record<string, string>;
    }) {
      if (plugin === 'DelegatedVehicleBluetooth') {
        calls.push(method);
        if (registrationFails) throw Error('simulated unavailable installation identity');
        return { publicKey };
      }
      const harmony = platform === 'openharmony';
      assert.equal(plugin, harmony ? 'LeapNet' : 'CapacitorHttp');
      const body = harmony ? JSON.parse(options.body) : options.data;
      const pairing = options.url === server + '/api/v1/pair';
      calls.push(pairing ? 'pair' : 'vehicles');
      if (pairing) {
        assert.equal(body.label, 'LeapMore · ' + platform);
        assert.equal(body.purpose, history ? 'history' : undefined);
        assert.equal(body.phone_key, ['ios', 'android'].includes(platform) && !registrationFails && !history ? publicKey : undefined);
        assert.equal(options.headers.Authorization, undefined);
      } else {
        assert.equal(options.url, server + '/api/v1/vehicles');
        assert.equal(options.headers.Authorization, 'Bearer ' + token);
      }
      const reply = { result: pairing ? { device_id: body.device_id, token, instance_id: 'sim', protocol_version: 1 }
        : [history ? reader : vehicle] };
      return { status: 200, data: harmony ? JSON.stringify(reply) : reply };
    },
  } });
  const { Capacitor } = await import('@capacitor/core');
  t.mock.method(Capacitor, 'getPlatform', () => platform);
  t.mock.method(Capacitor, 'isNativePlatform', () => true);
  const { pairBackend } = await import('../src/data/ha/backend.ts');
  for ([platform, registrationFails, history] of [
    ['ios', false, false], ['openharmony', false, false], ['android', false, false],
    ['android', true, false], ['android', false, true], ['ios', true, false], ['ios', false, true],
  ] as const) {
    calls.length = 0;
    const result = await pairBackend('server', server, 'test-code', undefined, history ? 'history' : undefined);
    assert.deepEqual(result.vehicles, [history ? reader : vehicle]);
    assert.deepEqual(calls, [...(['ios', 'android'].includes(platform) && !history ? ['registration'] : []), 'pair', 'vehicles']);
  }
});
