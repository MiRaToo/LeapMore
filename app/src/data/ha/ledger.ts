import { haTripRange, localDay, numberOf, position } from './measurements';
import type { Charge, Frame, MetricSample, Point, TrackSample, Trip } from './measurements';
import type { EnergyDay } from '../types';
import type { HAConfig } from './schema';
import { ArchiveError, vehicleChargeIndex, vehicleLedger } from './archive';
import { previousEnergyWeek, sumEnergyComposition, type EnergyBreakdown } from '../energyComposition';
import { readDataset, saveDataset, saveDatasets, updateDataset } from '../localDatabase';
import { ledgerKey, savedLedgerKey, trackPrefix } from './cacheKeys';
import { chargeWindowStart } from '../tariff';
import { backendEnergyBasis, chargeEnergyFacts } from '../recordEnergy.ts';
import { chargePosition } from './chargePosition.ts';
import { historyDenial } from './historyAccess.ts';

type Row = Record<string, unknown>;
const rows = (value: unknown): Row[] => Array.isArray(value) ? value.filter(row => row && typeof row === 'object' && !Array.isArray(row)) : [];
const epoch = (value: unknown) => {
  const seconds = numberOf(value);
  return seconds !== null && seconds >= 1e9 && seconds < 1e10 ? Math.round(seconds * 1000) : null;
};
const energy = (value: unknown) => {
  const n = numberOf(value);
  return n !== null && n >= 0 ? n : null;
};
const socOf = (value: unknown) => { const n = energy(value); return n !== null && n <= 100 ? n : null; };
const reading = (value: unknown, socs: unknown): MetricSample[] => Array.isArray(value) ? value.flatMap((point, index) => {
  const at = Array.isArray(point) ? epoch(point[0]) : null;
  if (at === null) return [];
  return [{ at, value: energy(point[1]), soc: Array.isArray(socs) ? socOf(socs[index]) : null }];
}).sort((a, b) => a.at - b.at) : [];

function asTrip(raw: Row): Trip | null {
  const start = epoch(raw.started_at), end = epoch(raw.ended_at);
  if (typeof raw.id !== 'string' || start === null || end !== null && end < start) return null;
  const distanceKm = energy(raw.distance_km);
  const pointCount = energy(raw.point_count);
  const approximate = !!(raw.reconstructed || raw.frozen || raw.approx_time || raw.gap_seconds);
  return { id: 'ha-trip-' + raw.id, startedAt: start, endedAt: end, source: 'ha', distanceKm, durationMin: energy(raw.duration_min),
    energyKwh: energy(raw.energy_kwh), energyBasis: backendEnergyBasis(raw.energy_source),
    efficiency: energy(raw.efficiency), avgSpeedKmh: energy(raw.avg_speed_kmh), pointCount,
    gap: approximate || !pointCount || raw.track_dropped === true, complete: !approximate && end !== null && distanceKm !== null, route: [], speeds: [],
    socStart: socOf(raw.start_soc), socEnd: socOf(raw.end_soc), reconstructed: raw.reconstructed === true, manuallyEnded: raw.manually_ended === true,
    ...haTripRange(raw, end !== null),
    startOdometerKm: energy(raw.start_odo), endOdometerKm: energy(raw.end_odo) };
}

function asCharge(raw: Row, hideLocation?: boolean): Charge | null {
  const active = raw.active === true;
  const start = epoch(raw.started_at), end = epoch(raw.ended_at) ?? (active ? null : epoch(raw.last_at));
  if (typeof raw.id !== 'string' || start === null || end !== null && end < start) return null;
  const type = raw.charge_type;
  const powerTimeline = reading(raw.power_samples, raw.soc_samples);
  const fix = !hideLocation && chargePosition(raw.position, start, end ?? epoch(raw.last_at) ?? powerTimeline.at(-1)?.at ?? null);
  return { id: 'ha-charge-' + raw.id, source: 'ha', startedAt: start, endedAt: end, ...(fix && { position: fix }),
    ...chargeEnergyFacts(raw), gridKwh: energy(raw.grid_kwh), cost: energy(raw.cost),
    type: type === 'ac' || type === 'dc' || type === 'mixed' ? type : 'unknown', active, powerTimeline,
    powers: powerTimeline.flatMap(({ at, value }) => value === null ? [] : [{ at, value }]) };
}

function ledgerRows<T extends { id: string }>(value: unknown, parse: (row: Row) => T | null) {
  const records = rows(value).flatMap(row => parse(row) ?? []);
  return [...new Map(records.map(record => [record.id, record])).values()];
}

interface Ledger {
  trips: Trip[];
  charges: Charge[];
  lastSync: number;
  tripsRead?: boolean;
  chargesRead?: boolean;
  older?: { at: number; coverage: 'complete' | 'partial' | 'unavailable' };
}
const legacyLedgerKey = (config: HAConfig, vin: string) => 'ha-ledger:' + JSON.stringify([config.url, vin, config.days]);
export const readLedger = (config: HAConfig, vin: string) => readDataset<Ledger>(ledgerKey(config, vin));
type SavedRecords = Pick<Ledger, 'trips' | 'charges'>;
export const readSavedLedger = (config: HAConfig, vin: string) => readDataset<SavedRecords>(savedLedgerKey(config, vin));

// Each response replaces only its verified time window. Older pages and the other
// record type survive independent or concurrent syncs.
async function rememberRows<K extends keyof SavedRecords>(config: HAConfig, vin: string, kind: K, rows: SavedRecords[K],
  signal: AbortSignal, from = Infinity, to = Infinity) {
  signal.throwIfAborted();
  await updateDataset<SavedRecords>(savedLedgerKey(config, vin), prior => {
    const previous = prior ?? { trips: [], charges: [] };
    if (signal.aborted) return previous;
    const known = new Map<string, Trip | Charge>();
    for (const row of previous[kind]) if (row.startedAt < from || row.startedAt > to) known.set(row.id, row);
    for (const row of rows) known.set(row.id, row);
    return { ...previous, [kind]: [...known.values()].sort((a, b) => b.startedAt - a.startedAt) };
  });
}

export async function haChargeSessions(config: HAConfig, vin: string, days: number, signal: AbortSignal) {
  const reply = await vehicleLedger<{ vin: string; sessions: unknown }>(config, vin, 'charging/history', { days }, signal);
  if (!Array.isArray(reply.sessions)) throw new Error('HA 充电记录暂不可用。');
  const charges = ledgerRows(reply.sessions, row => asCharge(row, config.hideLocation));
  await rememberRows(config, vin, 'charges', charges, signal, chargeWindowStart(days));
  return charges;
}

export async function haOlderChargeSessions(config: HAConfig, vin: string, signal: AbortSignal, from = chargeWindowStart(90)) {
  const to = chargeWindowStart(31) - 1;
  const result = await vehicleChargeIndex(config, vin, from, to, signal);
  const charges = ledgerRows(result.rows, raw => asCharge({ ...raw, id: raw.record_id,
    started_at: Number(raw.started_at_ms) / 1000, ended_at: Number(raw.ended_at_ms) / 1000, partial: raw.phase !== 'completed' }, config.hideLocation));
  const inRange = charges.filter(row => row.startedAt >= from && row.startedAt <= to);
  await rememberRows(config, vin, 'charges', inRange, signal, result.coverage === 'complete' ? from : Infinity, to);
  return { charges: inRange, coverage: result.coverage };
}

export async function haTripHistory(config: HAConfig, vin: string, from: number, signal: AbortSignal, latestOnly = false) {
  const trips = new Map<string, Trip>();
  let end = Date.now() / 1000;
  for (;;) {
    const days = Math.min(3650, Math.ceil((end * 1000 - from) / 86400_000) + 1);
    const window = !from && !trips.size ? {} : { days, end };
    const result = await vehicleLedger<{ vin: string; trips: unknown }>(config, vin, 'trips/list', { ...window, limit: latestOnly ? 1 : 2000 }, signal);
    if (!Array.isArray(result.trips)) throw new Error('行程历史暂不可用。');
    const page = ledgerRows(result.trips, asTrip);
    for (const trip of page) if (trip.startedAt >= from) trips.set(trip.id, trip);
    const oldest = Math.min(...page.map(trip => trip.startedAt));
    if (latestOnly || result.trips.length < 2000 || oldest <= from) break;
    if (!Number.isFinite(oldest) || oldest / 1000 > end) throw new Error('无法读取更早的行程。');
    end = (oldest - 1) / 1000;
  }
  const history = [...trips.values()];
  await rememberRows(config, vin, 'trips', history, signal, latestOnly ? Infinity : from);
  return history;
}

// The backend returns [latitude, longitude, speed, epoch seconds, SOC, odometer] samples.
// Never infer a live position from a previous trip or from another vehicle's state.
export function activeTripFrames(raw: unknown, startedAt: number, hideLocation = false): Frame[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((point): Frame[] => {
    if (!Array.isArray(point)) return [];
    const [lat, lon, speed, timestamp, soc, odo] = point;
    const at = epoch(timestamp);
    if (!at || at < startedAt) return [];
    const frame: Frame = { at, data: {}, changed: [] };
    const location = !hideLocation && position(numberOf(lat), numberOf(lon), at, 'wgs84');
    if (location) { frame.data.position = location; frame.changed.push('tracker'); }
    const values = { speed: energy(speed), soc: socOf(soc), odometer: energy(odo) };
    for (const field of ['speed', 'soc', 'odometer'] as const) {
      if (values[field] !== null) { frame.data[field] = values[field]; frame.changed.push(field); }
    }
    return [frame];
  }).sort((a, b) => a.at - b.at);
}

export async function syncLedger(config: HAConfig, vin: string, signal: AbortSignal, manual = false) {
  const prior = await readLedger(config, vin);
  signal.throwIfAborted();
  config.checkHistoryAccess?.();
  // The charging API covers 31 days at most. In manual mode there is no
  // subsequent automatic pagination when the user opens the charging tab.
  const extended = !!config.backendScope && config.days > 31;
  const readOlder = extended && (manual || !prior?.older || prior.older.at < chargeWindowStart(1));
  const limit = config.backendScope ? 2000 : 500;
  const [travel, charging, index] = await Promise.allSettled([
    vehicleLedger<{ vin: string; trips: unknown; active: unknown; can_end_trip?: boolean }>(config, vin, 'trips/list', { days: config.days, limit }, signal),
    haChargeSessions(config, vin, Math.min(extended ? 31 : 30, config.days), signal),
    readOlder ? haOlderChargeSessions(config, vin, signal, chargeWindowStart(config.days)) : undefined,
  ]);
  signal.throwIfAborted();
  // A denied read must not be converted into a successful offline fallback.
  if (config.backendScope) for (const result of [travel, charging, index]) {
    if (result.status === 'rejected' && historyDenial(result.reason)) throw result.reason;
  }
  config.checkHistoryAccess?.();
  const tripsRead = travel.status === 'fulfilled' && Array.isArray(travel.value.trips);
  const chargesRead = charging.status === 'fulfilled';
  // Match the HA cards' trips and sessions collections. Active trips and unpaired official charges are separate API data.
  let trips = tripsRead && travel.status === 'fulfilled' ? ledgerRows(travel.value.trips, asTrip) : prior?.trips ?? [];
  if (config.backendScope && travel.status === 'fulfilled' && Array.isArray(travel.value.trips) && travel.value.trips.length >= limit) {
    trips = await haTripHistory(config, vin, chargeWindowStart(config.days), signal);
  }
  const activeRow = tripsRead && travel.status === 'fulfilled' && travel.value.active && typeof travel.value.active === 'object'
    ? travel.value.active as Row : null;
  const trip = activeRow && asTrip(activeRow);
  const origin = !config.hideLocation && trip && activeRow && position(numberOf(activeRow.start_lat), numberOf(activeRow.start_lon), trip.startedAt, 'wgs84');
  const activeTrip = trip && origin ? { ...trip, route: [origin] } : trip;
  const charges = charging.status === 'fulfilled' ? charging.value : prior?.charges ?? [];
  const older = readOlder && index.status === 'fulfilled' && index.value
    ? { at: Date.now(), coverage: index.value.coverage } : prior?.older;
  const complete = tripsRead && chargesRead && (!extended || index.status === 'fulfilled' && !!older && older.coverage !== 'unavailable');
  // A cache fallback, partial network failure or status-only check is not a
  // successful sync. Remember its last actual completion in this scoped ledger.
  const result = { trips, charges, tripsRead, chargesRead, older, lastSync: complete ? Date.now() : prior?.lastSync ?? 0 };
  signal.throwIfAborted();
  config.checkHistoryAccess?.();
  if (tripsRead) await rememberRows(config, vin, 'trips', trips, signal, trips.length >= 500
    ? Math.min(...trips.map(row => row.startedAt)) : chargeWindowStart(config.days));
  config.checkHistoryAccess?.();
  if (tripsRead || chargesRead) await saveDatasets([[ledgerKey(config, vin), result]], signal);
  return { ...result, complete, activeTrip,
    activeFrames: config.backendVehicle && trip ? activeTripFrames(activeRow?.points, trip.startedAt, config.hideLocation) : [],
    canEndTrip: travel.status === 'fulfilled' && travel.value.can_end_trip === true };
}

export const ledgerKeys = (config: HAConfig, vin: string) => [savedLedgerKey(config, vin),
  ...[7, 30, 90].flatMap(days => [ledgerKey({ ...config, days }, vin), ...(config.backendVehicle === undefined ? [legacyLedgerKey({ ...config, days }, vin)] : [])])];

export async function haTripTrack(config: HAConfig, vehicle: string, tripId: string, signal: AbortSignal, maxPoints = 20_000,
  policy: 'refresh' | 'saved-first' | 'saved-only' = 'refresh', allowPreviewFallback = true) {
  const prefix = trackPrefix(config, vehicle) + JSON.stringify(tripId) + ':';
  const key = prefix + maxPoints;
  const saved = () => readDataset<TrackSample[]>(key);
  const alternate = () => maxPoints === 120 || allowPreviewFallback
    ? readDataset<TrackSample[]>(prefix + (maxPoints === 120 ? 20_000 : 120)) : undefined;
  if (policy !== 'refresh') {
    const existing = await saved();
    config.checkHistoryAccess?.();
    if (existing) return existing;
    if (policy === 'saved-only') {
      const fallback = await alternate();
      config.checkHistoryAccess?.();
      return fallback ?? [];
    }
  }
  let result: { vin: string; points?: unknown };
  try {
    result = await vehicleLedger(config, vehicle, 'trips/track', { trip_id: tripId, max_points: maxPoints }, signal);
  } catch (error) {
    signal.throwIfAborted();
    if (config.backendScope && historyDenial(error)) throw error;
    const existing = await saved() ?? await alternate();
    config.checkHistoryAccess?.();
    if (existing) return existing;
    throw error;
  }
  const samples: TrackSample[] = [];
  if (Array.isArray(result?.points)) for (const point of result.points) {
    if (!Array.isArray(point)) continue;
    const [lat, lon, speed, timestamp, soc] = point;
    const at = epoch(timestamp);
    if (at === null) continue;
    const position: Point | undefined = !config.hideLocation && typeof lat === 'number' && typeof lon === 'number' && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && (lat || lon)
      ? { at, lat, lon, coordinate: 'wgs84' } : undefined;
    const value = energy(speed), pct = socOf(soc);
    if (position || value !== null || pct !== null) samples.push({ at, position, value, soc: pct });
  }
  signal.throwIfAborted();
  await saveDataset(key, samples);
  return samples;
}

export async function haEnergy(config: HAConfig, vehicle: string, days: number, signal: AbortSignal) {
  const result = await vehicleLedger<{ vin: string; days: unknown; pending?: number; fuel_average?: unknown; time_zone?: string }>(config, vehicle, 'energy/daily', { days: Math.min(31, Math.max(14, days)) }, signal);
  if (!result || !Array.isArray(result.days)) return null;
  const daily: EnergyDay[] = rows(result.days).flatMap(row => {
    const km = energy(row.km), kwh = energy(row.kwh);
    const drive = energy(row.drv), climate = energy(row.ac), other = energy(row.oth);
    const composition = row.kwh_src !== 'trip' && drive !== null && climate !== null && other !== null
      ? { drive, climate, other } : undefined;
    return typeof row.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.day) ? [{ day: row.day, km, kwh,
      estimatedFromTrips: row.kwh_src === 'trip', composition, efficiency: km !== null && km > 0 && kwh !== null ? kwh * 100 / km : null }] : [];
  }).sort((a, b) => a.day.localeCompare(b.day));
  let today = localDay(Date.now());
  let timeZone: string | undefined;
  if (result.time_zone) {
    try {
      today = new Intl.DateTimeFormat('sv-SE', { timeZone: result.time_zone }).format(Date.now());
      timeZone = result.time_zone;
    }
    catch { /* Older integrations may omit a usable time zone. */ }
  }
  const week = previousEnergyWeek(today);
  const breakdown = sumEnergyComposition(daily, week.from, week.through);
  return { daily: daily.slice(-days), today, timeZone, pending: energy(result.pending) ?? 0, fuel: energy(result.fuel_average),
    week, breakdown };
}

export async function haWeeklyEnergy(config: HAConfig, vin: string, signal: AbortSignal, refresh: boolean):
  Promise<{ begin: number; end: number; parts: EnergyBreakdown } | null> {
  try {
    const reply = await vehicleLedger<{ vin: string; week?: { begin?: unknown; end?: unknown }; breakdown?: Row | null }>(
      config, vin, 'energy/lastweek', { refresh }, signal);
    const begin = epoch(reply.week?.begin), end = epoch(reply.week?.end);
    const parts = { drive: energy(reply.breakdown?.driver), climate: energy(reply.breakdown?.ac), other: energy(reply.breakdown?.other) };
    if (begin === null || end === null || end < begin || Object.values(parts).every(value => value === null)) {
      throw new Error('暂时无法读取 HA 上周能耗');
    }
    return { begin, end, parts };
  } catch (error) {
    if (error instanceof ArchiveError && error.code === 'unknown_command') return null;
    throw error;
  }
}
