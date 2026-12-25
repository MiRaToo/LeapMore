import type { Vehicle, CarState, Capability, BackendRecording } from '../types';
import type { RemoteCommand } from '../cloud/remote';
import { newestState } from '../cloud/polling.ts';
import { ServiceFailure } from '../serviceFailure.ts';

export type BackendState = CarState & {
  receivedAt?: number | null;
  locationAllowed?: boolean;
  mileageAllowed?: boolean;
  controlAllowed?: boolean;
};
export type PendingCommand = { requestId: string; submittedAt: number };

// A capability negotiated for a new iOS key only. Never change the v1 proof
// or request a new credential when continuing an installation's existing key.
export function keyDiscoveryHint(vehicle: Vehicle, platform: string, purpose: 'enroll' | 'continue') {
  const access = vehicle.backendAccess;
  return platform === 'ios' && purpose === 'enroll' && access?.keyDiscovery === 'corebluetooth-v1' &&
    access.historyOnly === false && access.bluetoothStatus && vehicle.grants?.control && vehicle.commandRights?.includes('110')
    ? { discovery: 'corebluetooth-v1' } : {};
}
export type BackendIssue = 'ha_auth' | 'studio_auth' | 'unauthorized' | 'upstream_auth' | 'vehicle_unavailable';

const unavailable = () => new ServiceFailure('response');
const text = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const time = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) > 0;
const optionalNumber = (value: unknown) => value == null || Number.isFinite(value);
const optionalBoolean = (value: unknown) => value == null || typeof value === 'boolean';
const optionalNumbers = (value: unknown) => value == null || Array.isArray(value) && value.every(optionalNumber);
const record = (value: unknown) => !!value && typeof value === 'object' && !Array.isArray(value);

function sampling(value: BackendRecording | undefined): BackendRecording | undefined {
  if (!value || !record(value)) return;
  const { enabled, collecting, archiveReady, lastSampleAt, gapCount, problem, pauseReason } = value;
  if (![enabled, collecting, archiveReady].every(item => item === null || typeof item === 'boolean')
      || lastSampleAt !== null && (!time(lastSampleAt) || lastSampleAt < 1_000_000_000_000 || lastSampleAt > Date.now() + 60_000)
      || gapCount !== null && (!Number.isSafeInteger(gapCount) || gapCount < 0)
      || problem !== null && !['upstream_auth', 'rate_limited', 'archive_unavailable', 'unavailable'].includes(problem)) return;
  const paused = enabled === false && (pauseReason === 'forbidden' || pauseReason === 'vehicle_unavailable' || pauseReason === 'logout');
  return { enabled, collecting: enabled === false || problem || archiveReady === false ? false : collecting,
    archiveReady, lastSampleAt, gapCount, problem, ...(paused && { pauseReason }) };
}

export function backendVehicles(rows: Vehicle[]): Vehicle[] {
  if (!Array.isArray(rows)) throw unavailable();
  const ids = new Set<string>();
  const vins = new Set<string>();
  return rows.map(row => {
    if (!row || !text(row.id) || ids.has(row.id) || !text(row.vin) || !text(row.model) ||
        typeof row.nickname !== 'string' || !Number.isInteger(row.year) ||
        !row.grants || [row.grants.control, row.grants.location, row.grants.mileage].some(grant => typeof grant !== 'boolean') ||
        [row.abilities, row.commandRights, row.cabinEvidence].some(v => v != null && (!Array.isArray(v) || v.some(item => !text(item)))) ||
        row.carType != null && typeof row.carType !== 'string' || !optionalNumber(row.seatLayout) ||
        row.hvac != null && (!record(row.hvac) || [row.hvac.temperature, row.hvac.fan].some(range => range != null &&
          (!Number.isFinite(range.min) || !Number.isFinite(range.max) || range.min > range.max))) ||
        !optionalBoolean(row.shared) || !optionalBoolean(row.boundOwner) || !optionalNumber(row.shareExpiresAt)) throw unavailable();
    const access = row.backendAccess;
    if (access !== undefined && (!record(access) ||
        [access.media, access.bluetoothStatus, access.historyOnly].some(v => typeof v !== 'boolean') ||
        access.control !== undefined && typeof access.control !== 'boolean' ||
        access.historyOnly && (row.grants.control || access.control || access.media || access.bluetoothStatus))) throw unavailable();
    ids.add(row.id);
    const vin = row.vin.trim().toUpperCase();
    if (vins.has(vin)) throw unavailable();
    vins.add(vin);
    if (row.recording === undefined) return row;
    return { ...row, recording: row.grants.mileage ? sampling(row.recording) : undefined };
  });
}

export function shareExpired(vehicle: Vehicle, now = Date.now()) {
  return vehicle.shared === true && !!vehicle.shareExpiresAt && vehicle.shareExpiresAt <= now;
}

// A state response can narrow the device's list grants but never grant extra access.
export function restrictVehicle(vehicle: Vehicle, state?: BackendState) {
  const grants = vehicle.grants;
  if (!state || state.vehicleId !== vehicle.id || !grants) return vehicle;
  const control = grants.control && state.controlAllowed === true;
  const location = grants.location && state.locationAllowed === true;
  const mileage = grants.mileage && state.mileageAllowed === true;
  return control === grants.control && location === grants.location && mileage === grants.mileage
    ? vehicle : { ...vehicle, grants: { control, location, mileage }, ...(!mileage && { recording: undefined }) };
}

// Never use a reply for a different target, or let a malformed flag turn into a positive permission.
export function backendState(state: BackendState, vehicle: Pick<Vehicle, 'id' | 'grants'>): BackendState {
  if (state?.vehicleId !== vehicle.id || !time(state.updatedAt) && !(state.updatedAt === 0 && state.freshness === 'unknown') || state.reportedAt != null && !time(state.reportedAt) ||
      state.receivedAt != null && !time(state.receivedAt) || !['fresh', 'offline', 'stale', 'unknown'].includes(state.freshness) ||
      [state.locationAllowed, state.mileageAllowed, state.controlAllowed].some(flag => typeof flag !== 'boolean') ||
      state.recordingFallbackAt != null && !time(state.recordingFallbackAt) ||
      !['unplugged', 'plugged', 'charging', 'done', 'unknown'].includes(state.charging) ||
      !Array.isArray(state.tirePressureKpa) || !optionalNumbers(state.tirePressureKpa) || !optionalNumbers(state.windowPercent) ||
      ![state.soc, state.rangeKm, state.fuelPercent, state.fuelRangeKm, state.latitude, state.longitude, state.insideTempC,
        state.outsideTempC, state.odometer, state.speedKmh, state.climateTempC, state.climateFan, state.batteryMinTempC,
        state.chargingPowerKw, state.chargeStatusCode, state.remainingChargeMinutes, state.sunshadePercent, state.gear,
        state.seatHeat, state.seatVent].every(optionalNumber) ||
      state.rangeReadings != null && (!record(state.rangeReadings) || ![state.rangeReadings.live, state.rangeReadings.ev,
        state.rangeReadings.total, state.rangeReadings.fuel, state.rangeReadings.combined].every(optionalNumber)) ||
      state.fridges != null && (!record(state.fridges) || Object.values(state.fridges).some(item =>
        !record(item) || ![item.power, item.mode, item.target].every(optionalNumber))) ||
      state.seatLevels != null && (!record(state.seatLevels) || Object.values(state.seatLevels).some(seat =>
        !record(seat) || ![seat.heat, seat.vent].every(optionalNumber))) ||
      state.foldedSeats != null && (!record(state.foldedSeats) || !Object.values(state.foldedSeats).every(optionalBoolean)) ||
      state.doorOpen != null && (!Array.isArray(state.doorOpen) || state.doorOpen.length !== 4 || !state.doorOpen.every(optionalBoolean)) ||
      ![state.locked, state.sentry, state.trunkOpen, state.windowOpen, state.windshieldDefrost, state.sunshadeOpen, state.climateOn,
        state.isDriving, state.stationaryGear, state.parked, state.ready, state.chargeConnectorLocked,
        state.batteryHeating, state.healthCharging, state.steeringHeat, state.mirrorHeat].every(optionalBoolean)) throw unavailable();
  if (state.latitude != null && Math.abs(state.latitude) > 90 || state.longitude != null && Math.abs(state.longitude) > 180) throw unavailable();
  return { ...state,
    ...((!vehicle.grants?.location || !state.locationAllowed) && { latitude: null, longitude: null }),
    ...((!vehicle.grants?.mileage || !state.mileageAllowed) && { odometer: null }),
  };
}

// Only a mileage-authorized binding can start or drain the native recorder.
export function backendRecordingState(state: BackendState | undefined, id: string, location: boolean) {
  if (state?.mileageAllowed !== true) throw unavailable();
  return backendState(state, { id, grants: { control: false, location, mileage: true } });
}

// A delayed vehicle report can carry a current revocation. Keep the more recent readings,
// but never restore privileges from an older sample. Direct-mode readings have no device flags.
export function newestPermittedState(previous: BackendState | undefined, next: BackendState): BackendState {
  const state = newestState(previous, next);
  if (!previous || state === next || next.controlAllowed === undefined) return state;
  const locationAllowed = previous.locationAllowed === true && next.locationAllowed === true;
  const mileageAllowed = previous.mileageAllowed === true && next.mileageAllowed === true;
  const controlAllowed = previous.controlAllowed === true && next.controlAllowed === true;
  if (locationAllowed === previous.locationAllowed && mileageAllowed === previous.mileageAllowed && controlAllowed === previous.controlAllowed) return previous;
  return { ...previous, locationAllowed, mileageAllowed, controlAllowed,
    ...(!locationAllowed && { latitude: null, longitude: null }), ...(!mileageAllowed && { odometer: null }) };
}

export function backendCapabilities(rows: Capability[], vehicle?: Vehicle) {
  if (!Array.isArray(rows)) throw unavailable();
  const keys = new Set<string>();
  const reasons: Record<string, string> = {
    forbidden: '未授予此项权限', unsupported: '车辆或后端暂不支持',
    signal_missing: '缺少对应的车况上报', device_binding_unverified: '尚未验证本机蓝牙钥匙绑定',
    stale_state: '后端未能确认驻车或此操作所需的车况，未下发指令',
  };
  return rows.map(row => {
    if (!text(row?.key) || keys.has(row.key) || !text(row.label) ||
      !['available', 'unavailable', 'unsupported', 'signal_missing', 'pending'].includes(row.status) ||
      row.reason != null && typeof row.reason !== 'string') throw unavailable();
    keys.add(row.key);
    if (row.key === 'bluetooth' && row.status === 'unavailable' && row.reason === 'device_binding_unverified' &&
        vehicle?.backendAccess?.bluetoothStatus && vehicle.backendAccess.historyOnly === false &&
        vehicle.grants?.control && vehicle.commandRights?.includes('110') && !shareExpired(vehicle)) {
      return { key: row.key, label: row.label, status: 'pending' as const, reason: '请在车辆控制页的「蓝牙钥匙」查看本机授权和连接状态。' };
    }
    const reason = row.reason && Object.hasOwn(reasons, row.reason) ? reasons[row.reason] : undefined;
    return { key: row.key, label: row.label, status: row.status, reason };
  });
}

export function backendCommandKey(kind: RemoteCommand['kind'], action?: RemoteCommand) {
  if (kind === 'window') return 'windows';
  if (kind === 'seat' && action?.kind === 'seat') return action.feature === 'vent' ? 'seat_vent' : 'seat_heat';
  if (kind === 'cabinHeat' && action?.kind === 'cabinHeat') return action.feature;
  if (kind === 'charge' && action?.kind === 'charge' && 'health' in action) return 'healthCharging';
  return kind;
}

// The backend requires an explicit upstream right even for the owner. The two rights are independent.
export function backendChargeRight(vehicle: Vehicle | undefined, setting: 'charge' | 'healthCharging') {
  return vehicle?.grants?.control === true && vehicle.commandRights?.includes(setting === 'charge' ? '190' : '480') === true;
}

export function commandPayload(vehicle: Vehicle, command: RemoteCommand, pin: string, request: PendingCommand) {
  return { vehicle_ref: vehicle.id, vin: vehicle.vin, pin, command,
    request_id: request.requestId, expires_at: request.submittedAt + 60_000 };
}

export function imageSource(url: unknown): url is string {
  return typeof url === 'string' && /^data:image\/(?:png|jpeg|webp|avif);base64,[a-z\d+/]+=*$/i.test(url);
}
