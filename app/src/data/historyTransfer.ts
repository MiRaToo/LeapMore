import md5 from 'blueimp-md5';
import { secureGet, secureRemove } from '../platform/secure.ts';
import { deleteDataset } from './localDatabase.ts';
import { normalizedVin } from './ha/discovery.ts';

// Clear pending encrypted payloads left by older installations on local reset.
export async function clearLegacyTransfer(owner: { scope: string; vin: string }) {
  const vin = normalizedVin(owner.vin);
  const key = 'history-transfer:' + md5(vin);
  const ticket = await secureGet<{ owner: string; vin: string; token: string }>(key);
  if (ticket?.owner !== owner.scope || ticket.vin !== vin) return;
  await secureRemove(key);
  await deleteDataset('moving-history:' + ticket.token);
}
