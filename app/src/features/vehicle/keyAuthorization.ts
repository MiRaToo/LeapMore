import type { Vehicle } from '../../data/types.ts';
import { bluetoothKeyIssue } from '../../data/cloud/bluetoothAccess.ts';

export type KeyPurpose = 'enroll' | 'continue';
export type KeyLease = { grantId: string; validUntil: number };
type Recovery = { stage: 'active' | 'submitted' | 'sealed' | 'continued' | 'transfer'; id: string };
export type KeyOffer = KeyLease & { enroll: boolean; continue: boolean; paired?: true; recovery?: Recovery };
export type ApprovalRequest = { purpose: KeyPurpose; request_id: string; grant_id: string; recovery_id?: string };
type Receipt = ApprovalRequest & { receipt_id: string; expires_at: number; valid_until: number };
type Target = { scope: string; vehicleId: string; vin: string; sessionId: string; purpose: KeyPurpose };
type Settings = { autoUnlock: boolean; autoLock: boolean; zone: 'default' | 'near' | 'far' };
type Pending = KeyLease & Settings & { enabled: true; pending: true; paused: false; firstDiscovery?: boolean; running?: boolean };

// Only a separate, issuer-integrated native plugin can satisfy this contract.
// The native side binds a one-time issuer request to the actual phone. It
// must independently validate both the old record and the redeemed grant.
export interface KeyAuthorizationDriver {
  beginAuthorization(target: Target): Promise<unknown>;
  finishAuthorization(options: Target & Settings & KeyLease & { requestId: string; receiptId: string }): Promise<unknown>;
  cancelAuthorization(options: { sessionId: string }): Promise<void>;
  suspendAuthorization(options: { scope: string; vin: string; vehicleId: string; grantId: string }): Promise<void>;
}

type Approver = {
  bluetoothAuthorization(vehicleId: string, request: ApprovalRequest, signal: AbortSignal): Promise<unknown>;
  bluetoothStatus?(vehicleId: string, signal: AbortSignal, recovery: boolean): Promise<unknown>;
};

const ref = (value: unknown): value is string => typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
function shape(value: unknown, keys: string[], optional: string[] = []): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    keys.every(key => Object.hasOwn(value, key)) && Object.keys(value).every(key => keys.includes(key) || optional.includes(key));
}

export function eligibleForDelegation(car: Vehicle | undefined, id: string): car is Vehicle {
  return !!car && !!id && car.id === id && /^[A-HJ-NPR-Z0-9]{17}$/.test(car.vin) &&
    car.backendAccess?.historyOnly === false && car.backendAccess.bluetoothStatus === true &&
    car.grants?.control === true && car.commandRights?.includes('110') === true &&
    ((car.shared === true && car.boundOwner === false) || (car.shared === false && car.boundOwner === true)) &&
    !bluetoothKeyIssue(car);
}

export function currentLease(value: Partial<KeyLease>, deadline = Number.MAX_SAFE_INTEGER): value is KeyLease {
  return ref(value.grantId) && typeof value.validUntil === 'number' && Number.isSafeInteger(value.validUntil) &&
    Date.now() < value.validUntil && value.validUntil <= deadline;
}

type ActiveKey = Partial<KeyLease> & { enabled?: boolean; paused?: boolean; pending?: boolean };

// The native session and the local record are separate asynchronous reads.
// Never join a newly approved record to the previous session for the same VIN.
export function confirmedKeyLease(session: ActiveKey | undefined, record: ActiveKey | null, limit: number,
  source: 'restore' | 'connect' = 'restore') {
  return !!session && !!record && session.enabled === true && session.paused === false && session.pending === false &&
    record.enabled === true && record.paused === false && (record.pending === false || (source === 'connect' && record.pending === true)) &&
    currentLease(record, limit) &&
    session.grantId === record.grantId && session.validUntil === record.validUntil;
}

// A platform bridge can stay pending after a cancellation or process loss.
// Bound every wait, abort any HTTP call and ignore late native replies. The
// driver must also reject late finalization of a cancelled session itself.
export async function waitForKeyStep<T>(signal: AbortSignal, deadline: number,
  run: (step: AbortSignal) => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  const remaining = Math.min(60_000, deadline - Date.now());
  if (!Number.isFinite(remaining) || remaining <= 0) throw new Error('蓝牙操作超时，请检查本机状态。');
  const step = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let abort: () => void;
  const stopped = new Promise<never>((_, reject) => {
    abort = () => { reject(signal.reason); step.abort(); };
    signal.addEventListener('abort', abort, { once: true });
    timeout = setTimeout(() => {
      reject(new Error('蓝牙操作超时，请检查本机状态。'));
      step.abort();
    }, remaining);
  });
  try {
    const result = await Promise.race([stopped, run(step.signal)]);
    signal.throwIfAborted();
    if (Date.now() >= deadline) throw new Error('蓝牙操作超时，请检查本机状态。');
    return result;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', abort!);
  }
}

export function keyOffer(reply: unknown): KeyOffer | undefined {
  if (!shape(reply, ['delegation', 'door_access', 'enrollment', 'continuation', 'grant_id', 'valid_until'], ['recovery', 'recovery_id']) ||
    !ref(reply.grant_id) || typeof reply.valid_until !== 'number' || !Number.isSafeInteger(reply.valid_until) ||
    reply.valid_until <= Date.now() ||
    (reply.delegation !== 'issuer-v1' && reply.delegation !== 'paired-android-v1') || reply.door_access !== 'allowed' ||
    ![reply.enrollment, reply.continuation].every(v => v === 'available' || v === 'unsupported')) return;
  if ('recovery' in reply || 'recovery_id' in reply) {
    const stage = reply.recovery;
    if (reply.delegation !== 'paired-android-v1' || reply.enrollment !== 'unsupported' ||
        typeof reply.recovery_id !== 'string' || !/^[a-f0-9]{64}$/.test(reply.recovery_id) ||
        (stage !== 'active' && stage !== 'submitted' && stage !== 'sealed' && stage !== 'continued' && stage !== 'transfer') ||
        (reply.continuation === 'available') !== (stage !== 'transfer')) return;
    return { enroll: true, continue: stage !== 'transfer', paired: true, recovery: { stage, id: reply.recovery_id },
      grantId: reply.grant_id, validUntil: reply.valid_until };
  }
  if (reply.enrollment === 'available' || reply.continuation === 'available')
    return { enroll: reply.enrollment === 'available', continue: reply.continuation === 'available',
      grantId: reply.grant_id, validUntil: reply.valid_until,
      ...(reply.delegation === 'paired-android-v1' && { paired: true as const }) };
}

// The status endpoint can invalidate or shorten a native lease. It cannot
// start, refresh or extend it, even when the local network is unavailable.
export async function checkKeyLease(client: { bluetoothStatus(id: string, signal: AbortSignal): Promise<unknown> },
  id: string, lease: KeyLease, signal: AbortSignal): Promise<'current' | 'offline' | 'revoked'> {
  signal.throwIfAborted();
  if (!currentLease(lease)) return 'revoked';
  try {
    const latest = keyOffer(await client.bluetoothStatus(id, signal));
    signal.throwIfAborted();
    return latest && latest.grantId === lease.grantId && currentLease(lease, latest.validUntil) ? 'current' : 'revoked';
  } catch (error) {
    signal.throwIfAborted();
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
    if (code === 'forbidden' || code === 'unauthorized' || code === 'ha_auth' || code === 'upstream_auth' ||
      code === 'vehicle_unavailable' || code === 'unsupported' || !currentLease(lease)) return 'revoked';
    return 'offline';
  }
}

function receipt(value: unknown, request: ApprovalRequest, started: number, deadline: number): value is Receipt {
  const now = Date.now();
  return shape(value, ['request_id', 'purpose', 'receipt_id', 'expires_at', 'grant_id', 'valid_until']) &&
    value.request_id === request.request_id && value.purpose === request.purpose && value.grant_id === request.grant_id &&
    ref(value.receipt_id) && value.receipt_id !== request.request_id && value.receipt_id !== request.grant_id &&
    typeof value.valid_until === 'number' && Number.isSafeInteger(value.valid_until) && value.valid_until <= deadline &&
    typeof value.expires_at === 'number' && Number.isSafeInteger(value.expires_at) &&
    now >= started && value.expires_at > now && value.expires_at <= Math.min(started + 60_000, value.valid_until);
}

function pending(value: unknown, target: Target, settings: Settings): value is Pending & Target {
  return shape(value, ['scope', 'vehicleId', 'vin', 'sessionId', 'purpose', 'enabled', 'paused', 'pending', 'grantId', 'validUntil',
    'autoUnlock', 'autoLock', 'zone'], ['firstDiscovery', 'running']) &&
    Object.entries(target).every(([name, data]) => value[name] === data) &&
    Object.entries(settings).every(([name, data]) => value[name] === data) &&
    value.enabled === true && value.paused === false && value.pending === true &&
    (value.firstDiscovery === undefined || typeof value.firstDiscovery === 'boolean') &&
    (value.running === undefined || typeof value.running === 'boolean');
}

// A status reply never reaches the driver. No account login, BLE packet,
// private credential, operation password or cloud session crosses this API.
export async function authorizePhoneKey(driver: KeyAuthorizationDriver, client: Approver, vehicle: Vehicle,
  target: Target, settings: Settings, offer: KeyOffer, signal: AbortSignal, current: () => boolean,
  note?: (phase: 'binding' | 'approval' | 'delivery' | 'failed' | 'timeout', error?: unknown) => void): Promise<Pending> {
  const { shared, boundOwner, shareExpiresAt } = vehicle;
  const started = Date.now();
  const deadline = shared && shareExpiresAt ? shareExpiresAt : Number.MAX_SAFE_INTEGER;
  const expires = Math.min(deadline, offer.validUntil);
  const check = () => {
    signal.throwIfAborted();
    if (!current() || !eligibleForDelegation(vehicle, target.vehicleId) || vehicle.vin !== target.vin ||
        vehicle.shared !== shared || vehicle.boundOwner !== boundOwner || vehicle.shareExpiresAt !== shareExpiresAt ||
        !/^backend:[^:]+:[^:]+$/.test(target.scope) || !ref(target.sessionId) ||
        (target.purpose !== 'enroll' && target.purpose !== 'continue') ||
        !currentLease(offer, deadline) || offer[target.purpose] !== true ||
        typeof settings.autoLock !== 'boolean' || typeof settings.autoUnlock !== 'boolean' ||
        !['near', 'far', 'default'].includes(settings.zone) || Date.now() - started >= 60_000)
      throw new Error('本机或车辆授权已变更，请重新检查。');
  };
  check();
  const end = Math.min(expires, started + 60_000);
  let complete = false;
  let delivering = false;
  try {
    note?.('binding');
    const local = await waitForKeyStep(signal, end, () => driver.beginAuthorization(target));
    check();
    if (!shape(local, ['requestId', 'sessionId', 'purpose']) || local.sessionId !== target.sessionId ||
        !ref(local.requestId) || local.requestId === offer.grantId || local.purpose !== target.purpose) throw new Error();
    const request: ApprovalRequest = { request_id: local.requestId, purpose: target.purpose, grant_id: offer.grantId,
      ...(target.purpose === 'enroll' && offer.recovery && { recovery_id: offer.recovery.id }) };
    note?.('approval');
    const reply = await waitForKeyStep(signal, end, step => client.bluetoothAuthorization(target.vehicleId, request, step));
    check();
    if (!receipt(reply, request, started, expires)) throw new Error();
    note?.('delivery');
    delivering = true;
    const saved = await waitForKeyStep(signal, Math.min(end, reply.expires_at), () =>
      driver.finishAuthorization({ ...target, ...settings, requestId: request.request_id, receiptId: reply.receipt_id,
        grantId: reply.grant_id, validUntil: reply.valid_until }));
    check();
    if (!pending(saved, target, settings) || saved.grantId !== offer.grantId || !currentLease(saved, reply.valid_until) ||
        Date.now() >= reply.expires_at) throw new Error();
    complete = true;
    return { enabled: true, pending: true, paused: false, ...settings, grantId: saved.grantId, validUntil: saved.validUntil,
      firstDiscovery: saved.firstDiscovery, running: saved.running };
  } catch (error) {
    signal.throwIfAborted();
    note?.(error instanceof Error && error.message === '蓝牙操作超时，请检查本机状态。' ? 'timeout' : 'failed', error);
    const code = typeof error === 'object' && error && 'code' in error ? error.code : undefined;
    if (code === 'upstream_auth') throw new Error('请在后端重新授权零跑账号。');
    if (code === 'studio_auth') throw new Error('请在连接设置中更新魔搭令牌。');
    if (code === 'unauthorized') throw new Error('当前配对已失效，请重新配对。');
    if (code === 'bluetooth_address') throw new Error('暂时读不到车辆蓝牙地址，本次没有申请钥匙。请稍后重试。');
    if (code === 'bluetooth_not_sent' && target.purpose === 'enroll')
      throw new Error('后端未能连接零跑云，本次钥匙申请未发出。请检查后端网络后再试。');
    if (code === 'rate_limited') throw new Error('请求过于频繁，请稍后再试。');
    if (code === 'binding_mismatch') throw new Error('原钥匙和本次授权不匹配，已保留本机记录。请核对后端登录的子账号。');
    if (code === 'bluetooth_signature')
      throw new Error('云端返回签名校验异常，钥匙签发结果待确认。请先检查本机钥匙和后端记录，勿重复申请。');
    if (code === 'delivery_unknown' || code === 'activation_invalid' || code === 'key_save_unconfirmed') {
      if (target.purpose === 'continue')
        throw new Error('原钥匙续用结果待确认，未申请新钥匙。请保留本机数据并重新检查。');
      const detail = code === 'activation_invalid' ? '本机未能验证下发的授权。' :
        code === 'key_save_unconfirmed' ? '本机未能确认钥匙已保存。' : '';
      let status = '钥匙申请结果待确认。';
      // A receipt can be lost after enrollment. Only inspect this phone's new record.
      if (delivering && offer.paired && client.bluetoothStatus && vehicle.backendAccess?.keyRecovery === 'manual-v1' &&
          current() && currentLease(offer, deadline) && eligibleForDelegation(vehicle, target.vehicleId) && vehicle.vin === target.vin) {
        const latest = await waitForKeyStep(signal, Math.min(end, Date.now() + 4000),
          step => client.bluetoothStatus!(target.vehicleId, step, true)).then(keyOffer).catch(() => undefined);
        signal.throwIfAborted();
        if (current() && latest?.grantId === offer.grantId && latest.recovery && latest.recovery.id !== offer.recovery?.id) {
          if (latest.recovery.stage === 'submitted') status = '后端已登记申请，云端签发结果待确认。';
          if (latest.recovery.stage === 'sealed') status = '后端已生成授权，本机接收结果待确认。';
        }
      }
      throw new Error(status + detail + '请先检查本机钥匙和后端记录，勿重复申请。');
    }
    if (code === 'forbidden' && target.purpose === 'enroll') throw new Error('本机开通未获授权，请检查后端账号和配对权限。');
    if (code === 'conflict') throw new Error('授权正在办理或记录已变化。请稍后重新检查状态，勿重复提交。');
    throw new Error(target.purpose === 'continue' ? '未能核实原钥匙，未申请新钥匙。请重新检查本机授权。' :
      '未能确认本机开通结果，请先检查钥匙状态。');
  } finally {
    if (!complete) void driver.cancelAuthorization({ sessionId: target.sessionId }).catch(() => {});
  }
}
