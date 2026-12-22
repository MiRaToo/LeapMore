import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { before, test } from 'node:test';
import vm from 'node:vm';
import { buildQuickWorker } from '../scripts/quick-worker.mjs';

type Platform = 'ios' | 'android';
type Data = Record<string, unknown>;
type Options = {
  vehicle?: Data; state?: Data; receipt?: Data; status?: unknown;
  fail?: string; failAt?: string; dropAt?: string; rebindAt?: string; revokePinAt?: string;
  saved?: string; manual?: string; approve?: boolean; swapAction?: boolean; changePreset?: boolean;
};
const scripts = new Map<Platform, string>();
const platforms = ['ios', 'android'] as const;
before(async () => {
  for (const platform of platforms) scripts.set(platform, (await buildQuickWorker(false, platform))[0].output[0].code);
});

// The host is deliberately unable to return an upstream session or a service token.
async function press(platform: Platform, action: string, opts: Options = {}) {
  const profile = 'backend:instance%3Aone:phone', id = 'vehicle-2', vin = 'FIXTUREVIN0000002';
  const widget = action.startsWith('widget-'), preset = action === 'prepare';
  const target = JSON.stringify([profile, id, vin, ...(preset ? ['preset'] : [])]);
  const entry = { id: target, preset, ...(widget && { widgetAction: opts.swapAction ? 'widget-find' : action }),
    ...(preset && { definition: { id: 'preset', name: '冬日', temperature: 26, fan: 3, climate: true,
      climatePreset: 'warm', seat: 'none', steering: false, mirrors: false, destination: null } }) };
  const pinKey = (widget ? 'widget' : 'shortcut') + '-control:pin:' +
    createHash('sha256').update(JSON.stringify([profile, vin])).digest('hex');
  const car = { id, vin, model: 'C10', carType: 'C10', source: 'live', year: 2025, nickname: 'fixture',
    shared: false, boundOwner: true, shareExpiresAt: 0, commandRights: ['110', '120', '130', '170', '230', '360'],
    abilities: ['6', '12', '60'], abilitySource: 'abilities',
    grants: { control: true, location: false, mileage: false }, ...opts.vehicle };
  const reportedAt = Date.now() - 200;
  const state = { vehicleId: id, updatedAt: reportedAt, reportedAt, charging: 'unplugged', tirePressureKpa: [],
    freshness: 'fresh', controlAllowed: true, locationAllowed: false, mileageAllowed: false, isDriving: false,
    stationaryGear: true, gear: 0, parked: true, locked: action === 'widget-unlock',
    trunkOpen: action === 'widget-trunk-close', climateOn: action.endsWith('-off'), ...opts.state };
  const calls: { operation: string; params: Data }[] = [];
  const denied: string[] = [], reads: string[] = [];
  const finishes: { message: string; effect: string }[] = [];
  let saved = opts.saved ?? '654321', manualReads = 0;
  function send(raw: string) {
    const { operation, params } = JSON.parse(raw);
    calls.push({ operation, params });
    if (operation === opts.rebindAt) entry.id = JSON.stringify([profile, id, 'OTHER']);
    if (operation === opts.revokePinAt) saved = '';
    if (operation === opts.dropAt) return '';
    if (opts.fail && operation === (opts.failAt ?? 'control/submit'))
      return JSON.stringify({ error: { code: opts.fail, message: 'private-provider-message' } });
    if (operation === 'vehicles') return JSON.stringify({ result: [{ ...car, id: 'vehicle-1', vin: 'OTHER' }, car] });
    if (operation === 'state') return JSON.stringify({ result: state });
    if (operation === 'control/submit') {
      const ids: Record<string, number> = { lock: 110, find: 120, trunk: 130, climate: 170, window: 230, prepare: 360 };
      return JSON.stringify({ result: { msgId: params.request_id, vehicleId: id, vin, sentAt: Date.now(),
        before: state, commandId: ids[params.command.kind], regionalResult: false, ...opts.receipt } });
    }
    if (operation === 'control/status') return JSON.stringify({ result: opts.status ?? 'confirmed' });
    denied.push(operation);
    return '';
  }
  const host = {
    input: () => JSON.stringify(entry),
    vault: (key: string) => { reads.push(key); return key === pinKey && saved ? JSON.stringify(saved) : ''; },
    session: () => { denied.push('session'); return false; },
    credentials: () => { denied.push('credentials'); return ''; },
    http: () => { denied.push('http'); return ''; },
    backend: platform === 'ios' ? send : async (raw: string) => send(raw),
    enteredPin: () => { manualReads++; return opts.manual ?? ''; },
    finish: (message: string, effect: string) => finishes.push({ message, effect }),
  };
  const context = vm.createContext({ QuickHost: host, crypto, Uint8Array, Uint32Array, TextEncoder, URL, URLSearchParams, btoa, atob });
  vm.runInContext(scripts.get(platform)!, context);
  await context.LeapDirect.run(action, target);
  const first = finishes[0];
  if (/^(pin|confirm):[a-f0-9]{64}$/.test(first.message)) {
    assert.equal(calls.length, 0);
    assert.equal(manualReads, 0);
    if (opts.approve !== false) {
      if (opts.changePreset && entry.definition) entry.definition.temperature = 23;
      await context.LeapDirect.run(action, target, first.message);
    }
  }
  assert.deepEqual(denied, []);
  assert.ok(reads.every(key => key === pinKey));
  assert.doesNotMatch(JSON.stringify(finishes), /private-provider-message|fixture-device-token/);
  const writes = calls.filter(c => c.operation === 'control/submit');
  assert.ok(writes.length <= 1);
  for (const { operation, params } of calls) {
    assert.doesNotMatch(JSON.stringify(params), /device_token|accessToken|refreshToken|authorization|leapmotor-session/i);
    if (operation !== 'control/submit') assert.ok(!('pin' in params));
    if (operation === 'vehicles') assert.deepEqual(params, {});
    else assert.equal(params.vehicle_ref, id);
    if (operation === 'control/status') assert.deepEqual(params, { vehicle_ref: id, request_id: writes[0].params.request_id });
  }
  return { ...finishes.at(-1)!, first: first.message, calls, writes, reads, manualReads };
}

for (const platform of platforms) {
  test(platform + ' paired widgets scope the PIN and change state only for the selected car', async () => {
    for (const [action, kind, next] of [
      ['widget-lock', 'lock', 'widget-unlock'], ['widget-unlock', 'lock', 'widget-lock'],
      ['widget-climate-on', 'climate', 'widget-climate-off'], ['widget-climate-off', 'climate', 'widget-climate-on'],
      ['widget-trunk-open', 'trunk', 'widget-trunk-close'], ['widget-trunk-close', 'trunk', 'widget-trunk-open'],
      ['widget-find', 'find', ''],
    ]) {
      const result = await press(platform, action);
      assert.equal(result.message, '车辆已确认', action);
      assert.equal(result.effect ? JSON.parse(result.effect).next : '', next);
      assert.deepEqual(result.calls.map(c => c.operation), ['vehicles', 'state', 'control/submit', 'control/status']);
      const params = result.writes[0].params;
      assert.equal((params.command as Data).kind, kind);
      assert.equal(params.vin, 'FIXTUREVIN0000002');
      assert.match(String(params.request_id), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      assert.ok(Number(params.expires_at) > Date.now() && Number(params.expires_at) <= Date.now() + 30_000);
      assert.equal(params.pin, '654321');
      assert.equal(result.manualReads, 0);
    }
  });

  test(platform + ' paired shortcuts require approval and revalidate the saved or entered PIN', async () => {
    const saved = await press(platform, 'find', { approve: false });
    assert.match(saved.message, /^confirm:/);
    const manual = await press(platform, 'window-vent', { saved: '', manual: '17293' });
    assert.match(manual.first, /^pin:/);
    assert.equal(manual.manualReads, 1);
    assert.equal(manual.writes[0].params.pin, '17293');
    assert.equal((await press(platform, 'prepare')).message, '车辆已确认');
    assert.equal((await press(platform, 'prepare', { changePreset: true })).writes.length, 0);
    for (const manual of ['', '123', '1234567', '000x']) {
      assert.equal((await press(platform, 'find', { saved: '', manual })).calls.length, 0);
    }
    for (const action of ['find', 'widget-find']) {
      const rejected = await press(platform, action, { fail: 'pin_rejected' });
      assert.match(rejected.message, /密码已失效/);
      assert.equal(rejected.writes.length, 1);
      assert.equal(rejected.effect, '');
    }
    assert.equal((await press(platform, 'widget-lock', { saved: '', manual: '12345' })).calls.length, 0);
    assert.equal((await press(platform, 'widget-lock', { swapAction: true })).calls.length, 0);
  });

  test(platform + ' paired controls fail closed on missing rights, switched VIN, revocation and invalid state', async () => {
    for (const vehicle of [
      { commandRights: [] }, { commandRights: undefined }, { commandRights: ['120'] }, { vin: 'CHANGED' },
      { grants: { control: false, mileage: true, location: true } },
      { shared: true, boundOwner: false, shareExpiresAt: Date.now() - 1 },
      { shared: true, boundOwner: false, shareExpiresAt: undefined },
    ]) {
      const result = await press(platform, 'widget-lock', { vehicle });
      assert.equal(result.writes.length, 0, JSON.stringify(vehicle));
      assert.equal(result.effect, '');
    }
    for (const state of [
      { vehicleId: 'another' }, { vin: 'DIFFERENT' }, { controlAllowed: false }, { controlAllowed: undefined }, { controlAllowed: 'true' },
      { freshness: 'offline' }, { freshness: 'stale' }, { reportedAt: Date.now() - 1_810_000 },
      { reportedAt: Date.now() + 8_000 }, { reportedAt: null },
    ]) {
      const result = await press(platform, 'widget-lock', { state: { ...state, locked: true } });
      assert.equal(result.writes.length, 0, JSON.stringify(state));
      assert.equal(result.effect, '');
    }
    for (const phase of ['vehicles', 'state']) {
      for (const options of [{ rebindAt: phase }, { revokePinAt: phase }]) {
        const result = await press(platform, 'widget-climate-on', options);
        assert.equal(result.writes.length, 0);
        assert.equal(result.effect, '');
      }
    }
    const driving = { stationaryGear: false, isDriving: true, gear: 3, speedKmh: 40 };
    assert.equal((await press(platform, 'widget-find', { state: driving })).writes.length, 0);
    assert.equal((await press(platform, 'widget-find', { state: { speedKmh: 25 } })).writes.length, 0);
    assert.equal((await press(platform, 'widget-unlock', { state: driving })).writes.length, 1);
    const t03 = await press(platform, 'widget-lock', { vehicle: { model: 'T03', carType: 'T03' },
      state: { reportedAt: null, recordingFallbackAt: Date.now(), locked: true } });
    assert.equal(t03.message, '车辆已上锁');
    assert.equal(t03.writes.length, 0);
    const already = await press(platform, 'widget-lock', { state: { locked: true } });
    assert.equal(already.message, '车辆已上锁');
    assert.equal(already.writes.length, 0);
    assert.equal(JSON.parse(already.effect).next, 'widget-unlock');
  });

  test(platform + ' stale, crossed or replayed receipts never change the widget or repeat the command', async () => {
    const first = await press(platform, 'widget-lock');
    const old = first.writes[0].params.request_id;
    for (const receipt of [
      { msgId: old }, { msgId: '' }, { vin: 'OTHER' }, { vehicleId: 'vehicle-1' }, { commandId: 120 },
      { sentAt: Date.now() - 100_000 }, { sentAt: Date.now() + 65_000 }, { sentAt: 1.5 },
      { before: { vehicleId: 'different' } },
    ]) {
      const result = await press(platform, 'widget-lock', { receipt });
      assert.equal(result.writes.length, 1);
      assert.notEqual(result.writes[0].params.request_id, old);
      assert.equal(result.effect, '');
      assert.match(result.message, /发送结果未知/);
      assert.equal(result.calls.some(call => call.operation === 'control/status'), false);
    }
    for (const status of ['failed', 'pending', 'unknown', { msgId: old, status: 'confirmed' }]) {
      const result = await press(platform, 'widget-trunk-open', { status });
      assert.equal(result.effect, '');
      assert.equal(result.writes.length, 1);
      assert.match(result.message, status === 'failed' ? /失败/ : /等待车辆确认/);
    }
    for (const phase of ['control/submit', 'control/status']) {
      for (const option of [{ rebindAt: phase }, { revokePinAt: phase }, { dropAt: phase }]) {
        const result = await press(platform, 'widget-lock', option);
        assert.equal(result.writes.length, 1);
        assert.equal(result.effect, '');
        assert.notEqual(result.message, '车辆已确认');
      }
    }
  });

  test(platform + ' paired errors remain local and never echo PINs or provider details', async () => {
    for (const [code, match] of [
      ['ha_auth', /Home Assistant/], ['upstream_auth', /后端重新登录/], ['unauthorized', /重新配对/],
      ['studio_auth', /检查魔搭令牌/], ['history_only', /只允许同步记录/], ['invalid_response', /发送结果未知/],
      ['forbidden', /未授权/], ['vehicle_unavailable', /不可用/], ['rate_limited', /频繁/],
      ['pin_locked', /密码已锁定/], ['pin_unset', /设置车辆操作密码/], ['pin_rejected', /密码错误/],
      ['delivery_unknown', /发送结果未知/], ['__proto__', /发送结果未知/],
    ] as const) {
      const result = await press(platform, 'lock-only', { saved: '', manual: '193812', fail: code });
      assert.match(result.message, match);
      assert.doesNotMatch(result.message, /193812|private-provider-message/);
      assert.equal(result.effect, '');
      assert.equal(result.writes.length, 1);
    }
    const revoked = await press(platform, 'widget-find', { fail: 'unauthorized', failAt: 'vehicles' });
    assert.match(revoked.message, /重新配对/);
    assert.equal(revoked.writes.length, 0);
    const gateway = await press(platform, 'widget-find', { fail: 'studio_auth', failAt: 'vehicles' });
    assert.match(gateway.message, /魔搭令牌/);
    assert.doesNotMatch(gateway.message, /重新配对|private-provider-message/);
    assert.equal(gateway.writes.length, 0);
    const malformed = await press(platform, 'widget-find', { fail: 'invalid_response', failAt: 'state' });
    assert.match(malformed.message, /数据不完整/);
    assert.equal(malformed.writes.length, 0);
  });
}
