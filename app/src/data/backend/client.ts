import { secureUUID } from '../../platform/secureUUID.ts';
import { Capacitor } from '@capacitor/core';
import md5 from 'blueimp-md5';
import { CarModelNotProvided, CarPictureOnly, type LiveVehicleClient } from '../cloud/LiveClient';
import { CloudRateLimited } from '../cloud/polling';
import { encodeRemote, matchesReportedCommand, OperationPinRejected, RemoteCommandError, type RemoteCommand } from '../cloud/remote';
import { observeRead, startReadTrace, transportFacts } from '../cloud/stateReadTrace';
import type { StateIdentity } from '../cloud/stateIdentity';
import type { ControlResult } from '../cloud/controlReceipts';
import { BackendError, readBackendPackages, requestBackend, type BackendConnection } from '../ha/backend';
import { energyRankOf } from '../energyRank';
import { parkingPhotoSupport } from '../parkingPhoto';
import { readSetting, saveSetting } from '../localDatabase';
import type { ModelTrace } from '../modelDiagnostics';
import { ServiceFailure } from '../serviceFailure';
import { DeviceControlGuard, deviceControlOf, untilAbort } from './deviceAccess';
import { freshCommandReport } from './commandFeedback';
import { PackageFailure, packageModel, packageProblems } from './packages.ts';
import type { Capability, Vehicle } from '../types';
import { backendVehicles, backendState, backendCapabilities, backendChargeRight, commandPayload, imageSource, shareExpired, keyDiscoveryHint,
  type BackendState, type BackendIssue, type PendingCommand } from './protocol';

// Keep the direct implementation and the backend adapter structurally in sync.
export type VehicleService = Omit<LiveVehicleClient, 'vehicleIdentityMatchesLogin'> & { readonly vehicleIdentityMatchesLogin: boolean | undefined };
type Reply<K extends keyof LiveVehicleClient> = LiveVehicleClient[K] extends (...args: never[]) => Promise<infer V> ? V : never;
type Receipt = Reply<'sendCommand'>;
type Manifest = Reply<'get3DManifest'>;
type Identity = { identity: StateIdentity; region?: 'default' | 'regional'; matches?: boolean };

const invalid = () => new ServiceFailure('response');
const rejectedControls = new Set(['unauthorized', 'ha_auth', 'studio_auth', 'upstream_auth', 'forbidden', 'vehicle_unavailable',
  'pin_locked', 'pin_unset', 'stale_state', 'conflict', 'unsupported', 'expired', 'invalid_format', 'rate_limited']);

function packageBytes(value: string, problem: 'viewer' | 'source') {
  if (typeof value !== 'string' || !value || value.length > 240_000_000) throw new PackageFailure(problem);
  let binary: string;
  try { binary = atob(value); } catch { throw new PackageFailure(problem); }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

export class BackendVehicleClient implements VehicleService {
  private supportsViews = true;
  private readonly connection: BackendConnection;
  private readonly onIssue: (issue: BackendIssue, id?: string) => void;
  private vehicles: Vehicle[];
  readonly deviceControl = new DeviceControlGuard();
  private readonly identityMatches = new Map<string, boolean>();
  // Only the live feedback loop owns these requests. Resume and reconnect
  // recover unfinished requests from storage after that loop has stopped.
  private readonly activeCommands = new Map<string, {
    id: string; vin: string; signal: AbortSignal; command: RemoteCommand; receipt?: Receipt;
  }>();
  constructor(connection: BackendConnection, onIssue: (issue: BackendIssue, id?: string) => void = () => {}) {
    this.connection = connection;
    this.vehicles = connection.vehicles;
    this.onIssue = onIssue;
  }

  private vehicle(id: string, vin?: string) {
    const vehicle = this.vehicles.find(item => item.id === id);
    if (!vehicle || vin !== undefined && vehicle.vin !== vin || shareExpired(vehicle)) {
      throw new RemoteCommandError('当前车辆授权已失效，请刷新车辆列表。');
    }
    return this.deviceControl.restrict(vehicle);
  }

  private call<T>(op: string, id?: string, params: Record<string, unknown> = {}, signal?: AbortSignal, timeoutMs?: number) {
    return this.authorized(op, id, current => requestBackend<T>(this.connection, op, id ? { ...params, vehicle_ref: id } : params, current),
      signal, timeoutMs);
  }

  private async authorized<T>(op: string, id: string | undefined, execute: (current: AbortSignal) => Promise<T>,
    signal?: AbortSignal, timeoutMs?: number) {
    signal?.throwIfAborted();
    if (id && op.startsWith('media/') && this.vehicle(id).backendAccess?.media === false) throw new BackendError('forbidden');
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal?.addEventListener('abort', cancel, { once: true });
    const timer = timeoutMs && setTimeout(cancel, timeoutMs);
    try {
      const pending = execute(controller.signal);
      // Native reads can outlive cancellation. Stop waiting before they can
      // delay a newer poll, without changing delivery handling for writes.
      const response = op === 'state' || op === 'vehicles' || op === 'devices/access'
        ? await untilAbort(controller.signal, pending) : await pending;
      controller.signal.throwIfAborted();
      return response;
    } catch (error) {
      signal?.throwIfAborted();
      if (controller.signal.aborted) throw new ServiceFailure('timeout');
      if (!(error instanceof BackendError)) throw error;
      const code = error.code;
      if (code === 'ha_auth' || code === 'studio_auth' || code === 'unauthorized' || code === 'upstream_auth' || code === 'vehicle_unavailable') this.onIssue(code, id);
      if (code === 'pin_rejected') throw new OperationPinRejected('车辆操作密码错误，请重新输入。');
      if (op !== 'control/status' && op.startsWith('control/') && rejectedControls.has(code)) throw new RemoteCommandError(error.message);
      if (code === 'rate_limited') throw new CloudRateLimited();
      throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
    }
  }

  async getVehicles(timeoutMs = 9_000, signal?: AbortSignal) {
    const started = this.deviceControl.revision;
    const vehicles = backendVehicles(await this.call<Vehicle[]>('vehicles', undefined, {}, signal, timeoutMs));
    signal?.throwIfAborted();
    this.vehicles = this.deviceControl.reconcile(vehicles.filter(vehicle => !shareExpired(vehicle) && !vehicle.backendAccess?.historyOnly), started);
    return this.vehicles;
  }

  async setPowertrain(id: string, vin: string, preference: 'auto' | 'bev' | 'reev',
    expected: 'auto' | 'bev' | 'reev') {
    const car = this.vehicle(id, vin);
    if (car.powertrainWritable !== true || !car.grants?.mileage || car.backendAccess?.historyOnly)
      throw new BackendError('forbidden');
    const reply = await this.call<{ preference?: unknown }>('settings/powertrain', id, { preference, expected }, undefined, 9_000);
    if (reply?.preference !== preference) throw new BackendError('invalid_response');
  }

  async getDeviceControl(id: string, vin: string, signal: AbortSignal) {
    const car = this.vehicle(id, vin);
    if (car.backendAccess?.historyOnly) throw new BackendError('forbidden');
    try {
      const reply = await this.call<unknown>('devices/access', id, {}, signal, 4_000);
      signal.throwIfAborted();
      this.vehicle(id, vin);
      const allowed = deviceControlOf(reply, id);
      if (allowed === undefined) throw invalid();
      this.deviceControl.record(car, allowed);
      return allowed;
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof BackendError) {
        if (['unsupported', 'unknown_command', 'not_found'].includes(error.code)) return null;
        if (error.code === 'forbidden') this.deviceControl.record(car, false);
      }
      throw error;
    }
  }

  getState(vehicleId: string, timeoutMs = 20_000) {
    return this.readState(vehicleId, true, undefined, timeoutMs);
  }

  endView(vehicleId: string, viewId: string) {
    if (!this.supportsViews) return;
    // Backgrounding can suspend the network. The server also expires the view
    // independently. A late reply must never invalidate a new session.
    void requestBackend(this.connection, 'state', { vehicle_ref: vehicleId, end_view: viewId }).catch(() => {});
  }

  async readState(vehicleId: string, refresh: boolean, signal?: AbortSignal, timeoutMs = 20_000, viewId?: string) {
    const vehicle = this.vehicle(vehicleId);
    const started = Date.now();
    try {
      const read = (view?: string) => this.call<BackendState>('state', vehicleId,
        view ? { refresh, view_id: view } : { refresh }, signal, timeoutMs);
      const requested = this.supportsViews ? viewId : undefined;
      const response = await read(requested).catch(error => {
        // Older v1 servers reject unknown fields. Retry the read only.
        if (!requested || signal?.aborted || !(error instanceof BackendError) ||
            !['invalid_format', 'unsupported'].includes(error.code)) throw error;
        this.supportsViews = false;
        return read();
      });
      const state = backendState(response, this.vehicle(vehicleId, vehicle.vin));
      observeRead(this.connection.accountScope, vehicle.vin, () => ({ operation: 'vehicle-state',
        source: this.connection.kind, durationMs: Date.now() - started, refresh, freshness: state.freshness }));
      return state;
    } catch (error) {
      observeRead(this.connection.accountScope, vehicle.vin, () => ({ operation: 'vehicle-state',
        source: this.connection.kind, durationMs: Date.now() - started, ...transportFacts(error) }));
      throw error;
    }
  }

  async getCapabilities(id: string, signal?: AbortSignal) {
    const vehicle = this.vehicle(id);
    const rows = await this.call<Capability[]>('capabilities', id, {}, signal);
    return backendCapabilities(rows, this.vehicle(id, vehicle.vin));
  }

  beginReadDiagnostics(vin: string) { return startReadTrace(this.connection.accountScope, vin); }
  get vehicleIdentityMatchesLogin() { return this.vehicles.length === 1 ? this.identityMatchesFor(this.vehicles[0].id) : undefined; }
  identityMatchesFor(id: string) { return this.identityMatches.get(id); }
  async readIdentity(id: string, identity?: StateIdentity) {
    const result = await this.call<Identity>('diagnostics/read_identity', id, identity ? { identity } : {});
    if (!result || !['login', 'vehicle'].includes(result.identity) || identity && result.identity !== identity) throw invalid();
    if (typeof result.matches === 'boolean') this.identityMatches.set(id, result.matches);
    else this.identityMatches.delete(id);
    return result;
  }
  async diagnosticRegion(vin: string) {
    const vehicle = this.vehicles.find(item => item.vin === vin);
    if (!vehicle) throw invalid();
    const { region } = await this.readIdentity(vehicle.id);
    return { result: region === 'default' ? '后端使用默认车况服务' : region === 'regional' ? '后端使用区域车况服务' : '后端未提供区域信息' };
  }
  bluetoothStatus(id: string, signal?: AbortSignal, recovery = false) {
    const access = this.vehicle(id).backendAccess;
    return this.call<{ enrollment: 'unsupported' | 'available'; reason?: string }>('bluetooth/status', id, {
      ...(access?.keyValidity === 'vehicle-v1' && { validity: access.keyValidity }),
      ...(recovery && access?.keyRecovery === 'manual-v1' && { recovery: 'manual-v1' }),
    }, signal);
  }
  bluetoothAuthorization(id: string, request: { purpose: 'enroll' | 'continue'; request_id: string; grant_id: string; recovery_id?: string }, signal: AbortSignal) {
    const vehicle = this.vehicle(id);
    if (vehicle.backendAccess?.historyOnly !== false ||
        vehicle.backendAccess.bluetoothStatus !== true || vehicle.grants?.control !== true ||
        !vehicle.commandRights?.includes('110')) throw new BackendError('forbidden');
    return this.call<unknown>('bluetooth/authorize', id, {
      request_id: request.request_id, purpose: request.purpose, grant_id: request.grant_id,
      ...(vehicle.backendAccess.keyValidity === 'vehicle-v1' && { validity: vehicle.backendAccess.keyValidity }),
      ...(request.recovery_id && { recovery_id: request.recovery_id }),
      ...keyDiscoveryHint(vehicle, Capacitor.getPlatform(), request.purpose),
    }, signal, 25_000);
  }
  async getBluetoothKey(): Promise<never> {
    throw new RemoteCommandError('尚未验证此手机的蓝牙钥匙绑定，无法开通。');
  }

  async getCarPictures(id: string, signal?: AbortSignal) {
    const urls = await this.call<string[]>('media/pictures', id, {}, signal);
    if (!Array.isArray(urls) || !urls.every(imageSource)) throw invalid();
    return urls;
  }
  async get3DInfo(id: string) {
    const { data, picture } = await this.get3DManifest(id);
    return { modelType: Number(data.modelType || 0), previewUrl: picture.urls[0] ?? null };
  }
  async getPictureManifest(id: string, signal?: AbortSignal) { return (await this.get3DManifest(id, undefined, 'picture', signal)).picture; }
  async get3DManifest(id: string, trace?: ModelTrace, purpose: 'model' | 'picture' = 'model', signal?: AbortSignal): Promise<Manifest> {
    trace?.('key');
    const { data, picture } = await this.call<Pick<Manifest, 'data' | 'picture'>>('media/manifest', id, { purpose }, signal);
    if (!data || !Array.isArray(picture?.urls) || !picture.urls.every(imageSource)) throw invalid();
    const { vin, carType } = this.vehicle(id);
    const model = data.modelParam as Record<string, unknown> | undefined;
    trace?.('manifest', { modelType: Number(data.modelType) || undefined,
      hasCarType: !!(model?.carType ?? picture.carType), hasYear: !!(model?.year ?? picture.year) });
    return { data, picture, vin, carType, userId: this.connection.accountScope };
  }
  async get3DPackages(id: string, trace?: ModelTrace, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const { data, picture } = await this.get3DManifest(id, trace, 'model', signal);
    signal?.throwIfAborted();
    if (Number(data.modelType) === 2 || !Number(data.modelType) && picture.urls.length) {
      trace?.('pictureOnly');
      throw new CarPictureOnly(picture);
    }
    if (Number(data.modelType) === 1 || !Number(data.modelType) && !data.modelParam && !data.modelVersion) {
      trace?.('noModel');
      throw new CarModelNotProvided();
    }
    trace?.('packages');
    const download = data.packageDelivery === 'chunks-v1'
      ? this.authorized('media/packages', id, current => readBackendPackages(this.connection, id, current), signal)
      : this.call<{ h5: string; src: string; modelParam: Record<string, unknown> }>('media/packages', id, {}, signal)
        .then(reply => {
          const modelParam = packageModel(reply?.modelParam);
          return { h5: packageBytes(reply.h5, 'viewer'), src: packageBytes(reply.src, 'source'), modelParam };
        });
    const reply = await download.catch(async error => {
      if (error instanceof BackendError && error.code === 'picture_only') {
        trace?.('pictureOnly');
        throw new CarPictureOnly(picture.urls.length ? picture : await this.getPictureManifest(id, signal));
      }
      if (error instanceof BackendError && error.code === 'no_model') {
        trace?.('noModel');
        throw new CarModelNotProvided();
      }
      if (error instanceof PackageFailure) trace?.('packageError', { packageProblem: error.problem, part: error.part });
      else if (error instanceof BackendError && Object.hasOwn(packageProblems, error.code)) {
        trace?.('packageError', { packageProblem: error.code as keyof typeof packageProblems });
      }
      throw error;
    });
    trace?.('received', { bytes: reply.h5.byteLength + reply.src.byteLength });
    return reply;
  }
  async getParkingPhoto(id: string, signal?: AbortSignal) {
    const vehicle = this.vehicle(id);
    if (!vehicle.grants?.location || !vehicle.backendAccess?.media || vehicle.backendAccess.historyOnly) throw new BackendError('forbidden');
    if (parkingPhotoSupport(vehicle) === false) return { url: null, uploadTime: null };
    const photo = await this.call<Reply<'getParkingPhoto'>>('media/parking', id, {}, signal);
    if (!photo || photo.url !== null && !imageSource(photo.url) || photo.uploadTime !== null && !Number.isFinite(photo.uploadTime)) throw invalid();
    return photo;
  }

  async verifyOperationPin(id: string, vin: string, pin: string, signal: AbortSignal) {
    if (!this.vehicle(id, vin).grants?.control) throw new RemoteCommandError('车辆控制未授权。');
    const result = await this.call<{ verified: boolean }>('control/verify', id, { pin, vin }, signal);
    if (result?.verified !== true) throw new OperationPinRejected('车辆操作密码未通过验证。');
  }

  // Persist only a request identifier and time. Recovery can check a receipt but cannot reconstruct a command.
  private pendingKey(id: string) { return 'backend.pending.' + md5(JSON.stringify([this.connection.accountScope, id])); }
  private pending(id: string) {
    const rows = readSetting<PendingCommand[]>(this.pendingKey(id), []);
    return Array.isArray(rows) ? rows.filter(row => /^[\da-f-]{36}$/i.test(row?.requestId) &&
      Number.isSafeInteger(row.submittedAt) && row.submittedAt > 0 && Date.now() - row.submittedAt < 86_400_000) : [];
  }
  private discard(id: string, requestId: string) {
    try { saveSetting(this.pendingKey(id), this.pending(id).filter(row => row.requestId !== requestId)); }
    catch { /* The next online check will read the same receipt. */ }
  }
  async sendCommand(...[id, command, pin, signal, preparing, pinVerified, expectedVin]: Parameters<LiveVehicleClient['sendCommand']>): Promise<Receipt> {
    signal.throwIfAborted();
    const vehicle = this.vehicle(id, expectedVin);
    if (!vehicle.grants?.control) throw new RemoteCommandError('车辆控制未授权。');
    if (command.kind === 'charge' && !backendChargeRight(vehicle, 'health' in command ? 'healthCharging' : 'charge')) {
      throw new RemoteCommandError('此项充电操作未授权。');
    }
    const pending = { requestId: secureUUID(), submittedAt: Date.now() };
    const params = commandPayload(vehicle, command, pin, pending);
    try { saveSetting(this.pendingKey(id), [...this.pending(id).slice(-15), pending]); }
    catch { throw new RemoteCommandError('无法保存回执编号，本次操作未发送。'); }
    try { preparing(); } catch (error) { this.discard(id, pending.requestId); throw error; }
    const active = { id, vin: vehicle.vin, signal, command };
    this.activeCommands.set(pending.requestId, active);
    try {
      const receipt = await this.call<Omit<Receipt, 'userId' | 'base'>>('control/submit', id, params, signal);
      if (receipt?.msgId !== pending.requestId || receipt.vehicleId !== id || receipt.vin !== vehicle.vin || !Number.isSafeInteger(receipt.sentAt)) throw invalid();
      const before = backendState(receipt.before, this.vehicle(id, expectedVin));
      await pinVerified?.();
      const accepted = { ...receipt, before, userId: this.connection.accountScope, base: this.connection.url };
      this.activeCommands.set(pending.requestId, { ...active, receipt: accepted });
      return accepted;
    } catch (error) {
      this.activeCommands.delete(pending.requestId);
      if (error instanceof RemoteCommandError) this.discard(id, pending.requestId);
      throw error;
    }
  }
  private async status(id: string, requestId: string, signal?: AbortSignal) {
    const result = await this.call<ControlResult>('control/status', id, { request_id: requestId }, signal);
    if (!['pending', 'confirmed', 'failed'].includes(result)) throw invalid();
    if (result !== 'pending') this.discard(id, requestId);
    return result;
  }
  async queryCommand(receipt: Receipt, signal?: AbortSignal): Promise<ControlResult> {
    this.vehicle(receipt.vehicleId, receipt.vin);
    if (!receipt.msgId || receipt.userId !== this.connection.accountScope) throw invalid();
    return this.status(receipt.vehicleId, receipt.msgId, signal);
  }
  finishCommand(receipt: Receipt, evidence?: BackendState | 'matched-plan') {
    if (!receipt.msgId) return;
    const active = this.activeCommands.get(receipt.msgId);
    if (!active || active.receipt !== receipt) return;
    this.activeCommands.delete(receipt.msgId);
    // An observation only settles the local reminder. Never change the server journal.
    const { id, vin, command } = active;
    if (!evidence || active.signal.aborted || receipt.userId !== this.connection.accountScope || receipt.vehicleId !== id ||
        receipt.before.vehicleId !== id || receipt.vin !== vin) return;
    const car = this.vehicles.find(vehicle => vehicle.id === id && vehicle.vin === vin);
    if (!car || shareExpired(car) || !this.deviceControl.restrict(car).grants?.control) return;
    if (evidence === 'matched-plan') {
      if (!(command.kind === 'preheat' && receipt.commandId === 161 && receipt.preheatTarget ||
          command.kind === 'prepareSchedule' && receipt.commandId === 361 && receipt.preparationTarget ||
          command.kind === 'charge' && 'plan' in command && receipt.commandId === 190 && receipt.planPatch)) return;
    } else {
      if (command.kind === 'preheat' || command.kind === 'prepareSchedule' || command.kind === 'charge' && 'plan' in command ||
          !freshCommandReport(receipt, evidence) ||
          !matchesReportedCommand(command, receipt.before, evidence, receipt.sentAt)) return;
      try { if (encodeRemote(command, {}, car).id !== receipt.commandId) return; }
      catch { return; }
    }
    this.discard(id, receipt.msgId);
  }
  async recoverCommands(id: string, signal?: AbortSignal): Promise<ControlResult | undefined> {
    this.vehicle(id);
    let result: ControlResult | undefined;
    // Snapshot ownership before the first await. A newer live request may
    // settle and disappear while an older status lookup is still in flight.
    const rows = this.pending(id);
    const ready = rows.filter(({ requestId }) => {
      const live = this.activeCommands.get(requestId);
      return !live || live.signal.aborted;
    });
    for (const row of ready) {
      try { result = await this.status(id, row.requestId, signal); }
      catch (error) {
        if (!(error instanceof BackendError) || error.code !== 'expired' && error.code !== 'not_found') throw error;
        // A lost reply is never evidence that the original command failed. Continue checking later receipts.
        this.discard(id, row.requestId);
        result = undefined;
      }
    }
    return rows.at(-1) === ready.at(-1) ? result : undefined;
  }

  async getChargingConfig(id: string) {
    if (!backendChargeRight(this.vehicle(id), 'charge')) throw new RemoteCommandError('预约充电未授权。');
    return this.call<Reply<'getChargingConfig'>>('plans/charge', id);
  }
  getPreparationSchedules(id: string, timeoutMs = 20_000) {
    return this.call<Reply<'getPreparationSchedules'>>('plans/preparation', id, {}, undefined, timeoutMs);
  }
  getPreheatSchedules(id: string, timeoutMs = 20_000) {
    return this.call<Reply<'getPreheatSchedules'>>('plans/preheat', id, {}, undefined, timeoutMs);
  }
  async confirmChargePlan(id: string, patch: Parameters<LiveVehicleClient['confirmChargePlan']>[1], before: Record<string, unknown>) {
    if (!backendChargeRight(this.vehicle(id), 'charge')) throw new RemoteCommandError('预约充电未授权。');
    return await this.call<boolean>('control/charge-plan', id, { patch, before }) === true;
  }
  getEnergy(id: string, days = 7, signal?: AbortSignal, through?: number) {
    return this.call<Reply<'getEnergy'>>('statistics/energy', id, { days, through }, signal);
  }
  getMileageDays(id: string, from: string, through: string, signal: AbortSignal) {
    return this.call<Reply<'getMileageDays'>>('statistics/mileage-days', id, { from, through }, signal);
  }
  getLifetimeEnergy(id: string, from: number, signal: AbortSignal) {
    return this.call<Reply<'getLifetimeEnergy'>>('statistics/lifetime', id, { from }, signal);
  }
  getMileageSummary(id: string, signal: AbortSignal) {
    return this.call<Reply<'getMileageSummary'>>('statistics/mileage-summary', id, {}, signal);
  }
  async getEnergyRank(id: string) {
    const reply = await this.call<Reply<'getEnergyRank'>>('statistics/rank', id);
    return { rank: energyRankOf(reply.rank), efficiency: Number.isFinite(reply.efficiency) ? reply.efficiency : null };
  }
  getEnergyComposition(id: string, from: string, through: string) {
    return this.call<Reply<'getEnergyComposition'>>('statistics/composition', id, { from, through });
  }
  getWeeklyEnergy(id: string, from: string, through: string) {
    return this.call<Reply<'getWeeklyEnergy'>>('statistics/weekly', id, { from, through });
  }
  getFuelAverage(id: string) { return this.call<Reply<'getFuelAverage'>>('statistics/fuel', id); }
  getCharges(id: string, signal?: AbortSignal, includeLocation = false) {
    return this.call<Reply<'getCharges'>>('statistics/charges', id, { includeLocation }, signal);
  }
}
