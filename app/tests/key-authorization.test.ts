import assert from 'node:assert/strict';
import test from 'node:test';
import type { Vehicle } from '../src/data/types.ts';
import { authorizePhoneKey, checkKeyLease, confirmedKeyLease, currentLease, waitForKeyStep, eligibleForDelegation, keyOffer } from '../src/features/vehicle/keyAuthorization.ts';
import { backendBluetoothIssue, keyRequestPurpose } from '../src/features/vehicle/backendBluetooth.ts';

const car: Vehicle = { id: 'second', vin: 'TEST0000000000000', nickname: '模拟车', carType: 'C10', model: 'C10', year: 2026,
  source: 'live', boundOwner: false, shared: true, shareExpiresAt: 0, commandRights: ['110'],
  grants: { control: true, mileage: false, location: false },
  backendAccess: { bluetoothStatus: true, historyOnly: false, media: false } };
const scope = 'backend:instance:pair';
const lease = { grantId: crypto.randomUUID(), validUntil: Date.now() + 300_000 };
const offer = { enroll: true, continue: true, ...lease };
const status = { delegation: 'issuer-v1', grant_id: lease.grantId, valid_until: lease.validUntil, door_access: 'allowed', enrollment: 'available', continuation: 'available' };

function setup(purpose: 'enroll' | 'continue' = 'enroll') {
  const controller = new AbortController();
  const vehicle = structuredClone(car);
  const settings = { autoLock: true, autoUnlock: false, zone: 'far' as const };
  const target = { scope, vin: car.vin, vehicleId: car.id, sessionId: crypto.randomUUID(), purpose };
  const requestId = crypto.randomUUID(), receiptId = crypto.randomUUID();
  const calls: string[] = [];
  const begin: Record<string, unknown> = { purpose, sessionId: target.sessionId, requestId };
  const approval: Record<string, unknown> = { purpose, request_id: requestId, receipt_id: receiptId,
    expires_at: Date.now() + 30_000, grant_id: lease.grantId, valid_until: lease.validUntil };
  const saved: Record<string, unknown> = { ...target, ...settings, ...lease, enabled: true, paused: false, pending: true };
  const driver = {
    async beginAuthorization(args: unknown) {
      assert.deepEqual(args, target);
      calls.push('begin');
      return begin;
    },
    async finishAuthorization(args: unknown) {
      calls.push('finish');
      assert.deepEqual(args, { ...target, ...settings, requestId, receiptId, grantId: lease.grantId, validUntil: approval.valid_until });
      return saved;
    },
    async suspendAuthorization() { calls.push('suspend'); },
    async cancelAuthorization(args: unknown) {
      assert.deepEqual(args, { sessionId: target.sessionId });
      calls.push('cancel');
    },
  };
  const client = {
    async bluetoothAuthorization(id: string, body: unknown, signal: AbortSignal) {
      calls.push('approve');
      assert.equal(id, car.id);
      assert.equal(signal.aborted, false);
      assert.deepEqual(body, { purpose, request_id: requestId, grant_id: lease.grantId });
      return approval;
    },
  };
  const execute = (current = () => true) =>
    authorizePhoneKey(driver, client, vehicle, target, settings, offer, controller.signal, current);
  return { begin, saved, target, vehicle, controller, approval, settings, driver, client, calls, execute };
}

test('a cloud signature indication keeps the outcome unconfirmed and never sends a second request', async () => {
  for (const [code, message] of [
    ['bluetooth_signature', /签名校验异常.*待确认/], ['delivery_unknown', /待确认.*勿重复申请/],
    ['bluetooth_not_sent', /申请未发出.*后端网络/],
    ['conflict', /重新检查状态/], ['forbidden', /未获授权/],
  ] as const) {
    const s = setup();
    s.driver.finishAuthorization = async () => { s.calls.push('finish'); throw { code, body: 'private' }; };
    await assert.rejects(s.execute(), message);
    assert.deepEqual(s.calls, ['begin', 'approve', 'finish', 'cancel']);
  }
});

test('ambiguous enrollment reads only a matching recovery record, never resubmits', async () => {
  for (const [stage, code, message] of [
    ['submitted', 'delivery_unknown', /后端已登记申请.*云端签发结果待确认/],
    ['sealed', 'activation_invalid', /后端已生成授权.*本机未能验证/],
    ['sealed', 'key_save_unconfirmed', /后端已生成授权.*未能确认钥匙已保存/],
    ['unchanged', 'delivery_unknown', /钥匙申请结果待确认。请先检查/],
    ['mismatch', 'delivery_unknown', /钥匙申请结果待确认。请先检查/],
    ['unreachable', 'delivery_unknown', /钥匙申请结果待确认。请先检查/],
  ] as const) {
    const s = setup();
    s.vehicle.backendAccess!.keyRecovery = 'manual-v1';
    s.driver.finishAuthorization = async () => { s.calls.push('finish'); throw { code }; };
    const recovery = stage === 'unchanged' ? { stage: 'sealed' as const, id: 'f'.repeat(64) } : undefined;
    const client = { async bluetoothAuthorization(id: string, body: Record<string, unknown>, signal: AbortSignal) {
      const { recovery_id, ...request } = body;
      assert.equal(recovery_id, recovery?.id);
      return s.client.bluetoothAuthorization(id, request, signal);
    }, async bluetoothStatus(id: string, signal: AbortSignal, recovery: boolean) {
      s.calls.push(id === car.id && recovery && !signal.aborted ? 'status' : 'invalid');
      if (stage === 'unreachable') throw Error('offline');
      return { ...status, delegation: 'paired-android-v1', enrollment: 'unsupported', recovery_id: 'f'.repeat(64),
        recovery: stage === 'submitted' ? 'submitted' : 'sealed', grant_id: stage === 'mismatch' ? crypto.randomUUID() : offer.grantId };
    } };
    await assert.rejects(authorizePhoneKey(s.driver, client, s.vehicle, s.target, s.settings, { ...offer, paired: true, recovery },
      s.controller.signal, () => true), message);
    assert.deepEqual(s.calls, ['begin', 'approve', 'finish', 'status', 'cancel']);
  }
});

test('continuation, cancellation and failed approvals do not probe enrollment recovery', async () => {
  for (const phase of ['continue', 'cancel', 'approval']) {
    const s = setup(phase === 'continue' ? 'continue' : 'enroll');
    s.vehicle.backendAccess!.keyRecovery = 'manual-v1';
    const client = { ...s.client, async bluetoothStatus() { s.calls.push('status'); } };
    if (phase === 'approval') client.bluetoothAuthorization = async () => {
      s.calls.push('approve');
      throw { code: 'delivery_unknown' };
    };
    s.driver.finishAuthorization = async () => {
      s.calls.push('finish');
      if (phase === 'cancel') s.controller.abort();
      throw { code: 'delivery_unknown' };
    };
    await assert.rejects(authorizePhoneKey(s.driver, client, s.vehicle, s.target, s.settings, { ...offer, paired: true },
      s.controller.signal, () => true), phase === 'continue' ? /未申请新钥匙/ : phase === 'cancel' ? /AbortError/ : /申请结果待确认/);
    assert.deepEqual(s.calls, phase === 'approval' ? ['begin', 'approve', 'cancel'] : ['begin', 'approve', 'finish', 'cancel']);
  }
});

test('only a vehicle with a current grant and separate native issuer support can offer enrollment', async () => {
  const provider = { async bluetoothStatus() { return status; } };
  const signal = new AbortController().signal;
  assert.match(await backendBluetoothIssue(provider, car, car.id, signal), /尚无法验证/);
  assert.deepEqual(await backendBluetoothIssue(provider, car, car.id, signal, true), offer);
  assert.deepEqual(keyOffer({ ...status, enrollment: 'unsupported' }), { ...offer, enroll: false });
  for (const offer of [{ ...status, deviceId: 'unexpected' }, { ...status, enrollment: true }, { ...status, delegation: 'other' },
    { ...status, door_access: 'not_paired' }, { ...status, continuation: 'unsupported', enrollment: 'unsupported' }])
    assert.equal(keyOffer(offer), undefined);
  for (const carType of ['C01', 'C10', 'C11', 'C16', 'T03', 'B10', 'A10', 'S01', 'unknown', '']) {
    const candidate = { ...car, carType, model: carType };
    assert.equal(eligibleForDelegation(candidate, car.id), true);
    assert.deepEqual(await backendBluetoothIssue(provider, candidate, car.id, signal, true), offer);
  }
  for (const changes of [{ id: 'other' }, { commandRights: [] }, { shareExpiresAt: 1 },
    { shared: false }, { vin: 'bad' }, { shareExpiresAt: undefined }, { grants: { ...car.grants!, control: false } },
    { backendAccess: { ...car.backendAccess!, historyOnly: true } }, { backendAccess: { ...car.backendAccess!, bluetoothStatus: false } }])
    assert.equal(eligibleForDelegation({ ...car, ...changes }, car.id), false);
});

for (const purpose of ['enroll', 'continue'] as const) {
  test('issuer ' + purpose + ' returns only pending local settings, never a vehicle connection', async () => {
    const s = setup(purpose);
    const result = await s.execute();
    assert.deepEqual(result, { ...s.settings, ...lease, enabled: true, paused: false, pending: true,
      running: undefined, firstDiscovery: undefined });
    assert.deepEqual(s.calls, ['begin', 'approve', 'finish']);
  });
}

test('bad native request stops before backend and no direct account or private key crosses the bridge', async () => {
  for (const override of [{ purpose: 'continue' }, { requestId: 'bad' }, { sessionId: crypto.randomUUID() },
    { token: 'private' }, { account: 'private' }, { key: 'private' }]) {
    const s = setup();
    Object.assign(s.begin, override);
    await assert.rejects(s.execute(), /未能确认/);
    assert.deepEqual(s.calls, ['begin', 'cancel']);
  }
});

test('wrong reference, issuer data, swapped purpose and invalid time never reach native redemption', async () => {
  for (const override of [{ purpose: 'enroll' }, { request_id: crypto.randomUUID() }, { receipt_id: 'not-a-uuid' },
    { expires_at: Date.now() - 1 }, { expires_at: Date.now() + 120_000 }, { expires_at: 'unlimited' },
    { receipt_id: null }, { grant_id: crypto.randomUUID() }, { valid_until: 1 }, { valid_until: lease.validUntil + 1 },
    { valid_until: false }, { grant_id: undefined }, { receipt_id: lease.grantId }, { phone: 'private' }, { signResult: 'private' }, { account: 'private' }]) {
    const s = setup('continue');
    Object.assign(s.approval, override);
    await assert.rejects(s.execute(), /未申请新钥匙/);
    assert.deepEqual(s.calls, ['begin', 'approve', 'cancel']);
  }
  const short = setup();
  short.vehicle.shareExpiresAt = Date.now() + 10000;
  await assert.rejects(short.execute(), /授权已变更/);
  assert.ok(!short.calls.includes('finish'));
});

test('a login scope, invalidated session or an expired share stops before native contact', async () => {
  const s = setup();
  await assert.rejects(s.execute(() => false));
  s.target.scope = 'cloud:user';
  await assert.rejects(s.execute());
  s.target.scope = scope;
  s.vehicle.shareExpiresAt = 1;
  await assert.rejects(s.execute());
  assert.deepEqual(s.calls, []);
});

test('during approval, cancellation, a late share change or a replaced vehicle wins', async () => {
  for (const change of ['abort', 'vin', 'role', 'expiry', 'narrowed', 'private-error']) {
    const s = setup('continue');
    s.client.bluetoothAuthorization = async () => {
      if (change === 'abort') s.controller.abort();
      if (change === 'vin') s.vehicle.vin = 'TEST0000000000002';
      if (change === 'role') Object.assign(s.vehicle, { shared: false, boundOwner: true });
      if (change === 'expiry') s.vehicle.shareExpiresAt = Date.now() + 60000;
      if (change === 'narrowed') s.vehicle.commandRights = [];
      if (change === 'private-error') throw new Error('private-error');
      return s.approval;
    };
    await assert.rejects(s.execute(), { name: change === 'abort' ? 'AbortError' : 'Error',
      ...(change !== 'abort' && { message: /未能核实原钥匙，未申请新钥匙。请重新检查本机授权。/ }) });
    assert.deepEqual(s.calls, ['begin', 'cancel']);
  }
});

test('a native reply cannot turn enrollment into a connected state or report an unrelated record', async () => {
  for (const override of [{ pending: false }, { paused: true }, { enabled: false }, { sessionId: 'other' },
    { scope: 'other' }, { vehicleId: 'other' }, { vin: 'other' }, { purpose: 'continue' }, { zone: 'near' },
    { autoUnlock: true }, { grantId: crypto.randomUUID() }, { validUntil: 0 }, { validUntil: lease.validUntil + 10 }, { token: 'private' }, { connected: true }]) {
    const s = setup();
    Object.assign(s.saved, override);
    await assert.rejects(s.execute(), /未能确认/);
    assert.deepEqual(s.calls, ['begin', 'approve', 'finish', 'cancel']);
  }
});


test('a restored lease can be shortened or revoked but a server reply cannot extend it', async () => {
  const run = (value: unknown, previous = lease) => checkKeyLease({ async bluetoothStatus() { return value; } },
    car.id, previous, new AbortController().signal);
  assert.equal(await run(status), 'current');
  assert.equal(await run(status, { ...lease, validUntil: 1 }), 'revoked');
  assert.equal(await run({ ...status, grant_id: crypto.randomUUID() }), 'revoked');
  assert.equal(await run({ ...status, valid_until: lease.validUntil - 1 }), 'revoked');
  assert.equal(await run({ ...status, enrollment: 'unsupported', continuation: 'unsupported' }), 'revoked');
  assert.equal(await run(undefined), 'revoked');
  assert.equal(currentLease(lease), true);
  assert.equal(currentLease(lease, lease.validUntil - 1), false);
  assert.equal(currentLease({ ...lease, validUntil: NaN }), false);
  assert.equal(currentLease({ ...lease, grantId: 'unknown' }), false);
  for (const code of ['unavailable', 'forbidden', 'upstream_auth', 'ha_auth', 'vehicle_unavailable', 'unauthorized']) {
    assert.equal(await checkKeyLease({ async bluetoothStatus() { throw { code }; } },
      car.id, lease, new AbortController().signal), code === 'unavailable' ? 'offline' : 'revoked');
  }
});

test('a restored session must be authenticated against this exact current, confirmed grant', () => {
  const saved = { enabled: true, paused: false, pending: false, ...lease };
  const check = (value: Partial<typeof saved>) => confirmedKeyLease(value, saved, lease.validUntil);
  assert.ok(check(saved));
  const pending = { ...saved, pending: true };
  assert.equal(confirmedKeyLease(saved, pending, lease.validUntil), false);
  assert.equal(confirmedKeyLease(saved, pending, lease.validUntil, 'connect'), true);
  assert.equal(confirmedKeyLease(pending, saved, lease.validUntil, 'connect'), false);
  for (const override of [{ paused: true }, { pending: true }, { enabled: false }, { paused: undefined },
    { pending: undefined }, { grantId: crypto.randomUUID() }, { validUntil: lease.validUntil - 1 }]) {
    assert.equal(check({ ...saved, ...override }), false);
  }
  assert.equal(confirmedKeyLease(saved, null, lease.validUntil), false);
  assert.equal(confirmedKeyLease(saved, saved, lease.validUntil - 1), false);
});

test('cancel immediately detaches a silent driver or backend at any stage', { timeout: 2000 }, async () => {
  for (const step of ['begin','approve','finish']) {
    const s = setup('continue');
    let late!: () => void;
    let state: AbortSignal | undefined;
    const block = (reply: Record<string, unknown>) => new Promise<Record<string, unknown>>(resolve => {
      late = () => resolve(reply);
      queueMicrotask(() => s.controller.abort());
    });
    if (step === 'begin') s.driver.beginAuthorization = () => block(s.begin);
    if (step === 'approve') s.client.bluetoothAuthorization = (_, __, signal) => {
      state = signal;
      return block(s.approval);
    };
    if (step === 'finish') s.driver.finishAuthorization = () => block(s.saved);
    await assert.rejects(s.execute(), { name: 'AbortError' });
    if (step === 'approve') assert.equal(state?.aborted, true);
    const expected = step === 'begin' ? [] : step === 'approve' ? ['begin'] : ['begin','approve'];
    late();
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.deepEqual(s.calls, [...expected,'cancel']);
  }
});

test('deadline stops even a silent issuer and cancels its request, never accepting late confirmation', { timeout: 2000 }, async () => {
  const controller = new AbortController();
  let inner: AbortSignal | undefined;
  await assert.rejects(waitForKeyStep(controller.signal, Date.now() + 50, signal => {
    inner = signal;
    return new Promise<never>(() => {});
  }), /超时/);
  assert.equal(inner?.aborted, true);
  const s = setup('continue');
  s.approval.expires_at = Date.now() + 75;
  s.driver.finishAuthorization = async () => new Promise<never>(() => {});
  await assert.rejects(s.execute(), /未申请新钥匙/);
  assert.deepEqual(s.calls, ['begin','approve','cancel']);
});

test('an earlier original key deadline cannot be extended by a native reply', async () => {
  const s = setup('continue');
  s.approval.valid_until = Date.now() + 90_000;
  await assert.rejects(s.execute(), /未能核实原钥匙/);
  assert.deepEqual(s.calls, ['begin', 'approve', 'finish', 'cancel']);
  const kept = setup('continue');
  kept.approval.valid_until = kept.saved.validUntil = Date.now() + 91_000;
  assert.equal((await kept.execute()).validUntil, kept.approval.valid_until);
});


test('manual recovery requires the paired protocol and an empty handset, and leaves continuation unchanged', async () => {
  const revision = 'd'.repeat(64);
  const wire = { ...status, delegation: 'paired-android-v1', enrollment: 'unsupported', recovery_id: revision, recovery: 'submitted' };
  const recover = keyOffer(wire)!;
  assert.ok(recover && recover.paired);
  assert.equal(keyRequestPurpose(recover, 'none', { enabled: false, paused: false }), 'enroll');
  assert.equal(keyRequestPurpose(recover, 'none', { enabled: true }), undefined);
  assert.equal(keyRequestPurpose(recover, 'unknown', { enabled: false }), undefined);
  assert.equal(keyRequestPurpose(recover, 'paused', { enabled: false, paused: true }), 'continue');
  assert.equal(keyRequestPurpose(recover, 'pending', { enabled: false, pending: true }), undefined);
  for (const invalid of [{ recovery_id: '' }, { recovery: 'other' }, { recovery: 'transfer' },
    { delegation: 'issuer-v1' }, { enrollment: 'available' }]) assert.equal(keyOffer({ ...wire, ...invalid }), undefined);
  const move = keyOffer({ ...wire, recovery: 'transfer', continuation: 'unsupported' })!;
  assert.equal(keyRequestPurpose(move, 'paused', { enabled: false, paused: true }), undefined);
  for (const purpose of ['enroll', 'continue'] as const) {
    const s = setup(purpose);
    const client = { async bluetoothAuthorization(_id: string, body: { recovery_id?: string }) {
      assert.equal(body.recovery_id, purpose === 'enroll' ? revision : undefined);
      return s.approval;
    }};
    await authorizePhoneKey(s.driver, client, s.vehicle, s.target, s.settings, recover, s.controller.signal, () => true);
    assert.deepEqual(s.calls, ['begin', 'finish']);
  }
});

test('recovery is negotiated, old hosts stay read-only for past enrollments', async () => {
  const seen: boolean[] = [];
  const source = { async bluetoothStatus(_id: string, _signal?: AbortSignal, recovery?: boolean) {
    seen.push(!!recovery);
    return { ...status, delegation: 'paired-android-v1', enrollment: 'unsupported',
      ...(recovery ? { recovery: 'active', recovery_id: 'd'.repeat(64) } : {}) };
  }};
  const signal = new AbortController().signal;
  const prior = await backendBluetoothIssue(source, car, car.id, signal, true);
  assert.ok(typeof prior === 'object' && !prior.enroll && prior.continue);
  const next = await backendBluetoothIssue(source, { ...car, backendAccess: { ...car.backendAccess!, keyRecovery: 'manual-v1' } },
    car.id, signal, true);
  assert.ok(typeof next === 'object' && next.enroll && next.continue);
  assert.deepEqual(seen, [false, true]);
});
