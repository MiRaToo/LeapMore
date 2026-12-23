import { combineCharges, combineTrips } from './combinedRecords.ts';
import type { Charge, Point, Trip, MetricSample } from './ha/measurements.ts';

export type HistoryCopy = { trips: Trip[]; charges: Charge[] };
export type Fee = { ids: string[]; amount: number };
export type MovingHistory = HistoryCopy & { fees: Fee[]; rates: Fee[] };
export const noHistory: HistoryCopy = { trips: [], charges: [] };
type Prices = { get: (row: Charge) => number | undefined; rate: { get: (row: Charge) => number | undefined } };

const point = ({ at, lat, lon, coordinate, gapBefore }: Point) => ({ at, lat, lon, coordinate, gapBefore });
const readings = (samples?: MetricSample[]) => samples?.map(({ at, value, soc }) => ({ at, value, ...(soc === undefined ? {} : { soc }) }));
const copyId = (kind: string, row: Trip | Charge) => 'copy-' + kind + '-' + row.startedAt + '-' + row.endedAt;

// Never spread a service object into the handoff. Its original IDs could also
// cause a detail view to request a track or control from the next backend.
export function copyHistory(rows: HistoryCopy, location: boolean, prices?: Prices): MovingHistory {
  const fees: Fee[] = [], rates: Fee[] = [];
  const trips = rows.trips.filter(r => r.endedAt != null).map((r): Trip => ({
    id: copyId('trip', r), source: 'replay', startedAt: r.startedAt, endedAt: r.endedAt,
    distanceKm: r.distanceKm, durationMin: r.durationMin, energyKwh: r.energyKwh, efficiency: r.efficiency, energyBasis: r.energyBasis,
    avgSpeedKmh: r.avgSpeedKmh, pointCount: location ? (r.route?.length ?? 0) : 0, complete: r.complete, gap: r.gap,
    route: location ? (r.route ?? []).map(point) : [], speeds: (r.speeds ?? []).map(({ at, value }) => ({ at, value })),
    socStart: r.socStart, socEnd: r.socEnd, socSamples: readings(r.socSamples), batteryTemperatures: readings(r.batteryTemperatures),
    rangeStartKm: r.rangeStartKm, rangeEndKm: r.rangeEndKm, rangeComparable: r.rangeComparable,
    startOdometerKm: r.startOdometerKm, endOdometerKm: r.endOdometerKm, lastSampleAt: r.lastSampleAt,
    reconstructed: r.reconstructed, manuallyEnded: r.manuallyEnded, mileageRemainder: r.mileageRemainder,
  }));
  const charges = rows.charges.filter(r => !r.active && r.endedAt != null).map((r): Charge => {
    const id = copyId('charge', r);
    const fee = prices?.get(r), rate = prices?.rate.get(r);
    if (fee != null && Number.isFinite(fee) && fee >= 0) fees.push({ ids: [id], amount: fee });
    if (rate != null && Number.isFinite(rate) && rate >= 0) rates.push({ ids: [id], amount: rate });
    return { id, source: 'replay', startedAt: r.startedAt, endedAt: r.endedAt, type: r.type,
      kwh: r.kwh, gridKwh: r.gridKwh, socStart: r.socStart, socEnd: r.socEnd, cost: r.cost, partial: r.partial,
      position: location && r.position ? point(r.position) : undefined,
      powers: (r.powers ?? []).map(({ at, value }) => ({ at, value })), powerTimeline: readings(r.powerTimeline),
      socSamples: readings(r.socSamples), batteryTemperatures: readings(r.batteryTemperatures),
      energyBasis: r.energyBasis, energyComponents: r.energyComponents && { powerKwh: r.energyComponents.powerKwh, socDeltaPct: r.energyComponents.socDeltaPct },
      minRecordedBatteryTempC: r.minRecordedBatteryTempC };
  });
  return { trips, charges, fees, rates };
}

function includeAliases(primary: Map<string, string[]>, added: Map<string, string[]>) {
  if (!added.size) return primary;
  const result = new Map(primary);
  for (const [key, ids] of added) result.set(key, [...new Set([...(primary.get(key) ?? []), ...ids])]);
  return result;
}

// The active phone/backend pair remains authoritative. A copy can fill gaps,
// including routes, without becoming a state source or incrementing a live counter.
export function includeCopy(trips: ReturnType<typeof combineTrips>, charges: ReturnType<typeof combineCharges>, copy: HistoryCopy) {
  if (!copy.trips.length && !copy.charges.length) return { trips, charges };
  const mergedTrips = combineTrips(copy.trips, trips.trips);
  const mergedCharges = combineCharges(copy.charges, charges.charges);
  return {
    trips: { trips: mergedTrips.trips, aliases: includeAliases(trips.aliases, mergedTrips.aliases) },
    charges: { charges: mergedCharges.charges, aliases: includeAliases(charges.aliases, mergedCharges.aliases) },
  };
}

export function addHistoryCopy(prior: HistoryCopy, incoming: MovingHistory, fees: Fee[], rates: Fee[], location: boolean) {
  const clean = copyHistory(incoming, location);
  const unique = <T extends { id: string }>(items: T[]) => [...new Map(items.map(row => [row.id, row])).values()];
  const trips = combineTrips(clean.trips, prior.trips).trips;
  const charges = combineCharges(clean.charges, prior.charges);
  const ids = new Map<string, string>();
  for (const row of charges.charges) {
    ids.set(row.id, row.id);
    for (const id of charges.aliases.get(row.id) ?? []) ids.set(id, row.id);
  }
  const amounts = (existing: Fee[], additions: Fee[]) => {
    const known = new Set(existing.flatMap(row => row.ids));
    const extra: Fee[] = [];
    for (const fee of additions) {
      const id = ids.get(fee.ids[0]);
      if (id && !known.has(id) && Number.isFinite(fee.amount) && fee.amount >= 0) {
        extra.push({ ids: [id], amount: fee.amount });
        known.add(id);
      }
    }
    return [...existing, ...extra];
  };
  return { copy: { trips: unique(trips), charges: unique(charges.charges) },
    fees: amounts(fees, incoming.fees), rates: amounts(rates, incoming.rates) };
}
