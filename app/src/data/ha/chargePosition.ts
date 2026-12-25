import { numberOf, position, vehicleCoordinates, type Point } from './measurements.ts';
import type { RawObservation } from './archiveTypes.ts';

// A session can consist of one measurement. HA's end timestamp is the last
// charging sample, so unlike an unrelated tracker update that endpoint is valid.
export function chargePosition(raw: unknown, start: number, end: number | null): Point | undefined {
  if (!raw || typeof raw !== 'object' || end == null || end < start) return;
  const { at_ms: at, coordinate_system: system, lat, lon } = raw as Record<string, unknown>;
  if (typeof at !== 'number' || !Number.isSafeInteger(at) || at < start || at > end ||
      (system !== 'wgs84' && system !== 'gcj02') || typeof lat !== 'number' || typeof lon !== 'number') return;
  return position(lat, lon, at, system) ?? undefined;
}

// Older paired servers expose positions only through observations linked to
// the charge. Never substitute the current parked location or an adjacent fix.
export function archivedChargePosition(row: RawObservation, start: number, end: number) {
  if (row.layout === 'legacy_points' || row.coordinate_system === 'unknown') return;
  const s = row.signals_raw, times = row.source_timestamps;
  const speed = numberOf(s['1319'] ?? s.speed);
  const gear = numberOf(s['1010'] ?? s.gearStatus);
  if (numberOf(s['1149'] ?? s.chargeState) !== 1 || gear === 1 || gear === 3 ||
      (speed !== null ? speed !== 0 : gear !== 0 && gear !== 2)) return;
  const named = Object.keys(times).some(k => k.startsWith('source.') || k.startsWith('data.'));
  const report = named ? times['source.sts'] ?? times['data.sts'] : s.sts ?? times['signalMap.sts'] ?? times.sts;
  const collected = times.collectTimeMs ?? times.collectTime ?? times['data.collectTimeMs'] ??
    times['data.collectTime'] ?? times['source.collectTimeMs'] ?? times['source.collectTime'];
  const stamp = numberOf(report ?? collected);
  if (stamp == null || !Number.isFinite(row.received_at_ms)) return;
  const at = Math.trunc(stamp < 1e10 ? stamp * 1000 : stamp);
  if (at < 1e12 || at > row.received_at_ms + 5000 || row.received_at_ms - at > 900_000) return;
  const coords = vehicleCoordinates(row.layout === 'signal_map' ? s : { '2': s.longitude, '3': s.latitude });
  return chargePosition({ lat: coords.latitude, lon: coords.longitude, coordinate_system: row.coordinate_system,
    at_ms: at }, start, end);
}
