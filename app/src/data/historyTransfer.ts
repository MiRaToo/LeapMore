import md5 from 'blueimp-md5';
import { secureGet, secureRemove } from '../platform/secure.ts';
import { deleteDataset, updateDatasets } from './localDatabase.ts';
import { isVehicleVin, normalizedVin } from './ha/discovery.ts';
import { addHistoryCopy, noHistory, type HistoryCopy, type Fee, type MovingHistory } from './historyCopy.ts';

export type HistoryOwner = { vin: string; scope: string; location: boolean };
export const copyKey = ({ scope, vin }: HistoryOwner) => 'copied-history:' + JSON.stringify([scope, normalizedVin(vin)]);

// Keep the old source intact. Only the local snapshot, fees and rates change.
export async function mergeLocalHistory(owner: HistoryOwner, incoming: MovingHistory & { vin: string }, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!owner.scope || !isVehicleVin(owner.vin) || normalizedVin(owner.vin) !== normalizedVin(incoming.vin)) {
    throw new Error('无法核对本车的完整车架号。');
  }
  const keys = [copyKey(owner), 'charge-fees:' + owner.scope, 'charge-rates:' + owner.scope];
  await updateDatasets(keys, ([prior, fees, rates]) => {
    const added = addHistoryCopy((prior ?? noHistory) as HistoryCopy, incoming,
      (fees ?? []) as Fee[], (rates ?? []) as Fee[], owner.location);
    return [added.copy, added.fees, added.rates];
  }, signal);
}

// Clear pending encrypted payloads left by older installations on local reset.
export async function clearLegacyTransfer(owner: HistoryOwner) {
  const vin = normalizedVin(owner.vin);
  const key = 'history-transfer:' + md5(vin);
  const ticket = await secureGet<{ owner: string; vin: string; token: string }>(key);
  if (ticket?.owner !== owner.scope || ticket.vin !== vin) return;
  await secureRemove(key);
  await deleteDataset('moving-history:' + ticket.token);
}
