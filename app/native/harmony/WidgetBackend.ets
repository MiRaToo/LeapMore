import { util, url } from '@kit.ArkTS';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { rcp } from '@kit.RemoteCommunicationKit';
import { Vault } from '../plugins/LeapNative';

interface DeviceGrants { control: boolean; mileage?: boolean; location?: boolean; }
interface DeviceCar { id: string; vin: string; grants: DeviceGrants; shared?: boolean; shareExpiresAt?: number; }
interface Connection {
  kind: string; url: string; token: string; instanceId: string; deviceId: string; accountScope: string; vehicles: DeviceCar[]; lan?: boolean;
  authHeader?: string;
  studioToken?: string;
}
interface LANPlain { ts: number; op: string; params: Record<string, Object>; }
interface LANPacket { id?: string; iv: string; data: string; }
interface RequestBody { operation: string; params: Record<string, Object>; }
interface HARequest { device_token: string; params: Record<string, Object>; }
interface HACredentials { origin: string; access: string; refresh?: string; client?: string; expiresAt?: number; }
interface HARefresh { access_token: string; refresh_token?: string; expires_in: number; }
interface ResponseBody { status: number; body: string; }
interface ReplyError { code: string; reason?: string; }
interface Envelope { result?: Object; error?: ReplyError; }
interface SelectedState {
  vehicleId: string; vin?: string; updatedAt: number; receivedAt?: number; reportedAt?: number; recordingFallbackAt?: number;
  controlAllowed: boolean; locationAllowed: boolean; mileageAllowed: boolean; freshness: string; charging: string;
  climateOn?: boolean; locked?: boolean; trunkOpen?: boolean; stationaryGear?: boolean; isDriving?: boolean;
  speedKmh?: number; climateTempC?: number; climateFan?: number; climateMode?: string; tirePressureKpa: number[];
}
interface SelectedCar extends DeviceCar {
  nickname: string; model: string; year: number; carType: string; commandRights: string[]; abilities?: string[]; source: string;
}
interface Receipt { vehicleId: string; vin: string; commandId: number; msgId: string; sentAt: number; before: SelectedState; }
const decoder = util.TextDecoder.create('utf-8');
const encoder = new util.TextEncoder();
const base64 = new util.Base64Helper();
const haKey = 'ha-credential';
const serverAuthHeader = 'X-LeapMore-Authorization';
const studioFailure = '{"error":{"code":"studio_auth"}}';
const invalidResponse = '{"error":{"code":"invalid_response"}}';
function studioOrigin(connection: Connection): boolean {
  return typeof connection.url === 'string' &&
    /^https:\/\/studio-[a-z0-9](?:[a-z0-9-]{0,54}[a-z0-9])?\.api-inference\.modelscope\.net$/.test(connection.url);
}
const haFailure = '{"error":{"code":"ha_auth"}}';
const denied = '{"error":{"code":"forbidden"}}';
const unavailable = '{"error":{"code":"unavailable"}}';

function isLANBase(base: string): boolean {
  if (typeof base !== 'string' || !base.startsWith('http://') || base.length > 266) return false;
  if (base.startsWith('http://[')) {
    const match = /^http:\/\/\[([0-9a-f:]{2,39})\](?::([1-9][0-9]{0,4}))?$/.exec(base);
    if (!match || (match[2] && Number(match[2]) > 65535)) return false;
    try {
      const host = url.URL.parseURL(base).hostname.replace(/^\[|\]$/g, '');
      return host === match[1] && !/^(?:::$|::ffff:|ff[0-9a-f]{2}:)/.test(host);
    } catch { return false; }
  }
  const parts = base.substring(7).split(':');
  if (parts.length > 2 || (parts.length === 2 &&
      (!/^[1-9][0-9]{0,4}$/.test(parts[1]) || Number(parts[1]) > 65535))) return false;
  if (parts[0].length > 253) return false;
  const ip = parts[0].split('.');
  if (/^[a-z]/.test(ip[ip.length - 1])) {
    return ip.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
  }
  if (ip.length !== 4 || !ip.every(value => /^(0|[1-9][0-9]{0,2})$/.test(value) && Number(value) <= 255)) return false;
  const first = Number(ip[0]);
  return first > 0 && first < 224;
}

function decodePacket(value: string): Uint8Array {
  if (typeof value !== 'string') throw new Error('unavailable');
  const bytes = base64.decodeSync(value);
  if (base64.encodeToStringSync(bytes) !== value) throw new Error('unavailable');
  return bytes;
}

async function lanRequest(connection: Connection, req: RequestBody, deadline: number,
  valid: () => Promise<boolean>): Promise<ResponseBody> {
  const fields = connection.token.split('.');
  const id = fields[1];
  const raw = new Uint8Array(32);
  for (let i = 0; i < raw.length; i++) raw[i] = Number.parseInt(fields[2].substring(i * 2, i * 2 + 2), 16);
  const key = await cryptoFramework.createSymKeyGenerator('AES256').convertKey({ data: raw });
  const nonce = cryptoFramework.createRandom().generateRandomSync(12).data;
  const iv = base64.encodeToStringSync(nonce);
  const encrypt = cryptoFramework.createCipher('AES256|GCM|NoPadding');
  const seal: cryptoFramework.GcmParamsSpec = { algName: 'GcmParamsSpec', iv: { data: nonce },
    aad: { data: encoder.encodeInto('LeapMore/lan/v1/request/' + id) }, authTag: { data: new Uint8Array(16) } };
  await encrypt.init(cryptoFramework.CryptoMode.ENCRYPT_MODE, key, seal);
  const plain: LANPlain = { ts: Date.now(), op: req.operation, params: req.params };
  // CryptoFramework appends the 16-byte GCM tag on encryption, and takes it
  // separately in GcmParamsSpec on decryption.
  const bytes = (await encrypt.doFinal({ data: encoder.encodeInto(JSON.stringify(plain)) })).data;
  const packet: LANPacket = { id: id, iv: iv, data: base64.encodeToStringSync(bytes) };
  const body = JSON.stringify(packet);
  if (body.length > 160 * 1024 || !await valid()) throw new Error('unavailable');
  const response = await post(connection.url + '/api/leapmotor/lan/v1', body, deadline, undefined, true);
  if (response.status !== 200) throw new Error('unavailable');
  const reply = JSON.parse(response.body) as LANPacket;
  const responseIV = decodePacket(reply.iv);
  const data = decodePacket(reply.data);
  if (Object.keys(reply).length !== 2 || responseIV.length !== 12 || reply.iv === iv || data.length <= 16)
    throw new Error('unavailable');
  const decrypt = cryptoFramework.createCipher('AES256|GCM|NoPadding');
  const open: cryptoFramework.GcmParamsSpec = { algName: 'GcmParamsSpec', iv: { data: responseIV },
    aad: { data: encoder.encodeInto('LeapMore/lan/v1/response/' + id + '/' + iv) },
    authTag: { data: data.slice(data.length - 16) } };
  await decrypt.init(cryptoFramework.CryptoMode.DECRYPT_MODE, key, open);
  const result = await decrypt.doFinal({ data: data.slice(0, data.length - 16) });
  return { status: 200, body: decoder.decodeToString(result.data) };
}

function projectState(raw: SelectedState, target: string[]): SelectedState {
  if (raw.vehicleId !== target[1] || (raw.vin !== undefined && raw.vin !== target[2]) ||
      typeof raw.locationAllowed !== 'boolean' || typeof raw.mileageAllowed !== 'boolean' ||
      typeof raw.controlAllowed !== 'boolean') throw new Error('forbidden');
  return { vehicleId: raw.vehicleId, updatedAt: raw.updatedAt, receivedAt: raw.receivedAt, reportedAt: raw.reportedAt,
    recordingFallbackAt: raw.recordingFallbackAt, freshness: raw.freshness, charging: raw.charging,
    controlAllowed: raw.controlAllowed, mileageAllowed: false, locationAllowed: false, tirePressureKpa: [],
    climateOn: raw.climateOn, locked: raw.locked, trunkOpen: raw.trunkOpen, stationaryGear: raw.stationaryGear,
    isDriving: raw.isDriving, speedKmh: raw.speedKmh, climateTempC: raw.climateTempC,
    climateFan: raw.climateFan, climateMode: raw.climateMode };
}

function strings(values: string[]): string[] {
  if (!Array.isArray(values) || !values.every(value => typeof value === 'string')) throw new Error('invalid');
  return values;
}

function project(request: RequestBody, raw: Object, target: string[]): Object {
  if (request.operation === 'vehicles') {
    const vehicles = raw as SelectedCar[];
    const cars = vehicles.filter(car => car.id === target[1] && car.vin === target[2]);
    if (cars.length !== 1 || cars[0].grants.control !== true) throw new Error('forbidden');
    const car = cars[0];
    const grants: DeviceGrants = { control: true, mileage: false, location: false };
    const selected: SelectedCar = { id: car.id, vin: car.vin, nickname: '', source: 'live',
      carType: car.carType, model: car.model, year: car.year, commandRights: strings(car.commandRights),
      abilities: strings(car.abilities ?? []), shared: car.shared === true, grants: grants };
    if (car.shareExpiresAt !== undefined) selected.shareExpiresAt = car.shareExpiresAt;
    return [selected];
  }
  if (request.operation === 'state') return projectState(raw as SelectedState, target);
  if (request.operation === 'control/submit') {
    const row = raw as Receipt;
    if (row.vehicleId !== target[1] || row.vin !== target[2] || row.msgId !== request.params['request_id'] ||
        !Number.isSafeInteger(row.commandId) || !Number.isSafeInteger(row.sentAt)) throw new Error('invalid');
    const receipt: Receipt = { msgId: row.msgId, commandId: row.commandId, sentAt: row.sentAt, vehicleId: row.vehicleId,
      vin: row.vin, before: projectState(row.before, target) };
    return receipt;
  }
  if (request.operation === 'control/status' && ['confirmed', 'failed', 'pending'].includes(raw as string)) return raw;
  throw new Error('invalid');
}

async function post(address: string, body: string, deadline: number, token?: string, lan: boolean = false,
  connection?: Connection): Promise<ResponseBody> {
  const timeout = deadline - Date.now();
  if (timeout <= 0) throw new Error('expired');
  const headers: rcp.RequestHeaders = { 'Content-Type': token || lan ? 'application/json' : 'application/x-www-form-urlencoded' };
  const serverHeader = connection?.kind === 'server' && connection.authHeader === serverAuthHeader;
  if (token) headers[serverHeader ? serverAuthHeader : 'Authorization'] = 'Bearer ' + token;
  if (connection && serverHeader && studioOrigin(connection) && connection.studioToken) {
    headers.Authorization = 'Bearer ' + connection.studioToken;
  }
  const config: rcp.Configuration = { transfer: {
    autoRedirect: false, timeout: { connectMs: timeout, transferMs: timeout }
  } };
  if (lan) config.proxy = 'no-proxy';
  // Each request has a fresh session with no cookies or cookieRepository.
  const transport = rcp.createSession({ requestConfiguration: config });
  try {
    const response = await transport.fetch(new rcp.Request(address, 'POST', headers, body));
    if (response.statusCode >= 300 && response.statusCode < 400) throw new Error('redirect');
    return { status: response.statusCode, body: response.body && response.body.byteLength <= 2_000_000 ?
      decoder.decodeToString(new Uint8Array(response.body)) : '' };
  } finally { transport.close(); }
}

async function access(origin: string, vault: Vault, deadline: number): Promise<string> {
  const previous = await vault.get(haKey);
  if (!previous) return '';
  const auth = JSON.parse(previous) as HACredentials;
  if (auth.origin !== origin) return '';
  if (auth.expiresAt === undefined || auth.expiresAt > Date.now() + 15000) return auth.access;
  if (!auth.refresh || !auth.client) return '';
  const response = await post(origin + '/auth/token', 'grant_type=refresh_token&refresh_token=' +
    encodeURIComponent(auth.refresh) + '&client_id=' + encodeURIComponent(auth.client), deadline);
  if (response.status !== 200) return '';
  const next = JSON.parse(response.body) as HARefresh;
  if (!next.access_token || !Number.isFinite(next.expires_in) || next.expires_in <= 0) return '';
  auth.access = next.access_token;
  auth.expiresAt = Date.now() + next.expires_in * 1000;
  auth.refresh = next.refresh_token ?? auth.refresh;
  return await vault.replaceSession(previous, JSON.stringify(auth), haKey) ? auth.access : '';
}

// The JS worker receives the result envelope only. Credentials stay in the native vault.
export async function sendBackend(raw: string, target: string[], session: string, vault: Vault,
  deadline: number, valid: () => Promise<boolean>, purpose: string = 'widget'): Promise<string> {
  let lan = false;
  let studio = false;
  try {
    if (!session || !await valid()) return denied;
    const connection = JSON.parse(session) as Connection;
    const req = JSON.parse(raw) as RequestBody;
    const base = connection.url;
    studio = studioOrigin(connection);
    if ((connection.studioToken !== undefined || studio) && (!studio || connection.kind !== 'server' ||
        connection.lan !== undefined || connection.authHeader !== serverAuthHeader ||
        typeof connection.studioToken !== 'string' || !/^ms-[A-Za-z0-9._~-]{10,512}$/.test(connection.studioToken) ||
        connection.studioToken === connection.token)) return denied;
    lan = connection.lan === true;
    if (lan) {
      if (connection.kind !== 'ha' || !isLANBase(base) || typeof connection.token !== 'string' ||
          !/^lmd1\.[a-f0-9]{32}\.[a-f0-9]{64}$/.test(connection.token)) return denied;
    } else {
      if (connection.lan !== undefined || /^lm[id]1\./i.test(connection.token)) return denied;
      if (connection.kind === 'server' && connection.authHeader !== undefined && connection.authHeader !== serverAuthHeader) return denied;
      const address = url.URL.parseURL(base);
      if (address.protocol !== 'https:' || !address.hostname || address.username || address.password ||
          /[?#\\]/.test(base) || /%2f|%5c/i.test(base) ||
          !['ha', 'server'].includes(connection.kind) || !/^[a-zA-Z0-9._~-]{24,512}$/.test(connection.token)) return denied;
    }
    if (target[0] !== connection.accountScope ||
        target[0] !== 'backend:' + encodeURIComponent(connection.instanceId) + ':' + encodeURIComponent(connection.deviceId) ||
        !(purpose === 'recording' ? req.operation === 'state' :
          purpose === 'key' ? ['bluetooth/complete', 'bluetooth/status', 'bluetooth/authorize'].includes(req.operation) :
          purpose === 'widget' && ['vehicles', 'state', 'control/submit', 'control/status'].includes(req.operation)) ||
        (req.operation === 'vehicles' ? Object.keys(req.params).length !== 0 : req.params['vehicle_ref'] !== target[1]) ||
        (req.operation === 'control/submit' && req.params['vin'] !== target[2])) return denied;
    const cars = connection.vehicles.filter(car => car.id === target[1] && car.vin === target[2]);
    if (cars.length !== 1 || (purpose === 'recording' ? cars[0].grants.mileage !== true : cars[0].grants.control !== true)) return denied;
    const expires = cars[0].shareExpiresAt ?? 0;
    if (cars[0].shared && expires !== 0 && (!Number.isFinite(expires) || expires <= Date.now())) return denied;
    const ha = connection.kind === 'ha';
    let response: ResponseBody;
    if (lan) {
      response = await lanRequest(connection, req, deadline, valid);
    } else {
      const bearer = ha ? await access(base, vault, deadline) : connection.token;
      if (!bearer) return haFailure;
      if (!await valid()) return denied;
      const haBody: HARequest = { device_token: connection.token, params: req.params };
      response = await post(base + (ha ? '/api/leapmotor/app/v1/' : '/api/v1/') + req.operation,
        ha ? JSON.stringify(haBody) : JSON.stringify(req.params), deadline, bearer, false, connection);
    }
    if (!await valid()) return denied;
    if (ha && response.status === 401 && !response.body.startsWith('{')) return haFailure;
    let reply: Envelope;
    try { reply = JSON.parse(response.body) as Envelope; }
    catch {
      if (studio && (response.status === 401 || response.status === 403)) return studioFailure;
      if (studio && response.status >= 200 && response.status < 300) return invalidResponse;
      return lan || studio ? unavailable : '';
    }
    if (studio) {
      const code = reply?.error?.code;
      if ((response.status === 401 || response.status === 403) &&
          (typeof code !== 'string' || !['unauthorized', 'forbidden', 'history_only'].includes(code))) return studioFailure;
      if (response.status >= 200 && response.status < 300 &&
          (reply?.error !== undefined ? !code || typeof code !== 'string' || reply.result !== undefined :
          reply?.result === undefined || reply.result === null)) return invalidResponse;
    }
    if (lan && (Object.keys(reply).length !== 1 || (reply.result === undefined && typeof reply.error?.code !== 'string')))
      return unavailable;
    if (reply.error) {
      const code = purpose === 'key' && reply.error.code === 'delivery_unknown' && reply.error.reason === 'bluetooth_signature'
        ? 'bluetooth_signature' : reply.error.code;
      if (typeof code !== 'string' || !['unauthorized', 'forbidden', 'history_only', 'vehicle_unavailable', 'upstream_auth', 'stale_state',
        'expired', 'pin_rejected', 'pin_unset', 'pin_locked', 'rate_limited', 'conflict', 'unsupported', 'invalid_format',
        'binding_mismatch', 'bluetooth_signature', 'bluetooth_address', 'bluetooth_not_sent', 'delivery_unknown'].includes(code)) return '';
      const error: Envelope = { error: { code: code } };
      return JSON.stringify(error);
    }
    if (response.status === 401) return ha ? haFailure : '{"error":{"code":"unauthorized"}}';
    if (response.status < 200 || response.status >= 300 || reply.result === undefined) return studio ? unavailable : '';
    // Native recording and issuance have their own strict decoders. A card
    // may only see the narrow, location-free widget projection.
    const envelope: Envelope = { result: purpose === 'widget' ? project(req, reply.result, target) : reply.result };
    return JSON.stringify(envelope);
  } catch { return lan || studio ? unavailable : ''; }
}
