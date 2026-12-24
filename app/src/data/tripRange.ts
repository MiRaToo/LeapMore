import type { Powertrain } from './types.ts';
import type { Trip } from './ha/measurements.ts';
import { displayedRange, usableRange, type RangeReadings } from './powertrain.ts';

type Reading = { km: number; basis: string };
export type RangeOptions = Partial<Record<Powertrain, Reading>>;
export const rangeBases = new Set(['live', 'CLTC:ev', 'WLTC:ev', 'CLTC:total', 'WLTC:total', 't03:expected',
  'CLTC:combined', 'WLTC:combined', 'live:combined']);

function reading(km: unknown, basis: unknown): Reading | undefined {
  if (usableRange(km) && typeof basis === 'string' && rangeBases.has(basis)) return { km, basis };
}

export function copyRangeOptions(options?: RangeOptions): RangeOptions | undefined {
  if (!options) return;
  const bev = reading(options.bev?.km, options.bev?.basis);
  const reev = reading(options.reev?.km, options.reev?.basis);
  return bev || reev ? { bev, reev } : undefined;
}

export function endpointOptions(raw: Record<string, unknown>, side: 'start' | 'end') {
  const bev = reading(raw[side + '_bev_km'], raw[side + '_bev_basis']);
  const reev = reading(raw[side + '_reev_km'], raw[side + '_reev_basis']);
  return bev || reev ? { bev, reev } : undefined;
}

export function sampleRanges(ranges?: RangeReadings, c10 = false): RangeOptions | undefined {
  if (!ranges) return;
  function select(type: Powertrain) {
    const { km, source } = displayedRange(type, ranges, c10);
    if (!ranges || source === 'missing') return;
    const cycle = source === 'ev' ? ranges.evCycle : source === 'live' ? null : ranges.cycles?.[source];
    const basis = source === 'live' ? 'live' : source === 'combined' && cycle === null ? 'live:combined'
      : (cycle ?? ranges.mode) + ':' + source;
    return reading(km, basis);
  }
  const bev = select('bev'), reev = select('reev');
  return bev || reev ? { bev, reev } : undefined;
}

// This projection is never persisted in place of the recorded values. Only
// endpoint observations may repair history, never today's range or a SOC estimate.
export function displayTripRange(row: Trip, type: Powertrain, c10: boolean): Trip {
  if (row.reconstructed || row.mileageRemainder) return row;
  const electric = type === 'bev' && c10;
  const start = row.rangeStartOptions?.[type], end = row.rangeEndOptions?.[type];
  const checked = (km: number | null | undefined) => usableRange(km, electric) ? km : null;
  const a = checked(start?.km ?? row.rangeStartKm);
  const b = checked(end?.km ?? row.rangeEndKm);
  const comparable = a !== null && b !== null && (start || end
    ? !!start && !!end && rangeBases.has(start.basis) && start.basis === end.basis
    : row.rangeComparable);
  if (a === (row.rangeStartKm ?? null) && b === (row.rangeEndKm ?? null) &&
      (comparable === row.rangeComparable || a === null && b === null)) return row;
  return { ...row, rangeStartKm: a, rangeEndKm: b, rangeComparable: comparable };
}
