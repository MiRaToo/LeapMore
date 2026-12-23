// Use the mobile JS bundle on a local server. The simulated ArkTS bridge only
// forwards requests to the exact loopback fixture. Vehicle responses stay fake.
import assert from 'node:assert/strict';
import { pairNativeRecords, pressButton, shows, until, verifyNativeRecords } from './backend-integration.mjs';
import { harmonySwitches, sourceIs } from './record-sources.mjs';

function installBridge({ url, vin }) {
  const vehicle = { id: 'phone-records', vin, model: 'C10', carType: 'C10', boundOwner: true };
  const expiresAt = Date.now() + 3600_000;
  const credentials = { account: { userId: 'phone', token: 'fixture', expiresAt }, deviceId: 'test-phone', vehicles: [vehicle],
    car: { accessToken: 'dummy'.repeat(12), hkdfKeyHex: 'ab'.repeat(16), expiresAt } };
  const vault = new Map([['leapmotor-session', JSON.stringify(credentials)]]);
  window.hasDualCredentials = () => vault.has('leapmotor-session') && !vault.has('leapmore-backend')
    && [...vault.keys()].some(key => key.startsWith('backend-records:'));
  window.unprotectedRequests = 0;
  localStorage.setItem('leapmore.mode', '"cloud"');
  localStorage.setItem('leapmore.activeVehicle', JSON.stringify(vehicle.id));
  localStorage.setItem('leapmore.source', '"hybrid"');
  const plugins = { LeapNet: ['request'], LeapVault: ['get', 'set', 'remove'], App: ['getInfo', 'getLaunchUrl', 'addListener', 'removeListener'],
    Browser: ['addListener', 'removeListener', 'close'], LeapSettings: ['setEdgeBackEnabled'] };
  window.Capacitor = {
    PluginHeaders: Object.entries(plugins).map(([name, methods]) => ({ name, methods: methods.map(name =>
      ({ name, rtype: name === 'addListener' ? 'callback' : 'promise' })) })),
    nativeCallback: () => crypto.randomUUID(),
    async nativePromise(plugin, method, options) {
      if (plugin === 'LeapVault') {
        if (method === 'get') return { value: vault.get(options.key) };
        if (method === 'set') vault.set(options.key, options.value);
        if (method === 'remove') vault.delete(options.key);
      } else if (plugin === 'LeapNet') {
        const address = new URL(options.url);
        if (address.origin === url && address.hostname === '127.0.0.1' && address.pathname.startsWith('/api/')) {
          if (options.noRedirect !== true) window.unprotectedRequests++;
          const response = await fetch(address, { method: options.method, body: options.body, headers: options.headers,
            redirect: 'error', credentials: 'omit' });
          return { status: response.status, data: await response.text() };
        }
        const data = address.pathname.endsWith('/vehicle/list') ? { bindcars: [{ ...vehicle, carId: vehicle.id }] } : [];
        return { status: 200, data: JSON.stringify({ code: 0, data }) };
      }
      return {};
    },
  };
}

export async function checkHarmonyRecords(b, records) {
  const origin = new URL(process.env.LEAPMORE_DEMO_ORIGIN).origin;
  assert.equal(new URL(origin).hostname, '127.0.0.1');
  assert.equal(new URL(records.url).hostname, '127.0.0.1');
  const options = { url: records.url, vin: records.vin };
  await b.send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + installBridge.toString() + ')(' + JSON.stringify(options) + ')' });
  await b.navigate(origin + '/#/records-source');
  assert.equal(await b.run('window.CapacitorCustomPlatform?.name'), 'openharmony', 'serve resources/rawfile/www from the HAP');
  await pairNativeRecords(b, records);
  await until(b, sourceIs(false, true), 'only backend sync is enabled');
  assert.deepEqual(await b.run(harmonySwitches), [[true, 'false'], [false, 'true']]);
  await shows(b, '鸿蒙版无法在后台持续采集车况');
  assert.equal(await b.run('window.hasDualCredentials()'), true);
  await verifyNativeRecords(b);
  await b.run('location.hash="/records?tab=charges"');
  await shows(b, 'kWh');
  assert.equal(await b.run('JSON.parse(localStorage.getItem("leapmore.mode"))'), 'cloud');
  assert.ok(records.operations.includes('pair') && records.operations.includes('history/trips/list') &&
    records.operations.includes('history/charging/history'));
  assert.ok(records.operations.every(op => ['info', 'pair', 'vehicles'].includes(op) || op.startsWith('history/')), '仅允许配对、版本信息、已授权的只读操作及历史同步');
  await b.run('location.hash="/backend?use=records"');
  await pressButton(b, '断开记录后端');
  await pressButton(b, '断开连接');
  await shows(b, '仅同步记录');
  assert.equal(await b.run('JSON.parse(localStorage.getItem("leapmore.mode"))'), 'cloud');
  assert.equal(await b.run('window.hasDualCredentials()'), false);
  assert.equal(await b.run('window.unprotectedRequests'), 0);
  assert.deepEqual(b.errors, []);
  console.log('PASS HAP with synthetic Harmony bridge', records.ha_token ? 'HA' : 'HTTP',
    'direct account retained, backend-only sync, background disabled, trips, charges, auto check-in entry and disconnection');
}
