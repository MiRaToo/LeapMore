import assert from 'node:assert/strict';
import * as modules from 'node:module';
import test, { afterEach, beforeEach } from 'node:test';
import { deviceControlOf, displayedDeviceControl, needsDeviceAccess } from '../src/data/backend/deviceAccess.ts';
import { restrictVehicle, type BackendState } from '../src/data/backend/protocol.ts';
import { clearBackend, loadBackend, rememberBackendVehicles, saveBackend, type BackendConnection } from '../src/data/ha/backend.ts';
import type { Vehicle } from '../src/data/types.ts';
import { controlAccessSummary, vehicleAccessRows } from '../src/features/account/vehicleAccess.ts';

// Node's type stripper needs .ts suffixes and cannot load the unrelated direct SDK.
// Only replace its two media exceptions. Exercise the real backend client and adapter.
const src = new URL('../src/', import.meta.url).href;
const resolve: NonNullable<Parameters<typeof modules.registerHooks>[0]['resolve']> = function resolve(specifier, context, next) {
  if (context.parentURL === src + 'data/backend/client.ts' && specifier === '../cloud/LiveClient') {
    return next('data:text/javascript,export class CarModelNotProvided extends Error{}export class CarPictureOnly extends Error{}', context);
  }
  const local = context.parentURL?.startsWith(src) && specifier.startsWith('.') && !specifier.endsWith('.ts');
  return next(local ? specifier + '.ts' : specifier, context);
};
const hooks = modules.registerHooks?.({ resolve });
// Node 22.12–22.14 have only the asynchronous hook API. Each test file runs in its own process.
if (!hooks) modules.register('data:text/javascript,' + encodeURIComponent('const src=' + JSON.stringify(src) +
  '; export ' + resolve.toString()), import.meta.url);
const { BackendVehicleClient } = await import('../src/data/backend/client.ts');
hooks?.deregister();

const car = (control: boolean, id = 'two'): Vehicle => ({
  id, vin: 'TEST-' + id, nickname: '合成车', model: 'C10', year: 2026, source: 'live',
  grants: { control, location: false, mileage: true },
  backendAccess: { control, media: false, bluetoothStatus: false, historyOnly: false },
});
const connection: BackendConnection = {
  kind: 'server', url: 'https://fixture.invalid', instanceId: 'test', deviceId: 'mobile',
  accountScope: 'backend:test:mobile', token: 'synthetic-device-'.repeat(2), vehicles: [car(true, 'one'), car(true)],
};
const selected = connection.vehicles[1];
const signal = () => new AbortController().signal;
const request = (client: InstanceType<typeof BackendVehicleClient>) => client.getDeviceControl(selected.id, selected.vin, signal());
const result = (value: unknown) => Response.json({ result: value });
const fault = (code: string, status: number) => Response.json({ error: { code } }, { status });
function delayedResponse() {
  let resolve!: (reply: Response) => void;
  const promise = new Promise<Response>(resume => { resolve = resume; });
  return { promise, resolve };
}
const originalFetch = globalThis.fetch;
const calls: Array<[string, unknown]> = [];
let reply: (op: string) => Response | Promise<Response>;
beforeEach(() => {
  calls.length = 0;
  reply = () => { throw Error('unexpected request'); };
  globalThis.fetch = async (url, options) => {
    const op = String(url).slice((connection.url + '/api/v1/').length);
    calls.push([op, JSON.parse(String(options?.body))]);
    return reply(op);
  };
});
afterEach(async () => { globalThis.fetch = originalFetch; await clearBackend(); });

test('cold start reads the selected device permission despite an upstream list failure, without sending any VIN', async () => {
  await saveBackend(connection);
  const cached = (await loadBackend())!;
  const issues: string[] = [];
  const client = new BackendVehicleClient(cached, code => issues.push(code));
  assert.equal(needsDeviceAccess(true, '/vehicle-access', cached.vehicles[1]), true);
  reply = op => op === 'vehicles' ? fault('upstream_unavailable', 503) : result({ vehicleId: selected.id, control: false });
  await assert.rejects(client.getVehicles(), { code: 'upstream_unavailable', message: '零跑云服务暂不可用，请稍后重试。' });
  assert.equal(await request(client), false);
  assert.deepEqual(calls, [['vehicles', {}], ['devices/access', { vehicle_ref: selected.id }]]);
  assert.deepEqual(issues, []);
  const reduced = cached.vehicles.map(v => client.deviceControl.restrict(v));
  assert.equal(reduced[0].grants?.control, true);
  assert.deepEqual(reduced[1].grants, car(false).grants);
  assert.equal(selected.grants?.control, true);
  await rememberBackendVehicles(cached, reduced);
  const nextBoot = new BackendVehicleClient((await loadBackend())!);
  await assert.rejects(nextBoot.verifyOperationPin(selected.id, selected.vin, '', signal()), /未授权/);
  assert.equal(calls.length, 2);
});

test('direct, history-only, expired, mismatched and missing vehicles do not issue an administrator lookup', async () => {
  const records = { ...car(false), backendAccess: { media: false, bluetoothStatus: false, historyOnly: true } };
  const expired = { ...selected, shared: true, shareExpiresAt: 1 };
  assert.equal(needsDeviceAccess(false, '/vehicle-access', selected), false);
  assert.equal(needsDeviceAccess(true, '/vehicles', selected), false);
  for (const v of [records, expired, undefined]) assert.equal(needsDeviceAccess(true, '/vehicle-access', v), false);
  for (const vehicles of [[records], [expired], [{ ...selected, vin: 'OTHER' }], []]) {
    await assert.rejects(request(new BackendVehicleClient({ ...connection, vehicles })));
  }
  assert.deepEqual(calls, []);
});

test('denial beats an older list and live state, permission alone never enables a control', async () => {
  const client = new BackendVehicleClient(connection);
  const pending = delayedResponse();
  reply = op => op === 'vehicles' ? pending.promise : result({ vehicleId: selected.id, control: false });
  const list = client.getVehicles();
  assert.equal(await request(client), false);
  pending.resolve(result([selected]));
  assert.equal((await list)[0].grants?.control, false);
  assert.equal(client.deviceControl.status(selected), false);
  reply = () => result({ vehicleId: selected.id, control: true });
  assert.equal(await request(client), true);
  assert.equal(client.deviceControl.restrict(selected).grants?.control, false);
  const blockedByCloud = { ...car(false), backendAccess: selected.backendAccess };
  reply = () => result([blockedByCloud]);
  assert.equal((await client.getVehicles())[0].grants?.control, false);
  reply = () => result([selected]);
  const restored = (await client.getVehicles())[0];
  assert.equal(restored.grants?.control, true);
  assert.equal(restrictVehicle(restored, { vehicleId: selected.id, controlAllowed: false } as BackendState).grants?.control, false);
  reply = () => result([car(false)]);
  assert.equal((await client.getVehicles())[0].grants?.control, false);
  assert.equal(client.deviceControl.status(selected), false);
});

test('old backends fall back without revocation, explicit denial and removed devices keep their separate meanings', async () => {
  const issues: string[] = [];
  const client = new BackendVehicleClient(connection, code => issues.push(code));
  for (const response of [new Response('not found', { status: 404 }), fault('not_found', 404),
    fault('unsupported', 400), fault('unknown_command', 400)]) {
    reply = () => response;
    assert.equal(await request(client), null);
    assert.equal(client.deviceControl.restrict(selected).grants?.control, true);
  }
  reply = () => fault('unavailable', 403);
  await assert.rejects(request(client), { code: 'forbidden' });
  assert.equal(client.deviceControl.restrict(selected).grants?.control, false);
  assert.deepEqual(issues, []);
  for (const [status, code] of [[401, 'unauthorized'], [403, 'unauthorized'], [404, 'vehicle_unavailable']] as const) {
    reply = () => fault(code, status);
    await assert.rejects(request(client), { code });
  }
  assert.deepEqual(issues, ['unauthorized', 'unauthorized', 'vehicle_unavailable']);
});

test('malformed and cross-car replies have no effect on either car', async () => {
  const client = new BackendVehicleClient(connection);
  for (const bad of [{ vehicleId: 'one', control: false }, { vehicleId: selected.id, control: 'true' }, {}, null]) {
    assert.equal(deviceControlOf(bad, selected.id), undefined);
    reply = () => result(bad);
    await assert.rejects(request(client), { kind: 'response' });
    assert.equal(client.deviceControl.status(selected), undefined);
  }
});

test('non-cooperative transports stop blocking the UI at 4s and 9s and late replies cannot overwrite a retry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const client = new BackendVehicleClient(connection);
  const lateAdmin = delayedResponse(), lateList = delayedResponse();
  reply = op => op === 'vehicles' ? lateList.promise : lateAdmin.promise;
  const admin = assert.rejects(request(client), { kind: 'timeout' });
  const list = assert.rejects(client.getVehicles(), { kind: 'timeout' });
  t.mock.timers.tick(4000);
  await admin;
  t.mock.timers.tick(5000);
  await list;
  assert.equal(calls.length, 2);
  reply = () => result({ vehicleId: selected.id, control: false });
  assert.equal(await request(client), false);
  lateAdmin.resolve(result({ vehicleId: selected.id, control: true }));
  lateList.resolve(result([]));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(client.deviceControl.status(selected), false);
  assert.equal(client.deviceControl.restrict(selected).grants?.control, false);
  await assert.rejects(client.verifyOperationPin(selected.id, selected.vin, '', signal()), /未授权/);
  assert.equal(calls.length, 3);
});

test('a slow admin read may use a current list for display, never an old grant or an inferred permission', () => {
  assert.equal(displayedDeviceControl(undefined, undefined, true, car(true)), true);
  assert.equal(displayedDeviceControl(true, true, true, car(false)), false);
  assert.equal(displayedDeviceControl(false, false, true, car(true)), false);
  assert.equal(displayedDeviceControl(true, true, true, undefined), undefined);
  assert.equal(displayedDeviceControl(undefined, null, false, car(true)), undefined);
  assert.equal(displayedDeviceControl(false, true, false, car(true)), false);
  assert.equal(displayedDeviceControl(undefined, undefined, true, { ...car(true), backendAccess: undefined }), undefined);
  assert.equal(displayedDeviceControl(true, true, true, { ...car(true), backendAccess: {
    control: true, media: false, bluetoothStatus: false, historyOnly: true } }), undefined);
});

test('the page distinguishes administrator settings, effective permissions and stale vehicle data', () => {
  const normal = { deviceChecking: false, forbidden: false, listFailed: false, listPending: false, upstreamFailed: false,
    upstreamDenied: false, control: true, stale: false, offline: false };
  const failed = { ...normal, listFailed: true, upstreamFailed: true };
  const allowed = controlAccessSummary({ ...failed, device: true });
  assert.equal(allowed.title, '后端已允许本机控车');
  assert.match(allowed.notice, /零跑云.*暂停/);
  const denied = controlAccessSummary({ ...failed, control: false, device: false });
  assert.equal(denied.title, '后端未允许本机控车');
  const status = (full: boolean, control: boolean, checking: boolean) =>
    vehicleAccessRows(full, car(control), key => key === 'control' && control, true, checking).find(r => r.key === 'control')!.status;
  assert.equal(status(true, true, allowed.checking), '待核实');
  assert.equal(status(true, false, denied.checking), '未授权');
  assert.equal(status(false, true, true), '已授权');
  assert.equal(controlAccessSummary({ ...normal, device: null }).title, '');
  assert.match(controlAccessSummary({ ...failed, deviceReadFailed: true }).title, /暂时未读到本机控车授权/);
  assert.match(controlAccessSummary({ ...normal, device: true, stale: true }).notice, /发送前自动查询车况/);
  assert.match(controlAccessSummary({ ...normal, device: true, control: false }).notice, /尚未核实/);
  assert.match(controlAccessSummary({ ...normal, device: true, listPending: true }).notice, /正在核实/);
  assert.match(controlAccessSummary({ ...normal, forbidden: true, control: false }).notice, /未获本机权限查询许可/);
  assert.equal(controlAccessSummary({ ...normal, device: true, control: false, upstreamDenied: true }).upstreamDenied, true);
});

type Client = InstanceType<typeof BackendVehicleClient>;
type Action = Parameters<Client['sendCommand']>[1];
function commandFixture(t: import('node:test').TestContext) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const storage = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value),
  } });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  const client = new BackendVehicleClient({ ...connection, vehicles: [
    connection.vehicles[0], { ...selected, commandRights: ['110', '170', '190', '480', '192', '193', '230', '301'] },
  ] });
  const sentAt = Date.now() - 1_000;
  const before: BackendState = { vehicleId: selected.id, reportedAt: sentAt - 10_000, updatedAt: sentAt - 10_000,
    freshness: 'fresh', controlAllowed: true, locationAllowed: false, mileageAllowed: true, locked: true,
    climateOn: false, healthCharging: false, charging: 'charging', chargeConnectorLocked: true,
    tirePressureKpa: [], windowOpen: false, sunshadeOpen: null, trunkOpen: null, fuelPercent: null,
    fuelRangeKm: null, insideTempC: null, outsideTempC: null, isDriving: false, soc: 80, rangeKm: 200 };
  const frame = (patch: Partial<BackendState>) => ({ ...before, reportedAt: sentAt + 500, updatedAt: sentAt + 500, ...patch });
  const submit = (command: Action, commandId: number | null, extra = {}) => {
    reply = op => {
      assert.equal(op, 'control/submit');
      return result({ vehicleId: selected.id, vin: selected.vin, before, commandId, sentAt,
        msgId: (calls.at(-1)![1] as { request_id: string }).request_id, ...extra });
    };
    return client.sendCommand(selected.id, command, '0000', signal(), () => {}, undefined, selected.vin);
  };
  const recover = async () => {
    const start = calls.length;
    reply = op => { assert.equal(op, 'control/status'); return result('pending'); };
    await client.recoverCommands(selected.id);
    return calls.slice(start).map(([, body]) => (body as { request_id: string }).request_id);
  };
  return { client, before, frame, submit, recover, sentAt };
}

test('accepted controls with a matching report do not start a second status loop on resume', async t => {
  const { client, frame, submit, recover } = commandFixture(t);
  const actions: [Action, number | null, Partial<BackendState>][] = [
    [{ kind: 'lock', locked: false }, 110, { locked: false }],
    [{ kind: 'window', position: 'half' }, 230, { windowOpen: true, windowPercent: [50, 50, 50, 50] }],
    [{ kind: 'climate', on: true, mode: 'auto', fan: 2, temp: 24 }, 170, { climateOn: true, climateTempC: 24 }],
    [{ kind: 'charge', health: true }, null, { healthCharging: true }],
    [{ kind: 'seat', position: 'rearLeft', feature: 'seat', level: 2 }, 301, { seatLevels: { rearLeft: { heat: 2 } } }],
    [{ kind: 'stopCharge' }, 193, { charging: 'done', chargeStatusCode: 2 }],
    [{ kind: 'unlockChargeConnector' }, 192, { chargeConnectorLocked: false }],
  ];
  for (const [action, code, patch] of actions) {
    const receipt = await submit(action, code);
    assert.deepEqual(await recover(), [], 'active feedback owns this request');
    assert.equal(await client.queryCommand(receipt), 'pending');
    client.finishCommand(receipt, frame(patch));
    assert.deepEqual(await recover(), [], action.kind);
  }
  assert.equal(calls.filter(([op]) => op === 'control/submit').length, actions.length);
});

test('partial, old, stale, denied, wrong-car and wrong-command reports remain recoverable', async t => {
  const { client, before, sentAt, frame, submit, recover } = commandFixture(t);
  const action = { kind: 'window', position: 'half' } as const;
  const good = frame({ windowOpen: true, windowPercent: [50, 50, 50, 50] });
  const keep = [];
  for (const patch of [{ windowPercent: [50, 45, null, 50] }, { reportedAt: before.reportedAt },
    { reportedAt: sentAt - 1 }, { freshness: 'stale' as const }, { controlAllowed: false }, { vehicleId: 'one' }]) {
    const receipt = await submit(action, 230);
    client.finishCommand(receipt, { ...good, ...patch });
    keep.push(receipt.msgId);
  }
  const mismatch = await submit(action, 110);
  client.finishCommand(mismatch, good);
  const earlier = await submit(action, 230);
  const later = await submit(action, 230);
  client.finishCommand({ ...earlier, msgId: later.msgId! }, good);
  client.finishCommand({ ...later, userId: 'another-account' }, good);
  client.finishCommand(earlier, good);
  client.finishCommand(later); // cancelled or unconfirmed
  client.finishCommand(later, good); // late response
  assert.deepEqual(await recover(), [...keep, mismatch.msgId, later.msgId]);
});

test('schedule readback only settles the matched plan and preserves lost deliveries', async t => {
  const { client, submit, recover } = commandFixture(t);
  const charge = { kind: 'charge', plan: { limit: 90 } } as const;
  const matched = await submit(charge, 190, { planPatch: charge.plan });
  client.finishCommand(matched, 'matched-plan');
  const preheat = { enabled: true, start: '09:30', days: [2] };
  const preset = await submit({ kind: 'preheat', edit: preheat }, 161, { preheatTarget: { id: 'p1', ...preheat } });
  client.finishCommand(preset, 'matched-plan');
  const previous = { set_id: 's1', start_time: '10:00', days: [1], enable: true, datacontent: {} };
  const schedule = await submit({ kind: 'prepareSchedule', edit: { action: 'delete', previous } }, 361,
    { preparationTarget: { id: previous.set_id, target: null } });
  client.finishCommand(schedule, 'matched-plan');
  const partial = await submit(charge, 190, { planPatch: charge.plan });
  client.finishCommand(partial);
  const wrong = await submit({ kind: 'lock', locked: false }, 110);
  client.finishCommand(wrong, 'matched-plan');
  for (const code of ['pin_rejected', 'delivery_unknown']) {
    reply = () => fault(code, 400);
    await assert.rejects(client.sendCommand(selected.id, { kind: 'find' }, '0000', signal(), () => {}));
  }
  const lost = (calls.at(-1)![1] as { request_id: string }).request_id;
  assert.deepEqual(await recover(), [partial.msgId, wrong.msgId, lost]);
});

test('an older delayed recovery cannot re-query or announce success over a live operation', async t => {
  const { client, frame, submit, recover } = commandFixture(t);
  const prior = await submit({ kind: 'find' }, 120);
  client.finishCommand(prior);
  const current = await submit({ kind: 'lock', locked: false }, 110);
  const delayed = delayedResponse();
  const start = calls.length;
  reply = () => delayed.promise;
  const resume = client.recoverCommands(selected.id);
  assert.equal(calls.length, start + 1);
  client.finishCommand(current, frame({ locked: false }));
  delayed.resolve(result('confirmed'));
  assert.equal(await resume, undefined);
  assert.deepEqual(calls.slice(start), [['control/status', { vehicle_ref: selected.id, request_id: prior.msgId }]]);
  assert.deepEqual(await recover(), []);
});

test('a hidden app cannot ask for a status during submission, a lost delivery can be queried later', async t => {
  const { client, recover } = commandFixture(t);
  const delayed = delayedResponse();
  reply = () => delayed.promise;
  const submission = client.sendCommand(selected.id, { kind: 'find' }, '0000', signal(), () => {});
  const requestId = (calls.at(-1)![1] as { request_id: string }).request_id;
  assert.deepEqual(await recover(), []);
  delayed.resolve(fault('delivery_unknown', 503));
  await assert.rejects(submission, { code: 'delivery_unknown' });
  assert.deepEqual(await recover(), [requestId]);
});

test('state reads respect command and foreground deadlines even on a non-cancellable transport', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { frame } = commandFixture(t);
  const issues: string[] = [];
  const client = new BackendVehicleClient(connection, issue => issues.push(issue));
  const command = delayedResponse(), home = delayedResponse(), switched = delayedResponse();
  const suspended = [command, home, switched];
  reply = op => { assert.equal(op, 'state'); return suspended.shift()!.promise; };
  const navigation = new AbortController();
  let displayed: boolean | null = null;
  const read = async (refresh: boolean, signal: AbortSignal, ms?: number) => {
    displayed = (await client.readState(selected.id, refresh, signal, ms, !refresh ? 'view' : undefined)).locked;
  };
  const feedback = assert.rejects(read(true, signal(), 6_500), { kind: 'timeout' });
  const periodic = assert.rejects(read(false, signal()), { kind: 'timeout' });
  const leaving = assert.rejects(read(false, navigation.signal), { name: 'AbortError' });
  navigation.abort();
  await leaving;
  t.mock.timers.tick(6_500);
  await feedback;
  t.mock.timers.tick(13_500);
  await periodic;
  assert.equal(displayed, null);
  reply = () => result(frame({ locked: false }));
  await read(false, signal());
  command.resolve(result(frame({ locked: true })));
  home.resolve(fault('unauthorized', 401));
  switched.resolve(fault('unsupported', 404));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(displayed, false);
  assert.deepEqual(issues, []);
  assert.equal(calls.length, 4, 'late replies cannot trigger compatibility retries');
});
