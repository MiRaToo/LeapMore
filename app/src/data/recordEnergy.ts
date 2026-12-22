import { numberOf, type Charge, type Trip } from './ha/measurements.ts';
import type { ChargeSession, EnergyBasis, EnergyDay } from './types.ts';
import { capacityLimits, estimateSocEnergy, socPercent, validChargeEfficiency, type VehicleEnergySettings } from './vehicleEnergy.ts';

type Raw = Record<string, unknown>;
const positiveOrZero = (value: unknown) => {
  const n = numberOf(value);
  return n !== null && n >= 0 ? n : null;
};
const percentage = (value: unknown) => socPercent(numberOf(value));

export function backendEnergyBasis(source: unknown): EnergyBasis {
  return source === 'official' || source === 'power' || source === 'mixed' || source === 'soc' ? source : 'unknown';
}

// Older HA charge indexes may name the evidence only inside energy. Do not
// infer a method from the presence of a percentage, a curve or an amount.
function indexedBasis(index: Raw | undefined, raw: Raw): EnergyBasis {
  if (raw.energy_basis === 'official' || index?.basis === 'official_charge_record') return 'official';
  if (raw.energy_source !== undefined) return backendEnergyBasis(raw.energy_source);
  const sources = index?.basis === 'battery_vehicle_estimate' && (index.evidence === 'estimated' || index.evidence === undefined) ? index.sources :
    raw.energy_basis === 'estimated' ? raw.sources : undefined;
  if (!Array.isArray(sources) || !sources.length || sources.some(s => !['soc', 'power', 'mixed'].includes(s))) return 'unknown';
  return sources.every(s => s === 'power') ? 'power' : sources.every(s => s === 'soc') ? 'soc' : 'mixed';
}

export function chargeEnergyFacts(raw: Raw) {
  const index = raw.energy && typeof raw.energy === 'object' && !Array.isArray(raw.energy) ? raw.energy as Raw : undefined;
  const official = positiveOrZero(raw.official_energy_kwh);
  const energyBasis = official !== null ? 'official' : indexedBasis(index, raw);
  const powerKwh = positiveOrZero(raw.power_kwh), socDeltaPct = percentage(raw.soc_delta_pct);
  const energyComponents = raw.energy_source === 'mixed' && energyBasis === 'mixed' &&
    powerKwh !== null && powerKwh > 0 && socDeltaPct !== null && socDeltaPct > 0
    ? { powerKwh, socDeltaPct } : undefined;
  const partial = raw.partial === true || !!index && (raw.phase !== 'completed' || index.coverage !== 'complete');
  return { kwh: official ?? positiveOrZero(index?.kwh ?? raw.kwh), energyBasis, energyComponents, partial,
    socStart: percentage(raw.soc_start), socEnd: percentage(raw.soc_end) };
}

function usableCapacity(settings: VehicleEnergySettings) {
  const value = settings.capacityKwh;
  return value !== null && Number.isFinite(value) && value >= capacityLimits.min && value <= capacityLimits.max ? value : null;
}

function tripEnergy(row: Trip, capacity: number | null): Trip {
  if (row.source !== 'ha' && row.source !== 'replay') return row;
  if (row.energyBasis !== 'soc') return row.energyBasis ? row : { ...row, energyBasis: 'unknown' };
  // Missing GPS alone is not an energy gap (the device may lack location access).
  const complete = !row.reconstructed && !row.mileageRemainder && row.endedAt !== null && row.endedAt > row.startedAt;
  const energyKwh = complete ? estimateSocEnergy(percentage(row.socEnd), percentage(row.socStart), capacity) : null;
  const efficiency = row.distanceKm !== null && row.distanceKm >= 0.5 && energyKwh !== null ? energyKwh * 100 / row.distanceKm : null;
  return { ...row, energyKwh, efficiency };
}

export function chargeEnergy(row: Charge, settings: VehicleEnergySettings): Charge {
  if (row.source !== 'ha' && row.source !== 'replay') return row;
  const energyBasis = row.energyBasis ?? 'unknown';
  const complete = !row.active && !row.partial && row.endedAt !== null && row.endedAt > row.startedAt;
  let kwh = row.kwh;
  if (energyBasis === 'soc') {
    kwh = complete ? estimateSocEnergy(percentage(row.socStart), percentage(row.socEnd), usableCapacity(settings)) : null;
  } else if (energyBasis === 'mixed' && row.energyComponents) {
    // Only sum disjoint, explicitly identified intervals. Without this split
    // the original mixed amount stays labelled as a backend estimate.
    const power = positiveOrZero(row.energyComponents.powerKwh);
    const soc = complete ? estimateSocEnergy(0, percentage(row.energyComponents.socDeltaPct), usableCapacity(settings)) : null;
    kwh = soc !== null && power !== null ? power + soc : null;
  }
  // Apply the same plausibility limit as the phone's sampled charges.
  if ((energyBasis === 'soc' || energyBasis === 'mixed' && row.energyComponents) && kwh !== null &&
      row.endedAt !== null && kwh > 400 * (row.endedAt - row.startedAt) / 3_600_000) kwh = null;
  // Grid and cost fields on HA are estimates using HA's tariff. Fees use the
  // battery-side kWh once with the local tariff, never the remote grid value.
  const efficiency = row.type === 'ac' ? settings.acEfficiency : row.type === 'dc' ? settings.dcEfficiency : null;
  const gridKwh = complete && kwh !== null && efficiency !== null && validChargeEfficiency(efficiency) ? kwh * 100 / efficiency : null;
  return { ...row, energyBasis, kwh, gridKwh, cost: null };
}

// Keep the raw ledger, copied history and QueryClient cache unchanged. The
// projection runs after duplicate matching so a measured value wins once.
export function applyRecordEnergy(rows: { trips: Trip[]; charges: Charge[] }, settings: VehicleEnergySettings) {
  const capacity = usableCapacity(settings);
  return { trips: rows.trips.map(row => tripEnergy(row, capacity)), charges: rows.charges.map(row => chargeEnergy(row, settings)) };
}

export function preferChargeEnergy(current: ChargeSession, other: ChargeSession) {
  if (other.kwh === null || current.type !== 'unknown' && other.type !== 'unknown' && current.type !== other.type) return false;
  if (current.kwh !== null && current.energyBasis === 'official') return false;
  if (other.energyBasis === 'official') return true;
  if (current.kwh !== null && current.energyBasis === 'power') return false;
  if (other.energyBasis === 'power') return true;
  return current.kwh === null && current.energyBasis !== 'soc' && current.energyBasis !== 'mixed';
}

export function dailyReading(cloud: EnergyDay | undefined, ha: EnergyDay | undefined, local: EnergyDay | undefined,
  trips: { km: number | null; kwh: number | null; missing?: boolean } | undefined, km: number | null) {
  if (cloud?.kwh != null) return cloud.kwh;
  if (!ha?.estimatedFromTrips && ha?.kwh != null) return ha.kwh;
  if (local?.kwh != null) return local.kwh;
  // Do not divide a subset of the day's energy by its entire mileage.
  if (!trips || trips.missing || km !== null && (trips.km === null || Math.abs(km - trips.km) > Math.max(0.1, km * 0.01))) return null;
  return trips.kwh;
}
