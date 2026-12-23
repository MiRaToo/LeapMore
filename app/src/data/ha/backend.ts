import { Capacitor, CapacitorHttp, registerPlugin } from '@capacitor/core';
import { NetworkError, harmonyRequest } from '../../platform/network.ts';
import { secureGet, secureRemove, secureSet } from '../../platform/secure.ts';
import { backendVehicles, shareExpired } from '../backend/protocol.ts';
import { assemblePackages } from '../backend/packages.ts';
import { ServiceFailure } from '../serviceFailure.ts';
import { readSetting } from '../localDatabase.ts';
import type { Vehicle } from '../types.ts';
import { pairingAddress } from '../backend/pairing.ts';
import { studioAddress, studioOrigin, validStudioToken } from '../backend/studio.ts';
import { updatedList } from '../backend/recordMatches.ts';
import { secureUUID } from '../../platform/secureUUID.ts';
import { isLanDevice, isLanInvitation, lanAddress, LanDiagnostic, lanRequest, reservedLanCode } from '../backend/lan.ts';
import { ArchiveError, usingHASocket } from './socket.ts';
import { historyDenial } from './historyAccess.ts';
import { HA_KEY, type HAConfig, type Token } from './schema.ts';

// Some hosted gateways reserve Authorization for their own identity layer.
// A pairing can select only this fixed alternative, never an arbitrary header.
const studioAuth = 'X-LeapMore-Authorization';
export interface BackendConnection {
  kind: 'ha' | 'server';
  url: string;
  lan?: true;
  instanceId: string;
  deviceId: string;
  accountScope: string;
  token: string;
  authHeader?: typeof studioAuth;
  /** Account-wide platform credential. Keep exclusively with the device vault entry. */
  studioToken?: string;
  vehicles: Vehicle[];
  label?: string;
}

const errors: Record<string, string> = {
  studio_address: '请粘贴魔搭创空间的主页、体验地址或专用 API 地址。不要附带令牌或查询参数。',
  studio_token: '请填写以 ms- 开头的魔搭访问令牌。只读令牌即可，完整连接仍可控车。',
  studio_auth: '魔搭没有通过访问验证。请检查魔搭令牌是否有效，并确认该账号可访问此空间。',
  studio_version: '请更新魔搭创空间中的 LeapMore 服务，并重新生成配对码。',
  unauthorized: '配对码已失效或设备授权已撤销，请在后端重新配对。',
  ha_auth: '请先在本机授权同一个 Home Assistant，再连接车辆服务。',
  record_vehicle_missing: '记录后端未授权当前车辆的里程，请检查车辆和共享权限。',
  record_save: '无法保存记录授权，请检查本机安全存储。',
  history_only: '这是记录专用配对码。请保留手机登录，在「记录与数据源」选择「仅同步记录」。',
  upstream_auth: '请在个人后端重新登录零跑账号。',
  upstream_unavailable: '零跑云服务暂不可用，请稍后重试。',
  lan_address: '请输入 HA 的 IPv4 直连地址和实际端口，例如 100.80.1.10:8123。',
  lan_invitation: '请在 LeapToHA 选项中生成局域网加密配对码。普通配对码不能用于 HTTP。',
  lan_redirect: '这个地址会跳转，配对已停止。请填写 HA 的直连地址和实际端口，通常为 8123。',
  lan_rejected: '未通过配对验证。请核对两端时间，在 HA 复制新长码后点「提交」，5 分钟内使用。虚拟组网请确认已更新 HA 集成，且地址和端口与 HA 实际监听的一致。',
  lan_clock: '手机和 HA 返回的时间相差超过 90 秒。请核对两端的自动日期与时间，再尝试配对。',
  lan_unconfirmed: '没有收到预期的接口响应。请核对 HA 端口和零跑集成。检查不会消耗长码，仍可手动配对。',
  lan_incomplete: '长码格式不对。请重新复制从 lmi1. 开始的完整 102 个字符。',
  lan_endpoint: '找不到局域网配对接口。请检查 HA 端口，并确认已安装和加载新版零跑集成。',
  lan_timeout: '等待 HA 回复超时。请确认手机能直连 HA，并检查 HA 是否已登记本机。',
  lan_denied: '系统阻止了局域网连接，请检查 LeapMore 的网络权限和网络策略。',
  lan_connect: '连不上 HA。请核对地址和端口，检查本地网络或虚拟组网连接。',
  lan_plugin: '当前安装包缺少局域网连接组件，请更新 LeapMore 后重试。',
  lan_crypto: '系统缺少安全配对所需的加密功能，请更新系统或系统 WebView 后重试。',
  lan_transport: '未收到可信的加密回复。请核对 HA 地址、端口、配对码和两端时间。虚拟组网需同时更新 HA 集成。',
  invalid_address: '个人后端需要有效的 HTTPS 地址，且不能包含账号、参数或片段。',
  forbidden: '未获此车辆或功能的权限，请检查后端授权。',
  vehicle_unavailable: '没有可用车辆，请检查授权范围和共享期限。',
  unsupported: '当前后端不支持此功能，请检查后端版本。',
  expired: '请求已过期，请核对时间或生成新配对码。',
  conflict: '操作与当前状态不符，请先刷新。',
  stale_state: '后端未能确认驻车或此操作所需的车况，未下发指令。',
  invalid_format: '请求内容未通过校验，请检查输入和后端版本。',
  invalid_response: '后端返回的数据不完整，请检查服务版本。',
  unavailable: '无法连接个人后端，请检查地址和网络。',
  rate_limited: '请求频繁，请稍后再试。',
  picture_only: '该车只提供平面车图。',
  no_model: '该车暂未提供三维模型。',
  pin_locked: '车辆操作密码已锁定，请在官方 App 中处理。',
  pin_unset: '请先在官方 App 设置车辆操作密码。',
  pin_rejected: '车辆操作密码未通过验证。',
  delivery_unknown: '未收到明确的操作结果，请先核对车况，不要重复操作。',
  invalid_cursor: '后端记录已更新，需要重新同步。',
  cursor_expired: '同步游标已过期，需要重新同步。',
  resync_required: '档案已更换，需要重新同步。',
  snapshot_expired: '本次档案快照已过期，请重新同步。',
  reset_required: '后端记录已更新，需要重新同步。',
  archive_unavailable: '暂时无法读取后端档案。',
  unknown_command: '请升级 LeapToHA 并启用 LeapMore 接口。',
  not_found: '找不到对应的后端记录。',
};

export class BackendError extends Error {
  readonly code: string;
  readonly invitationUsed: boolean;
  constructor(code: string, invitationUsed = false) {
    const safe = Object.hasOwn(errors, code) ? code : 'unavailable';
    super(errors[safe]);
    this.code = safe;
    this.invitationUsed = invitationUsed;
  }
}

const key = 'leapmore-backend';
const scopeOf = (instance: string, device: string) =>
  'backend:' + encodeURIComponent(instance) + ':' + encodeURIComponent(device);
const validId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(id);
const validToken = (token: unknown): token is string => typeof token === 'string' && /^[A-Za-z0-9._~-]{24,512}$/.test(token);

export function backendAddress(input: string) {
  try { return pairingAddress(input); }
  catch { /* Avoid surfacing URLs containing credentials from a parser error. */ }
  throw new BackendError('invalid_address');
}

function localAddress(input: string) {
  try { return lanAddress(input); }
  catch { throw new BackendError('lan_address'); }
}

function checked(connection: BackendConnection) {
  if (connection.studioToken !== undefined || studioOrigin(connection.url)) {
    if (connection.kind !== 'server' || connection.lan !== undefined || !studioOrigin(connection.url) ||
        connection.authHeader !== studioAuth || !validStudioToken(connection.studioToken) ||
        connection.token === connection.studioToken) throw new BackendError('studio_auth');
  }
  if (!['server', 'ha'].includes(connection.kind) || !validId(connection.instanceId) || !validId(connection.deviceId)
      || (connection.kind === 'server' && connection.authHeader !== undefined && connection.authHeader !== studioAuth)
      || connection.accountScope !== scopeOf(connection.instanceId, connection.deviceId)
      || !validToken(connection.token) || (connection.lan === true
        ? connection.kind !== 'ha' || !isLanDevice(connection.token) || localAddress(connection.url) !== connection.url
        : connection.lan !== undefined || reservedLanCode(connection.token) || backendAddress(connection.url) !== connection.url)) {
    throw new BackendError('unauthorized');
  }
  return { ...connection, vehicles: backendVehicles(connection.vehicles) };
}

async function readStoredBackend(recordKey?: string) {
  if (recordKey !== undefined && !/^backend-records:[a-f0-9]{32}$/.test(recordKey)) throw new BackendError('unauthorized');
  const value = await secureGet<BackendConnection>(recordKey ?? key);
  if (!value) return null;
  const connection = checked(value);
  if (connection.vehicles.some(car => recordKey !== undefined
    ? car.grants?.control || car.backendAccess?.historyOnly === false
    : car.backendAccess?.historyOnly)) throw new BackendError('forbidden');
  return connection;
}

// Serialize local mutations so that a slow list refresh cannot restore a signed-out device.
let writing = Promise.resolve();
// A vehicle-list update and a history query can be triggered by the same render.
// Read only once the saved grants match the queued updates, including downgrades.
export async function loadBackend(recordKey?: string) {
  if (recordKey !== undefined) return readStoredBackend(recordKey);
  for (;;) {
    const pending = writing;
    await pending;
    const stored = await readStoredBackend();
    if (pending === writing) return stored;
  }
}

function mutate<T>(operation: () => Promise<T>) {
  const task = writing.then(operation);
  writing = task.then(() => {}, () => {});
  return task;
}
export const saveBackend = (connection: BackendConnection) => mutate(() => secureSet(key, checked(connection)));
export const clearBackend = () => mutate(() => secureRemove(key));
export function rememberBackendVehicles(connection: BackendConnection, vehicles: Vehicle[]) {
  return mutate(async () => {
    // Inside the queue, waiting for the current write would deadlock.
    const stored = await readStoredBackend();
    if (stored && stored.accountScope === connection.accountScope && stored.token === connection.token
        && stored.url === connection.url && stored.studioToken === connection.studioToken) {
      await secureSet(key, { ...stored, vehicles: backendVehicles(vehicles) });
    }
  });
}

type Endpoint = Pick<BackendConnection, 'kind' | 'url' | 'token' | 'lan' | 'authHeader' | 'studioToken'>;
type Envelope<T> = { result?: T; error?: { code?: unknown } };
async function post<T>(endpoint: Endpoint, operation: string, params: Record<string, unknown>, signal?: AbortSignal) {
  const headers: Record<string, string> = { Accept: 'application/json', 'Content-Type': 'application/json' };
  if (endpoint.studioToken !== undefined) {
    if (endpoint.kind !== 'server' || endpoint.authHeader !== studioAuth || !studioOrigin(endpoint.url) ||
        !validStudioToken(endpoint.studioToken)) throw new BackendError('studio_auth');
    headers.Authorization = 'Bearer ' + endpoint.studioToken;
  }
  if (endpoint.token) headers[endpoint.authHeader === studioAuth ? studioAuth : 'Authorization'] = 'Bearer ' + endpoint.token;
  const url = endpoint.url + '/api/v1/' + operation;
  const timeoutMs = operation === 'media/packages' ? 120_000 : 30_000;
  const body = JSON.stringify(params);
  let status: number, data: unknown;
  if (Capacitor.getPlatform() === 'openharmony') {
    ({ status, data } = await harmonyRequest({ method: 'POST', url, headers, body, timeoutMs, noRedirect: true }));
  } else if (Capacitor.isNativePlatform()) {
    ({ status, data } = await CapacitorHttp.request({
      url, method: 'POST', headers, data: params, disableRedirects: true, connectTimeout: 10_000,
      readTimeout: timeoutMs, responseType: 'json',
    }));
  } else {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal?.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(cancel, timeoutMs);
    try {
      const response = await fetch(url, { method: 'POST', headers, body, redirect: 'error', credentials: 'omit',
        signal: controller.signal, cache: 'no-store', referrerPolicy: 'no-referrer' });
      status = response.status;
      data = await response.text();
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
    }
  }
  signal?.throwIfAborted();
  if (typeof data === 'string') {
    try { data = JSON.parse(data); } catch { data = null; }
  }
  const reply = data as Envelope<T> | null;
  if (reply?.error || status < 200 || status >= 300) {
    const code = reply?.error?.code;
    // The platform can reject a request before it reaches LeapMore. Keep
    // the original pairing, command history and Bluetooth identity intact.
    if (endpoint.studioToken && (status === 401 || status === 403) &&
        code !== 'unauthorized' && code !== 'forbidden' && code !== 'history_only') throw new BackendError('studio_auth');
    if (operation === 'devices/access' || operation === 'diagnostics/summary') {
      // Older standalone servers may return a plain 404 for this optional route.
      // Keep explicit session revocation and vehicle removal distinct from it.
      if (status === 401 || code === 'unauthorized') throw new BackendError('unauthorized');
      if (code === 'vehicle_unavailable') throw new BackendError('vehicle_unavailable');
      if (status === 403 || code === 'forbidden') throw new BackendError('forbidden');
      if (status === 404) throw new BackendError('unsupported');
    }
    const error = new BackendError(typeof code === 'string' ? code : status === 401 ? 'unauthorized' :
      status === 403 ? 'forbidden' : status === 429 ? 'rate_limited' : 'unavailable');
    // A proxy may replace the error envelope. Explicit HTTP denial still takes
    // precedence over a generic failure on the history read path.
    if (operation.startsWith('history/') && (status === 401 || status === 403) && !historyDenial(error)) {
      throw new BackendError(status === 401 ? 'unauthorized' : 'forbidden');
    }
    throw error;
  }
  if (!reply || !Object.hasOwn(reply, 'result')) throw new BackendError('invalid_response');
  return reply.result as T;
}

async function verifiedHA(endpoint: Endpoint, pairing: boolean) {
  const ha = readSetting<HAConfig | null>('haSettings', null);
  if (!ha || ha.backendVehicle !== undefined || backendAddress(ha.url) !== endpoint.url) throw new BackendError('ha_auth');
  const auth = await secureGet<Token>(HA_KEY);
  if (!auth?.access || (auth.origin ? backendAddress(auth.origin) !== endpoint.url : !pairing)) throw new BackendError('ha_auth');
  if (pairing && !auth.origin) {
    const latest = readSetting<HAConfig | null>('haSettings', null);
    if (latest?.url !== ha.url || (await secureGet<Token>(HA_KEY))?.access !== auth.access) throw new BackendError('ha_auth');
    await secureSet(HA_KEY, { ...auth, origin: endpoint.url });
  }
  return ha;
}

export interface HistoryChannel {
  command<T>(operation: string, params: Record<string, unknown>): Promise<T>;
}

/** Keep a single authenticated HA socket for this read, including all its cursor pages. */
export async function usingBackendHistory<T>(connection: BackendConnection, fn: (channel: HistoryChannel) => Promise<T>,
  signal?: AbortSignal): Promise<T> {
  checked(connection);
  if (connection.kind === 'server' || connection.lan) return fn({
    command: <R>(operation: string, params: Record<string, unknown>) =>
      requestBackend<R>(connection, 'history/' + operation, params, signal),
  });
  const ha = await verifiedHA(connection, false);
  return usingHASocket(ha, socket => fn({
    command: <R>(operation: string, params: Record<string, unknown>) =>
      socket.command<R>('leapmotor/app/v1/history/' + operation, { device_token: connection.token, params }),
  }), signal);
}

function backendFailure(error: unknown, operation: string): never {
  if (error instanceof BackendError || error instanceof ServiceFailure) throw error;
  if (error instanceof ArchiveError) throw new BackendError(error.code);
  if (error instanceof NetworkError && error.status === 401) throw new BackendError('ha_auth');
  throw new BackendError(operation === 'control/submit' ? 'delivery_unknown' : 'unavailable');
}

/** Fetch bounded package pages using the connection's authenticated transport. */
export async function readBackendPackages(connection: BackendConnection, id: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const endpoint = checked(connection);
  const operation = 'media/packages';
  const params = { vehicle_ref: id, delivery: 'chunks-v1' };
  try {
    if (endpoint.kind === 'server' || endpoint.lan) {
      return await assemblePackages(cursor => send(endpoint, operation, { ...params, ...cursor }, signal), signal);
    }
    const ha = await verifiedHA(endpoint, false);
    return await usingHASocket(ha, socket => assemblePackages(cursor =>
      socket.command('leapmotor/app/v1/' + operation, { device_token: endpoint.token, params: { ...params, ...cursor } }), signal), signal);
  } catch (error) {
    signal?.throwIfAborted();
    return backendFailure(error, operation);
  }
}

async function send<T>(endpoint: Endpoint, operation: string, params: Record<string, unknown>, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (!/^[a-z][a-z0-9_-]*(?:\/[a-z0-9_-]+)*$/.test(operation)) throw new BackendError('invalid_format');
  try {
    if (endpoint.lan) {
      if (endpoint.kind !== 'ha') throw new BackendError('forbidden');
      const reply = await lanRequest(endpoint.url, endpoint.token, operation, params, signal).catch(error => {
        signal?.throwIfAborted();
        if (operation === 'pair' && error instanceof LanDiagnostic) throw new BackendError(error.code);
        throw new BackendError(operation === 'control/submit' ? 'delivery_unknown' : 'lan_transport');
      });
      if (reply.error) throw new BackendError(reply.error.code);
      return reply.result as T;
    }
    if (reservedLanCode(endpoint.token)) throw new BackendError('forbidden');
    if (endpoint.kind === 'server') return await post<T>(endpoint, operation, params, signal);
    const ha = await verifiedHA(endpoint, operation === 'pair');
    return await usingHASocket(ha, socket => socket.command<T>('leapmotor/app/v1/' + operation, {
      device_token: endpoint.token, params,
    }), signal);
  } catch (error) {
    signal?.throwIfAborted();
    return backendFailure(error, operation);
  }
}

export async function requestBackend<T>(connection: BackendConnection, operation: string,
  params: Record<string, unknown> = {}, signal?: AbortSignal) {
  return send<T>(checked(connection), operation, params, signal);
}

// Updating the gateway credential requires a successful read with the same
// device secret. Never re-pair, submit a control, or overwrite a newer session.
export async function renewStudioToken(connection: BackendConnection, input: string, signal?: AbortSignal, recordKey?: string) {
  const studioToken = input.trim();
  if (!connection.studioToken || !studioOrigin(connection.url)) throw new BackendError('studio_address');
  if (!validStudioToken(studioToken)) throw new BackendError('studio_token');
  const candidate = { ...connection, studioToken };
  const cars = backendVehicles(await requestBackend<Vehicle[]>(candidate, 'vehicles', {}, signal));
  if (cars.some(car => recordKey !== undefined
    ? car.grants?.control || car.backendAccess?.historyOnly === false : car.backendAccess?.historyOnly)) {
    throw new BackendError('forbidden');
  }
  return mutate(async () => {
    signal?.throwIfAborted();
    const stored = await readStoredBackend(recordKey);
    signal?.throwIfAborted();
    if (!stored || stored.accountScope !== connection.accountScope || stored.url !== connection.url ||
        stored.token !== connection.token || stored.studioToken !== connection.studioToken) throw new BackendError('conflict');
    const next = recordKey ? updatedList({ ...stored, studioToken, recordKey }, cars)
      : { ...stored, studioToken, vehicles: cars.filter(car => !shareExpired(car)) };
    await secureSet(recordKey ?? key, next);
    return next;
  });
}

// Registered by this installation's native signer. The private key stays on the phone.
const phoneRegistration = registerPlugin<{ registration(): Promise<{ publicKey: string }> }>('DelegatedVehicleBluetooth');

export async function pairBackend(kind: BackendConnection['kind'], input: string, code: string,
  signal?: AbortSignal, purpose?: 'history', lan = false, gateway?: string) {
  if (lan && (kind !== 'ha' || !isLanInvitation(code.trim()))) throw new BackendError('lan_invitation');
  if (!lan && reservedLanCode(code.trim())) throw new BackendError('lan_invitation');
  const studio = kind === 'server' && !lan ? studioAddress(input) : undefined;
  const studioToken = gateway?.trim();
  if (gateway !== undefined && !studio) throw new BackendError('studio_address');
  if (studio && !validStudioToken(studioToken)) throw new BackendError('studio_token');
  if (validStudioToken(code.trim()) && code.trim().length > 24) throw new BackendError('invalid_format');
  const url = studio ?? (lan ? localAddress(input) : backendAddress(input));
  if (lan && typeof globalThis.crypto?.getRandomValues !== 'function') throw new BackendError('lan_crypto');
  const deviceId = secureUUID();
  if (!['server', 'ha'].includes(kind) || !/^[A-Za-z0-9._~-]{6,256}$/.test(code.trim())) throw new BackendError('invalid_format');
  const label = 'LeapMore · ' + Capacitor.getPlatform();
  const endpoint = { kind, url, ...(lan ? { lan: true as const } : {}),
    ...(studioToken && { studioToken, authHeader: studioAuth as typeof studioAuth }) };
  let phoneKey: string | undefined;
  if (!purpose && ['android', 'ios'].includes(Capacitor.getPlatform()) && Capacitor.isPluginAvailable('DelegatedVehicleBluetooth')) {
    const registration = await phoneRegistration.registration().catch(() => undefined);
    if (registration && /^[A-Za-z0-9+/]{122}==$/.test(registration.publicKey)) phoneKey = registration.publicKey;
  }
  signal?.throwIfAborted();
  const claim = (key?: string) => send<{ device_id: string; protocol_version: number; instance_id: string; token: string; auth_header?: unknown }>(
    { ...endpoint, token: lan ? code.trim() : '' }, 'pair', { ...(!lan ? { code: code.trim() } : {}),
      device_id: deviceId, label, ...(purpose ? { purpose } : {}), ...(key ? { phone_key: key } : {}) }, signal);
  // Pre-key servers reject unknown fields before consuming an invitation.
  // No retry on transport failure, denial or an ambiguous reply.
  const result = await claim(phoneKey).catch(error => {
    if (!phoneKey || signal?.aborted || !(error instanceof BackendError) || error.code !== 'invalid_format') throw error;
    return claim();
  });
  if (!result || result.device_id !== deviceId || !validToken(result.token) ||
      (lan ? !isLanDevice(result.token) : reservedLanCode(result.token))) throw new BackendError('invalid_response', true);
  if (studio && result.token === studioToken) throw new BackendError('invalid_response', true);
  if (studio && result.auth_header !== studioAuth) throw new BackendError('studio_version', true);
  if (kind === 'server' && result.auth_header !== undefined && result.auth_header !== studioAuth) {
    throw new BackendError('invalid_response', true);
  }
  const paired: Endpoint = { ...endpoint, token: result.token,
    ...(kind === 'server' && result.auth_header === studioAuth && { authHeader: studioAuth }) };
  if (result.protocol_version !== 1 || !validId(result.instance_id)) {
    void send(paired, 'devices/revoke', { device_id: deviceId }).catch(() => {});
    throw new BackendError('invalid_response', true);
  }
  const connection: BackendConnection = { ...paired, instanceId: result.instance_id, deviceId, label,
    accountScope: scopeOf(result.instance_id, deviceId), vehicles: [] };
  try {
    const list = backendVehicles(await requestBackend<Vehicle[]>(connection, 'vehicles', {}, signal));
    if (list.some(car => purpose
      ? car.grants?.control || car.backendAccess?.historyOnly === false
      : car.backendAccess?.historyOnly)) throw new BackendError('forbidden');
    connection.vehicles = list.filter(vehicle => !shareExpired(vehicle) && (!purpose || vehicle.grants?.mileage));
    if (!connection.vehicles.length) throw new BackendError('vehicle_unavailable');
    signal?.throwIfAborted();
    return connection;
  } catch (error) {
    // Pairing was consumed. Best effort to remove a device the phone will never remember.
    void requestBackend(connection, 'devices/revoke', { device_id: deviceId }).catch(() => {});
    signal?.throwIfAborted();
    throw new BackendError(error instanceof BackendError ? error.code : 'invalid_response', true);
  }
}
