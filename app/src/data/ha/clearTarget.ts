import { isVehicleVin, normalizedVin } from './discovery.ts';
import type { ArchiveVehicle } from './archive.ts';

export class UnverifiedClearTarget extends Error {
  constructor() { super('无法核对当前车辆。'); }
}

interface ClearSelection {
  requestedVin: string;
  activeVin: string;
  binding?: { vin: string; archiveId: string };
  archives?: readonly ArchiveVehicle[];
}

// Standalone HA uses one "ha-local" slot for every vehicle. Its last saved
// binding may still belong to another VIN after a switch or an offline start.
// Capture the verified identifiers before stopping any recorder or clearing data.
export function resolveClearTarget({ requestedVin, activeVin, binding, archives }: ClearSelection) {
  const vin = normalizedVin(requestedVin);
  if (!isVehicleVin(vin) || (!activeVin && !binding) ||
    (activeVin && normalizedVin(activeVin) !== vin) ||
    (binding && normalizedVin(binding.vin) !== vin)) throw new UnverifiedClearTarget();
  const matches = archives?.filter(row => normalizedVin(row.vin) === vin);
  if (matches && (matches.length > 1 || (matches.length === 1 && !matches[0].vehicle_id)))
    throw new UnverifiedClearTarget();
  const archiveId = matches?.[0]?.vehicle_id || binding?.archiveId;
  if (archiveId && (typeof archiveId !== 'string' ||
    archives?.some(row => row.vehicle_id === archiveId && normalizedVin(row.vin) !== vin))) {
    throw new UnverifiedClearTarget();
  }
  return { vin, archiveId };
}
