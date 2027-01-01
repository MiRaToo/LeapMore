import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

class Plugin {
  methods = new Map();
  registers: string[] = [];
  events: string[] = [];
  registerMethod(name: string, method: Function) {
    this.methods.set(name, method);
  }
  hasListeners(name: string) {
    return this.registers.includes(name);
  }
  notifyListeners(name: string) {
    this.events.push(name);
  }
}
function ark(file: string, modules: Record<string, object>) {
  const exports: Record<string, any> = {};
  const source = readFileSync(new URL('../native/harmony/' + file + '.ets', import.meta.url), 'utf8');
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  runInNewContext(code, { exports, require: (name: string) => modules[name] ?? {}, setTimeout, clearTimeout });
  return exports;
}
const util = {
  TextEncoder: class {
    encodeInto(value: string) {
      return new TextEncoder().encode(value);
    }
  },
  TextDecoder: { create: () => ({ decodeToString: (bytes: Uint8Array) => new TextDecoder().decode(bytes) }) },
};
const common = { 'harmony-capacitor': { CapacitorPlugin: Plugin }, '@kit.ArkTS': { util } };

test('locked screen only retains the current service session, with no PIN or WebView fallback, and invalidates on change', async () => {
  let locked = false;
  const store = new Map<string, Uint8Array>();
  const id = (entry: Map<string, Uint8Array>) => new TextDecoder().decode(entry.get('key'));
  const asset = {
    Accessibility: { DEVICE_UNLOCKED: 2 },
    ConflictResolution: { OVERWRITE: 1 },
    ReturnType: { ALL: 1 },
    ErrorCode: { NOT_FOUND: 404 },
    Tag: { ALIAS: 'key', SECRET: 'value', ACCESSIBILITY: 'mode', CONFLICT_RESOLUTION: 'write', RETURN_TYPE: 'type' },
    query: async (entry: Map<string, Uint8Array>) => {
      if (locked) throw Error('locked');
      const key = id(entry);
      if (!store.has(key)) throw { code: 404 };
      return [new Map([['value', store.get(key)]])];
    },
    add: async (entry: Map<string, any>) => {
      assert.equal(entry.get('mode'), 2);
      store.set(id(entry), entry.get('value'));
    },
    remove: async (entry: Map<string, Uint8Array>) => {
      store.delete(id(entry));
    },
  };
  const { Vault } = ark('LeapNative', {
    ...common,
    '@kit.AssetStoreKit': { asset },
    '@kit.BasicServicesKit': { screenLock: { isScreenLocked: async () => locked } },
  });
  const app = new Vault(),
    recorder = new Vault(),
    key = new Vault();
  await app.set('leapmotor-session', 'mock-current-session');
  for (const name of ['remote-control-pin', 'vehicle-key-native-v1', 'ha-credential']) await app.set(name, 'protected');
  await recorder.beginRuntime();
  await key.beginRuntime();
  locked = true;
  await assert.rejects(app.get('leapmotor-session'));
  await assert.rejects(new Vault().beginRuntime());
  for (const service of [recorder, key]) {
    assert.equal(await service.get('leapmotor-session'), 'mock-current-session');
    assert.equal(await service.get('leapmore-backend'), undefined);
    for (const name of ['remote-control-pin', 'vehicle-key-native-v1', 'ha-credential'])
      await assert.rejects(service.get(name));
  }
  recorder.endRuntime();
  await assert.rejects(recorder.get('leapmotor-session'));
  locked = false;
  await app.remove('leapmotor-session');
  await app.set('leapmore-backend', '{"kind":"server"}');
  locked = true;
  await assert.rejects(key.get('leapmotor-session'));
  await assert.rejects(key.get('leapmore-backend'));
  key.endRuntime();
});

for (const sdk of [20, 21])
  test('Harmony API ' + sdk + ' coordinates simultaneous background recording and car-key tasks', async () => {
    let cancel: (info: { id: number; reason: number }) => void = () => assert.fail('no subscription');
    const requests: string[] = [],
      stops: number[] = [],
      lost: string[] = [];
    let next = 0;
    const request = async (_: object, arg: any) => {
      requests.push((arg.backgroundTaskModes || arg).join(','));
      return { continuousTaskId: ++next };
    };
    const tasks = {
      ContinuousTaskRequest: class {},
      BackgroundTaskMode: { MODE_DATA_TRANSFER: 'dataTransfer', MODE_BLUETOOTH_INTERACTION: 'bluetoothInteraction' },
      BackgroundTaskSubmode: { SUBMODE_CAR_KEY_NORMAL_NOTIFICATION: 1, SUBMODE_NORMAL_NOTIFICATION: 2 },
      ContinuousTaskCancelReason: { USER_CANCEL: 5 },
      on: (event: string, fn: typeof cancel) => {
        assert.equal(event, 'continuousTaskCancel');
        cancel = fn;
      },
      startBackgroundRunning: request,
      updateBackgroundRunning: request,
      stopBackgroundRunning: async (_: object, id?: number) => {
        stops.push(id ?? 0);
      },
    };
    const { background } = ark('Background', {
      '@kit.BackgroundTasksKit': { backgroundTaskManager: tasks },
      '@kit.BasicServicesKit': { deviceInfo: { sdkApiVersion: sdk } },
      '@kit.AbilityKit': {
        wantAgent: {
          OperationType: { START_ABILITY: 1 },
          WantAgentFlags: { UPDATE_PRESENT_FLAG: 1 },
          getWantAgent: async () => ({}),
        },
      },
    });
    const ctx = { abilityInfo: { bundleName: 'mock', name: 'EntryAbility' } };
    const collect = (user: boolean) => lost.push('collect:' + user),
      radio = (user: boolean) => lost.push('key:' + user);
    await Promise.all([background(ctx, 'dataTransfer', collect), background(ctx, 'bluetoothInteraction', radio)]);
    await background(ctx, 'bluetoothInteraction', radio);
    assert.deepEqual(requests, [
      'dataTransfer',
      sdk === 20 ? 'dataTransfer,bluetoothInteraction' : 'bluetoothInteraction',
    ]);
    await background(ctx, 'dataTransfer');
    assert.deepEqual(stops, sdk === 20 ? [] : [1]);
    assert.equal(requests.at(-1), 'bluetoothInteraction');
    cancel({ id: 1, reason: 5 });
    assert.deepEqual(lost, [], 'old ID does not stop a new task');
    cancel({ id: next, reason: 5 });
    assert.deepEqual(lost, ['key:true']);
    await background(ctx, 'dataTransfer', collect);
    cancel({ id: next, reason: 0 });
    assert.deepEqual(lost, ['key:true', 'collect:false']);
  });

test('Harmony launch mailbox never accepts vehicle targets or arbitrary URLs, and does not replay consumed links', () => {
  const { LeapWidget, acceptWidgetAction } = ark('LeapNative', common);
  const widget = new LeapWidget({}),
    take = () => {
      let result: object = {};
      widget.methods.get('take')({ resolve: (v: object) => (result = v) });
      return JSON.parse(JSON.stringify(result));
    };
  const url = 'com.leapmore.app://pair#kind=server&url=https%3A%2F%2Ffixture.invalid&code=fixture';
  const check = (expected: object, since: number) => {
    const { receivedAt, ...payload } = take();
    assert.deepEqual(payload, expected);
    assert.ok(receivedAt >= since && receivedAt <= Date.now());
  };
  let since = Date.now();
  acceptWidgetAction('lock', url, 'find');
  check({ invitation: url }, since);
  assert.deepEqual(take(), {});
  for (const malformed of [
    url + 'a'.repeat(4096),
    'com.leapmore.app://widget/quick?action=unlock',
    'https://fixture.invalid',
  ]) {
    acceptWidgetAction('lock', malformed);
    assert.deepEqual(take(), {});
  }
  since = Date.now();
  acceptWidgetAction(undefined, undefined, 'find');
  check({ slot: 'find' }, since);
  acceptWidgetAction('location');
  check({ action: 'location' }, since);
  acceptWidgetAction('unlock');
  assert.deepEqual(take(), {});
  const settings = new (ark('LeapNative', common).LeapSettings)({});
  assert.equal(settings.handleBack(), undefined);
  settings.registers.push('backButton');
  for (const handled of [true, false]) {
    settings.methods.get('setBackState')({ getBoolean: () => handled, resolve() {} });
    assert.equal(settings.handleBack(), handled);
  }
  assert.deepEqual(settings.events, ['backButton']);
});

test('manual Harmony LAN check uses one credential-free HEAD, no proxy or redirects, and diagnoses invalid replies', async (t) => {
  let attempts = 0,
    closed = 0,
    status = 405,
    allow = ['GET', 'POST'],
    clock = Date.now();
  const address = 'http://192.168.1.33:8123';
  const rcp = {
    Request: class {
      constructor(url: string, method: string, headers: object, body?: string) {
        Object.assign(this, { url, method, headers, body });
      }
    },
    createSession: (options: any) => {
      const transfer = options.requestConfiguration.transfer;
      assert.equal(options.requestConfiguration.proxy, 'no-proxy');
      assert.equal(transfer.autoRedirect, false);
      assert.equal(transfer.timeout.transferMs, 6000);
      return {
        fetch: async (req: any) => {
          attempts++;
          assert.equal(req.method, 'HEAD');
          assert.equal(req.url, address + '/api/leapmotor/lan/v1');
          assert.deepEqual(req.headers, { 'Cache-Control': 'no-store' });
          assert.equal(req.body, undefined);
          if (status < 0) throw Error('private');
          return { statusCode: status, headers: { Allow: allow, date: new Date(clock).toUTCString() } };
        },
        close() {
          closed++;
        },
      };
    },
  };
  const { LeapNet } = ark('LeapNative', { ...common, '@kit.RemoteCommunicationKit': { rcp } });
  const net = new LeapNet();
  const plugins = {
    PluginHeaders: [{ name: 'LeapNet', methods: [{ name: 'request', rtype: 'promise' }] }],
    nativePromise: (name: string, method: string, opts: any) =>
      new Promise((resolve, reject) => {
        assert.equal(name, 'LeapNet');
        net.methods.get(method)({
          getBoolean: (k: string) => !!opts[k],
          getString: (k: string) => opts[k] ?? '',
          getNumber: (k: string) => opts[k],
          getObject: (k: string) => opts[k],
          resolve,
          rejectMessage: reject,
        });
      }),
  };
  Object.assign(globalThis, { Capacitor: plugins });
  const { Capacitor } = await import('@capacitor/core');
  t.mock.method(Capacitor, 'getPlatform', () => 'openharmony');
  const { probeLan } = await import('../src/data/backend/lan.ts');
  const rejects = (code: string, url = address) => assert.rejects(probeLan(url), { code });
  await rejects('lan_address', address + '/#code=secret');
  await rejects('lan_address', 'http://127.1:8080');
  assert.equal(attempts, 0);
  await probeLan(address);
  clock -= 200_000;
  await rejects('lan_clock');
  clock = Date.now();
  allow = ['GET'];
  await rejects('lan_unconfirmed');
  status = 301;
  await rejects('lan_redirect');
  status = 404;
  await rejects('lan_endpoint');
  status = -1;
  await rejects('lan_connect');
  assert.equal(attempts, 6);
  assert.equal(closed, attempts);
});

test('Harmony bars remain transparent with independent icon contrast and reject invalid colors', async () => {
  const { LeapSettings } = ark('LeapNative', common);
  const writes: object[] = [];
  const main = {
    setWindowBackgroundColor: (color: string) => writes.push({ color }),
    setWindowSystemBarProperties: async (properties: object) => { writes.push({ ...properties }); },
  };
  const plugin = new LeapSettings({ windowStage: { getMainWindowSync: () => main } });
  const setBars = (top: string, bottom: string, darkStatus: boolean, dark: boolean) => new Promise<void>((resolve, reject) => {
    plugin.methods.get('setSystemBarAppearance')({
      getString: (key: string) => key === 'top' ? top : bottom,
      getBoolean: (key: string) => key === 'darkStatus' ? darkStatus : dark,
      resolve, rejectMessage: reject,
    });
  });
  await setBars('#0D1728', '#ffffff', true, false);
  await setBars('#d8e6f4', '#13191f', false, true);
  await assert.rejects(setBars('bad', '#ffffff', false, false));
  await assert.rejects(setBars('#ffffff', 'bad', false, false));
  assert.deepEqual(writes, [
    { color: '#ffffff' },
    { statusBarColor: '#00000000', statusBarContentColor: '#ffffff', navigationBarColor: '#00000000', navigationBarContentColor: '#000000' },
    { color: '#13191f' },
    { statusBarColor: '#00000000', statusBarContentColor: '#000000', navigationBarColor: '#00000000', navigationBarContentColor: '#ffffff' },
  ]);
});

test('large Harmony form gets a private descriptor and other sizes, revoked location or sign-out get no image', async () => {
  const { decodeWidget } = ark('WidgetValues', {});
  const cache = new Map<string, unknown>([
    ['widget-101', 4],
    ['widget-102', 3],
  ]);
  const prefs = {
    getSync: (key: string, v: unknown) => cache.get(key) ?? v,
    putSync: (key: string, v: unknown) => cache.set(key, v),
    deleteSync: (key: string) => cache.delete(key),
    getAllSync: () => Object.fromEntries(cache),
    flush: async () => {},
  };
  let count = 0;
  const active = new Set<number>(),
    files = new Set<string>(),
    updates: any[] = [];
  const fileIo = {
    OpenMode: { READ_ONLY: 1, WRITE_ONLY: 2, CREATE: 4 },
    openSync: (path: string, mode: number) => {
      assert.match(path, /^\/testcache\/leap-map-[a-f0-9-]{36}\.jpg$/);
      if (mode === 6) files.add(path);
      assert.ok(files.has(path));
      active.add(++count);
      return { fd: count };
    },
    closeSync: (f: { fd: number }) => assert.ok(active.delete(f.fd)),
    writeSync: (_: number, buf: ArrayBuffer) => buf.byteLength,
    unlinkSync: (path: string) => assert.ok(files.delete(path)),
  };
  const modules = {
    ...common,
    '@kit.AbilityKit': { ConfigurationConstant: { ColorMode: { COLOR_MODE_DARK: 1 } } },
    '@kit.ArkTS': {
      util: {
        ...util,
        generateRandomUUID: () => crypto.randomUUID(),
        Base64Helper: class {
          decodeSync(text: string) {
            return Uint8Array.from(Buffer.from(text, 'base64'));
          }
        },
      },
    },
    '@kit.CoreFileKit': { fileIo },
    '@kit.ArkData': { preferences: { getPreferencesSync: () => prefs } },
    '@kit.FormKit': {
      formBindingData: { createFormBindingData: (values: any) => values },
      formProvider: {
        updateForm: async (id: string, binding: any) => {
          assert.equal(typeof binding.snapshot, 'string');
          const values = decodeWidget(binding.snapshot);
          assert.equal(values.formImages, undefined);
          if (values.mapImage) assert.ok(active.has(binding.formImages[values.mapImage.slice('memory://'.length)]));
          else assert.equal(binding.formImages, undefined);
          updates.push({ id, values });
        },
      },
    },
  };
  const native = ark('LeapNative', modules);
  const { LeapWidget } = native;
  const widget = new LeapWidget({ cacheDir: '/testcache', config: { colorMode: 0 } });
  const jpeg = Buffer.from([255, 216, 2, 255, 217]).toString('base64');
  const publish = (summary?: object) =>
    new Promise<void>((resolve, reject) =>
      widget.methods.get(summary ? 'update' : 'clear')({
        getObject: () => ({ ...summary }),
        resolve,
        rejectMessage: reject,
      })
    );
  const car = { vehicle: 'A', vehicleName: 'sample', mapImage: jpeg, canLocate: true };
  await publish(car);
  assert.match(updates[0].values.mapImage, /^memory:\/\/leap-map-/);
  assert.equal(updates[1].values.mapImage, '');
  assert.equal(files.size, 1);
  assert.equal(active.size, 0);
  const fresh = cache.get('updated');
  assert.ok(!JSON.stringify(Object.fromEntries(cache)).includes(jpeg));
  await publish({ ...car, layouts: { large: { fields: ['doors'] } } });
  assert.equal(cache.get('updated'), fresh, 'layout/map changes never refresh a direct grant');
  assert.notEqual(updates[0].values.mapImage, updates[2].values.mapImage);
  const { default: Ability } = ark('WidgetAbility', {
    '../plugins/LeapNative': native,
    '@kit.FormKit': { FormExtensionAbility: class {}, formInfo: { FormParam: { DIMENSION_KEY: 'size', IDENTITY_KEY: 'id' } } },
  });
  const ability = new Ability();
  ability.context = { config: { fontSizeScale: 1.3 } };
  for (const size of [2, '3', 4, undefined]) {
    const initial = decodeWidget(ability.onAddForm({ parameters: { size } }).snapshot);
    assert.equal(initial.dimension, Number(size ?? 3));
    assert.equal(initial.fontScale, 1.3);
    assert.equal(initial.vehicleName, 'sample');
    assert.deepEqual(Array.from(initial.fields), size === 4 ? ['doors'] : []);
  }
  for (const snapshot of ['', '{', '{"canLock":"false"}']) {
    const frame = decodeWidget(snapshot);
    assert.equal(frame.stale, true);
    assert.equal(frame.canLock, false);
    assert.equal(frame.directTarget, '');
  }
  const stored = cache.get('summary');
  cache.set('summary', '{');
  cache.set('layouts', '{');
  const blank = decodeWidget(ability.onAddForm({ parameters: { size: 4 } }).snapshot);
  assert.equal(blank.vehicleName, '');
  assert.equal(blank.canLocate, false);
  assert.equal(blank.stale, true);
  assert.equal(blank.directTarget, '');
  cache.set('summary', stored);
  for (const layouts of ['{', '{"large":{"fields":{}}}']) {
    cache.set('layouts', layouts);
    const recovered = decodeWidget(ability.onAddForm({ parameters: { size: 4 } }).snapshot);
    assert.equal(recovered.vehicleName, car.vehicleName);
    assert.deepEqual(Array.from(recovered.fields), ['doors', 'temperature']);
  }
  const expired = Date.now() - 910_000;
  cache.set('updated', expired);
  cache.set('direct-result-at', expired);
  cache.set('direct-result', JSON.stringify({ ...car, mapImage: undefined, directFeedback: 'done', colorScheme: 'light' }));
  for (const mode of ['system', 'dark', 'light']) {
    await publish({ ...car, colorScheme: mode });
    assert.equal(cache.get('updated'), expired);
    assert.equal(cache.get('direct-result-at'), expired);
    assert.equal(updates.at(-2).values.colorScheme, mode);
    assert.equal(updates.at(-2).values.stale, true);
  }
  await publish({ ...car, canLocate: false });
  assert.equal(updates.at(-2).values.mapImage, '');
  assert.equal(files.size, 0);
  await publish(car);
  await publish({ vehicle: 'B', canLocate: true });
  assert.equal(files.size, 0);
  await publish(car);
  await publish();
  assert.equal(files.size, 0);
  assert.equal(active.size, 0);
  assert.equal(cache.get('updated'), 0);
  // The extension added a different large widget while the main process
  // still has the old preferences in memory.
  Object.assign(modules['@kit.FormKit'].formProvider, {
    getPublishedRunningFormInfos: async () => [
      { formName: 'LeapMoreVehicle', formId: '201', dimension: 4 },
      { formName: 'Other', formId: '202', dimension: 4 },
    ],
  });
  const large = () => new Promise<any>((resolve) => widget.methods.get('hasLargeWidget')({ resolve }));
  assert.equal((await large()).active, true);
  await publish(car);
  assert.equal(updates.at(-1).id, '201');
  assert.equal(cache.get('widget-201'), 4);
  assert.equal(cache.has('widget-101'), false);
  Object.assign(modules['@kit.FormKit'].formProvider, { getPublishedRunningFormInfos: async () => [] });
  assert.equal((await large()).active, false);
  await publish();
  assert.equal(files.size, 0);
});

test('Harmony native suspension survives process replacement when secure storage is temporarily locked', async () => {
  const flags = new Map<string, boolean>();
  const prefs = {
    putSync: (k: string, v: boolean) => flags.set(k, v),
    getSync: (k: string, v: boolean) => flags.get(k) ?? v,
    hasSync: (k: string) => flags.has(k),
    deleteSync: (k: string) => flags.delete(k),
    flush: async () => {},
  };
  let locked = false;
  let protectedValue = JSON.stringify({ paused: false, secret: 'fixture' });
  class Vault {
    async get() {
      if (locked) throw Error('locked');
      return protectedValue;
    }
    async set(_: string, value: string) {
      if (locked) throw Error('locked');
      protectedValue = value;
    }
  }
  let host: any;
  const { VehicleKeys } = ark('VehicleBluetooth', {
    ...common,
    '@kit.ArkTS': { util: { ...util, Base64Helper: class {} } },
    '@kit.ArkData': { preferences: { getPreferencesSync: () => prefs } },
    './LeapNative': { Vault, observeVehicleKeys: () => {} },
    '../widget/WidgetDirect': { digest: () => {} },
    './KeyRadio': { KeyRadio: class {} },
    './KeyIssuer': { KeyIssuer: class {} },
    './KeyWorker': {
      createKeyDriver: (h: object) => {
        host = h;
        return { reconcile: async () => {} };
      },
    },
  });
  new VehicleKeys({});
  locked = true;
  await assert.rejects(host.save(JSON.stringify({ paused: true, secret: 'fixture' })));
  assert.deepEqual([...flags], [['suspended', true]]);
  locked = false;
  new VehicleKeys({});
  const active = 'vehicle-key-native-v1';
  assert.equal(JSON.parse(await host.read(active)).paused, true);
  assert.equal(JSON.parse(await host.read('leapmotor-session')).paused, false);
  await host.save(JSON.stringify({ paused: false, secret: 'new' }));
  assert.equal(flags.size, 0);
  assert.equal(JSON.parse(await host.read(active)).paused, false);
});

test('Harmony BLE scans only the vehicle service, selects its characteristic and drops stale callbacks after close', async () => {
  const service = '0000fffe-0000-1000-8000-00805f9b34fb';
  const uuid = '0000fff2-0000-1000-8000-00805f9b34fb';
  const listeners = new Map<string, Function>();
  const on = (k: string, f: Function) => listeners.set(k, f);
  const off = (k: string) => listeners.delete(k);
  const writes: number[][] = [];
  let scans = 0,
    subscriptions = 0,
    closed = 0,
    dropped = 0,
    disconnects = 0,
    indications = 0;
  const characteristic = {
    serviceUuid: service,
    characteristicUuid: uuid,
    properties: { notify: true, indicate: false, write: true, writeNoResponse: false },
    descriptors: [],
  };
  let services = [{ serviceUuid: service, characteristics: [characteristic] }];
  const client = {
    on,
    off,
    connect() {
      listeners.get('BLEConnectionStateChange')!({ state: 2 });
    },
    getServices: async () => services,
    setCharacteristicChangeNotification: async (c: object, active: boolean) => {
      assert.equal(c, characteristic);
      assert.ok(active);
      subscriptions++;
    },
    setCharacteristicChangeIndication: async () => {
      indications++;
    },
    writeCharacteristicValue: async (c: any, type: number) => {
      assert.equal(c.characteristicUuid, uuid);
      assert.equal(type, characteristic.properties.write ? 1 : 2);
      writes.push(Array.from(new Uint8Array(c.characteristicValue)));
    },
    disconnect() {
      disconnects++;
    },
    close() {
      closed++;
    },
  };
  const ble = {
    ScanDuty: { SCAN_MODE_BALANCED: 1 },
    GattWriteType: { WRITE: 1, WRITE_NO_RESPONSE: 2 },
    createBleScanner: () => ({
      on,
      off,
      startScan: async (filters: any[]) => {
        assert.equal(filters.length, 1);
        assert.equal(filters[0].serviceUuid, service);
        scans++;
      },
      stopScan: async () => {
        scans--;
      },
    }),
    createGattClientDevice: (id: string) => {
      assert.equal(id, 'opaque-id');
      return client;
    },
  };
  const constant = { ProfileConnectionState: { STATE_CONNECTED: 2, STATE_DISCONNECTED: 0 } };
  const { KeyRadio } = ark('KeyRadio', { '@kit.ConnectivityKit': { ble, constant } });
  const radio = new KeyRadio();
  let devices: any[] = [];
  await radio.scan('first', (found: any[]) => (devices = found));
  const scan = listeners.get('BLEDeviceFind')!;
  scan({
    scanResult: [
      { connectable: false, deviceId: 'off' },
      { deviceId: 'opaque-id', deviceName: 'Local', rssi: -65, serviceUuids: ['00000109-0000-1000-8000-00805f9b34fb'] },
    ],
  });
  assert.equal(devices.length, 1);
  assert.equal(devices[0].minor, 9);
  assert.equal(devices[0].signal, -65);
  await radio.stopScan('first');
  assert.equal(scans, 0);
  await radio.connect('first', devices[0].id, () => dropped++);
  const link = listeners.get('BLEConnectionStateChange')!;
  await radio.discover('first');
  const received: number[] = [];
  await radio.subscribe('first', (value: Uint8Array) => received.push(...value));
  assert.equal(subscriptions, 1);
  const change = listeners.get('BLECharacteristicChange')!;
  const event = { serviceUuid: service, characteristicUuid: uuid, characteristicValue: Uint8Array.of(3, 4).buffer };
  change({ ...event, characteristicUuid: 'other' });
  change(event);
  assert.deepEqual(received, [3, 4]);
  await radio.write('first', Uint8Array.of(1, 2));
  await assert.rejects(radio.write('first', new Uint8Array(21)));
  radio.close('first');
  scan({ scanResult: [{ deviceId: 'alien' }] });
  change(event);
  link({ state: 0 });
  assert.equal(devices[0].id, 'opaque-id');
  assert.deepEqual(received, [3, 4]);
  assert.equal(dropped, 0);
  assert.equal(listeners.size, 0);
  assert.equal(closed, 1);
  assert.equal(disconnects, 1);
  await radio.scan('next', () => {});
  await radio.stopScan('next');
  await radio.connect('next', 'opaque-id', () => dropped++);
  await assert.rejects(radio.write('first', Uint8Array.of(0)));
  services.push(services[0]);
  await assert.rejects(radio.discover('next'));
  services = services.slice(0, 1);
  characteristic.properties = { notify: false, indicate: true, write: false, writeNoResponse: true };
  await radio.discover('next');
  await radio.subscribe('next', () => {});
  await radio.write('next', Uint8Array.of(5));
  assert.deepEqual(writes, [[1, 2], [5]]);
  assert.equal(indications, 1);
  listeners.get('BLEConnectionStateChange')!({ state: 0 });
  assert.equal(dropped, 1);
  radio.close('next');
  assert.equal(closed, 2);
});
