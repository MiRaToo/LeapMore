import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Vehicle } from '../src/data/types.ts';
import { backendBluetoothIssue, directBluetoothAccount, keyRequestPurpose, phoneRadioMessage, requestHelp } from '../src/features/vehicle/backendBluetooth.ts';

const vehicle: Vehicle = { id: 'vehicle-1', vin: 'TEST0000000000000', nickname: '', model: 'C10', year: 2026,
  source: 'live', boundOwner: false, shared: true, shareExpiresAt: 0, commandRights: ['110'] };

test('changing the source prevents a stale backend or history profile from acquiring a direct key identity', () => {
  assert.equal(directBluetoothAccount('cloud', 'cloud:driver'), 'driver');
  for (const mode of ['backend', 'ha', 'demo', null]) {
    assert.equal(directBluetoothAccount(mode, 'cloud:driver'), '');
    assert.equal(directBluetoothAccount(mode, 'backend:instance:driver'), '');
  }
  for (const scope of ['backend:instance:driver', 'driver', 'cloud:', 'cloud:backend:driver']) {
    assert.equal(directBluetoothAccount('cloud', scope), '');
  }
});

test('a missing vehicle, crossed vehicle, revoked doors or expired grant blocks backend access before the request', async () => {
  let reads = 0;
  const provider = { async bluetoothStatus() { reads++; } };
  const check = (row?: Vehicle) => backendBluetoothIssue(provider, row, vehicle.id, new AbortController().signal);
  assert.match(await check(), /授权范围/);
  assert.match(await check({ ...vehicle, id: 'vehicle-2' }), /授权范围/);
  assert.match(await check({ ...vehicle, commandRights: ['170'] }), /车门/);
  assert.match(await check({ ...vehicle, shareExpiresAt: Date.now() - 100 }), /到期/);
  assert.match(await check({ ...vehicle, shareExpiresAt: undefined }), /有效期/);
  assert.match(await check({ ...vehicle, boundOwner: true }), /未授权/);
  assert.equal(reads, 0);
});

test('capability status cannot enroll a phone or surface a provider payload', async () => {
  const signal = new AbortController().signal;
  const check = (reply: unknown) => backendBluetoothIssue({
    async bluetoothStatus(ref, received) {
      assert.equal(ref, vehicle.id);
      assert.equal(received, signal);
      return reply;
    },
  }, vehicle, vehicle.id, signal);
  assert.equal(await check({ enrollment: 'unsupported', reason: 'fixture-private' }), '当前后端暂不支持为这部手机开通蓝牙钥匙。');
  assert.equal(await check({ enrollment: 'available', reason: 'fixture-private', deviceId: 'phone', account: 'driver' }),
    '尚无法验证零跑对这部手机的蓝牙钥匙授权，暂不能开通。');
  for (const malformed of [null, 'available', { enrollment: true }, { accountScope: 'backend:instance:phone' }]) {
    assert.match(await check(malformed), /无法核实/);
  }
});

test('temporary failures, permission loss and provider expiry have distinct safe explanations', async () => {
  for (const [code, description] of [
    ['unavailable', /网络/], ['forbidden', /未授权/], ['unauthorized', /重新配对/], ['ha_auth', /Home Assistant/],
    ['upstream_auth', /重新授权零跑/], ['vehicle_unavailable', /授权范围/], ['unsupported', /暂不支持/], ['rate_limited', /频繁/],
  ] as const) {
    const text = await backendBluetoothIssue({ async bluetoothStatus() { throw { code, message: 'fixture-private' }; } },
      vehicle, vehicle.id, new AbortController().signal);
    assert.match(text, description);
    assert.doesNotMatch(text, /fixture-private/);
  }
});

test('current door visibility explains the limit without enabling a phone key', async () => {
  const access = { historyOnly:false, media:false, bluetoothStatus:true };
  const row = { ...vehicle, backendAccess:access, grants:{control:true,mileage:false,location:false} };
  let reads = 0;
  const inspect = (v: Vehicle, door_access: string) => backendBluetoothIssue({ async bluetoothStatus() {
    reads++;
    return { enrollment:'unsupported', continuation:'unsupported', door_access };
  } }, v, v.id, new AbortController().signal);
  assert.match(await inspect({...row,backendAccess:{...access,bluetoothStatus:false}},'allowed'), /未授权查询/);
  assert.match(await inspect({...row,backendAccess:{...access,historyOnly:true}},'allowed'), /仅用于记录同步/);
  assert.match(await inspect({...row,commandRights:[],shareExpiresAt:1},'allowed'), /到期/);
  assert.equal(reads,0);
  assert.match(await inspect({...row,commandRights:[]},'not_paired'), /未获后端车控权限/);
  assert.match(await inspect({...row,commandRights:[]},'not_granted'), /未授予本车门锁权限/);
  assert.match(await inspect({...row,commandRights:[]},'allowed'), /没有车门/);
  assert.match(await inspect(row,'allowed'), /暂不支持.*续用/);
  assert.match(await inspect(row,'provider-private'), /暂不支持/);
  assert.equal(reads,5);
});

test('Key status explains the missing grant or phone binding without accepting provider instructions', async () => {
  const car = { ...vehicle, carType: 'C10', grants: { control: true, mileage: true, location: false },
    backendAccess: { historyOnly: false, bluetoothStatus: true, media: false } };
  const signal = new AbortController().signal;
  let reads = 0;
  const check = async (reason: unknown, door = 'allowed') => {
    const result = await backendBluetoothIssue({ async bluetoothStatus() {
      reads++;
      return { enrollment: 'unsupported', continuation: 'unsupported', door_access: door, reason, detail: 'fixture-private' };
    } }, car, car.id, signal, true);
    assert.equal(typeof result, 'string');
    const text = String(result);
    assert.doesNotMatch(text, /fixture-private|登录零跑|已开通|已连接|已通过车辆/);
    return text;
  };
  const scope = await check('pairing_scope_required');
  assert.match(scope, /本机已获远程门锁权限/);
  assert.match(scope, /同时勾选「车控」「蓝牙资格查询」和「蓝牙钥匙授权」.*新配对码.*重新配对/);
  assert.match(await check('pairing_scope_required', 'not_paired'), /未获后端车控权限.*蓝牙钥匙授权/);
  assert.match(await check('phone_binding_required'), /新版 LeapMore.*新配对码.*原手机重新配对/);
  assert.match(await check('phone_already_bound'), /原手机.*续用.*换机/);
  assert.match(await check('account_unavailable'), /后端.*本车.*零跑授权/);
  assert.match(await check('model_unsupported'), /当前后端不支持.*检查后端版本/);
  for (const reason of ['device_binding_unverified', 'fixture-private', { code: 'pairing_scope_required' }]) {
    assert.match(await check(reason), /暂不支持.*续用/);
  }
  assert.equal(reads, 9);
});

test('a key offer only shows the matching explicit action, never a replacement for a paused or pending key', () => {
  const offer = { grantId: '12345678-1234-4123-8123-123456789abc', validUntil: Date.now() + 60_000,
    enroll: true, continue: true };
  const empty = { enabled: false, paused: false };
  const paused = { ...empty, paused: true };
  assert.equal(keyRequestPurpose(offer, 'none', empty), 'enroll');
  assert.equal(keyRequestPurpose(offer, 'paused', paused), 'continue');
  const resumable = { ...paused, resumePending: true };
  assert.equal(keyRequestPurpose(offer, 'pending', resumable), 'continue');
  assert.equal(keyRequestPurpose(offer, 'paused', resumable), undefined);
  assert.equal(keyRequestPurpose(offer, 'none', { ...empty, resumePending: true }), undefined);
  assert.equal(keyRequestPurpose({ ...offer, continue: false }, 'pending', resumable), undefined);
  assert.equal(keyRequestPurpose({ ...offer, continue: false }, 'paused', paused), undefined);
  assert.equal(keyRequestPurpose({ ...offer, enroll: false }, 'none', empty), undefined);
  assert.equal(keyRequestPurpose({ ...offer, validUntil: Date.now() - 1 }, 'none', empty), undefined);
  assert.equal(keyRequestPurpose(undefined, 'none', empty), undefined);
  assert.equal(keyRequestPurpose(offer, 'none', null), undefined);
  assert.equal(keyRequestPurpose(offer, 'none', paused), undefined);
  assert.equal(keyRequestPurpose(offer, 'paused', empty), undefined);
  for (const status of ['unknown', 'pending', undefined] as const) {
    assert.equal(keyRequestPurpose(offer, status, paused), undefined);
    assert.equal(keyRequestPurpose(offer, status, empty), undefined);
  }
  for (const conflict of [{ pending: true }, { enabled: true }]) {
    assert.equal(keyRequestPurpose(offer, 'none', { ...empty, ...conflict }), undefined);
    assert.equal(keyRequestPurpose(offer, 'paused', { ...paused, ...conflict }), undefined);
  }
  assert.match(requestHelp.enroll.status, /已配对后端.*联网获取钥匙.*无需靠近车辆/);
  assert.match(requestHelp.enroll.confirm, /不确定.*其他设备.*其他解锁方式/);
  assert.match(requestHelp.continue.confirm, /原手机.*不重新签发.*保留原记录/);
  for (const message of Object.values(requestHelp).flatMap(item => Object.values(item))) {
    assert.doesNotMatch(message, /已开通|已连接|登录零跑|已通过车辆/);
  }
});

test('Android points users to the exact key options on the paired service, even when status was not granted', async () => {
  const access = { media: false, historyOnly: false, bluetoothStatus: true };
  const car = { ...vehicle, carType: 'C10', backendAccess: access };
  const signal = new AbortController().signal;
  let reads = 0;
  const provider = { async bluetoothStatus() {
    reads++;
    return { enrollment: 'unsupported', continuation: 'unsupported', reason: 'pairing_scope_required', door_access: 'allowed' };
  } };
  for (const kind of ['ha', 'server'] as const) {
    const options = kind === 'ha' ? '「远程控制」「仅查看蓝牙开通状态」' : '「远程控车」「检查蓝牙绑定资格」';
    for (const bluetoothStatus of [true, false]) {
      const row = { ...car, backendAccess: { ...access, bluetoothStatus } };
      const message = await backendBluetoothIssue(provider, row, car.id, signal, false, kind);
      assert.equal(typeof message, 'string');
      assert.ok(String(message).includes(options + (kind === 'ha' ? '和「蓝牙钥匙授权」' : '和「允许申请蓝牙钥匙」')));
      assert.match(String(message), /新配对码.*重新配对/);
    }
  }
  assert.equal(reads, 2);
});

test('an expired share or a cancelled phone request wins over late capability status', async () => {
  const changed = { ...vehicle };
  const controller = new AbortController();
  assert.match(await backendBluetoothIssue({ async bluetoothStatus() {
    changed.shareExpiresAt = Date.now() - 1;
    return { enrollment: 'available' };
  } }, changed, changed.id, controller.signal), /到期/);
  await assert.rejects(backendBluetoothIssue({ async bluetoothStatus() {
    controller.abort();
    return { enrollment: 'available' };
  } }, vehicle, vehicle.id, controller.signal), { name: 'AbortError' });
  await assert.rejects(backendBluetoothIssue(null, vehicle, vehicle.id, controller.signal), { name: 'AbortError' });
});

test('a phone check distinguishes permission and hardware state without claiming vehicle access', () => {
  assert.match(phoneRadioMessage(), /无法读取/);
  assert.match(phoneRadioMessage({ state: 'ready' }), /无法读取/);
  assert.match(phoneRadioMessage({ state: 'off', permission: 'granted' }), /蓝牙已关闭/);
  assert.match(phoneRadioMessage({ state: 'unsupported' }), /低功耗/);
  assert.match(phoneRadioMessage({ state: 'unauthorized', permissionKind: 'nearby' }), /附近的设备/);
  assert.match(phoneRadioMessage({ state: 'ready', permissionKind: 'location', permission: 'settings' }), /定位权限/);
  assert.match(phoneRadioMessage({ state: 'unauthorized', permission: 'requestable' }), /尚无蓝牙权限/);
  assert.match(phoneRadioMessage({ state: 'ready', permission: 'granted', locationEnabled: false }), /定位服务/);
  assert.equal(phoneRadioMessage({ state: 'ready', permission: 'granted' }), '蓝牙已开启，LeapMore 已有蓝牙权限。');
});
