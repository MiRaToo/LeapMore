import { reconcileCharges, sampledCharges } from './cloud/charges.ts';
import { readCloudFrames } from './cloud/frameStore.ts';
import { favoriteScope } from './favoriteScope.ts';
import { isVehicleVin, normalizedVin } from './ha/discovery.ts';
import { deriveTrips, withChargePositions, type Charge, type TrackSample, type Trip } from './ha/measurements.ts';
import { copyHistory, includeCopy, noHistory, type Fee, type HistoryCopy } from './historyCopy.ts';
import { datasetTransaction, readDataset, readSetting, saveDataset, updateDataset } from './localDatabase.ts';
import type { Vehicle } from './types.ts';
import type { VehicleEnergySettings } from './vehicleEnergy.ts';

// No credentials or sync cursors here. The active connection keeps exclusive
// ownership of live operations. All other sources are read locally, as replays.
export type VinSource = { owner: string; phone?: string; ledger?: string };
export type VinTrack = { full?: string; preview?: string };
export type VinHistory = HistoryCopy & {
  vin: string; tracks: Map<string, VinTrack>; fees: Map<string, number>; rates: Map<string, number>;
};
const ledgerPrefix = 'ha-saved-records:';
const copyPrefix = 'copied-history:';
const indexKey = (vin: string) => 'vin-history-sources:' + vin;
const cutoffKey = (vin: string, owner: string) => 'vin-history-clear:' + JSON.stringify([vin, owner]);

// Clearing the current connection must not destroy another account's private
// source data, or immediately bring its old rows back into the cleared view.
export function clearVinView(vin: string, owner: string) {
  return saveDataset(cutoffKey(normalizedVin(vin), owner), Date.now());
}

function keysWithPrefix(prefix: string, signal: AbortSignal) {
  return datasetTransaction<string[]>('readonly', (store, finish) => {
    const keys = store.getAllKeys(IDBKeyRange.bound(prefix, prefix + '\uffff'));
    keys.onsuccess = () => finish(keys.result as string[]);
  }, signal);
}

function parts(key: string, prefix: string): string[] {
  try {
    const value = JSON.parse(key.slice(prefix.length));
    if (Array.isArray(value) && value.every(part => typeof part === 'string' && part)) return value;
  } catch { /* Ignore unidentifiable old data. */ }
  return [];
}

async function sourcesFor(vin: string, current: VinSource, signal?: AbortSignal) {
  // Direct frame keys contain opaque account/vehicle IDs, not VINs. If an
  // upstream ID is ever reused for a different car, never replay that key.
  if (current.phone) {
    const binding = 'vin-history-phone:' + current.phone;
    const existing = await readDataset<string>(binding);
    if (existing !== vin && existing !== '') {
      await updateDataset<string>(binding, old => old === undefined || old === vin ? vin : '', signal);
    }
  }
  const key = indexKey(vin);
  const known = await readDataset<VinSource[]>(key) ?? [];
  const matches = (s: VinSource) => s.owner === current.owner && s.phone === current.phone && s.ledger === current.ledger;
  if (known.some(matches)) return known;
  return updateDataset<VinSource[]>(key, (prior = []) => prior.some(matches) ? prior : [...prior, current], signal);
}

// Older phone caches use account + vehicle ID. Preserve the verified mapping
// before removing that session, even if the records view has never loaded.
export async function rememberPhoneHistory(account: string,
  vehicles: readonly Pick<Vehicle, 'id' | 'vin' | 'shared' | 'grants' | 'shareExpiresAt'>[]) {
  if (!account) return;
  const seen = new Set<string>();
  for (const car of vehicles) {
    const vin = normalizedVin(car.vin);
    if (!car.id || !isVehicleVin(vin) || car.grants?.mileage === false ||
        (car.shared && (!car.grants?.mileage || car.shareExpiresAt && car.shareExpiresAt <= Date.now()))) continue;
    const phone = account + ':' + car.id;
    if (seen.has(phone + vin)) continue;
    seen.add(phone + vin);
    const owner = JSON.stringify(['private-v2', favoriteScope('cloud', phone, undefined, '', car.id)]);
    await sourcesFor(vin, { owner, phone });
  }
}

// 0.2.0 saved the complete VIN in the ledger key, but kept annotations
// separately. Use a verified old binding to recover their exact owner.
function previousOwners(vin: string) {
  const result = new Map<string, string>();
  const bindings = readSetting<Record<string, { vin: string }>>('haAutoBindings.v2', {});
  for (const [key, binding] of Object.entries(bindings)) {
    const [scope, url, id] = parts(key, '');
    if (!scope || !url || !id || normalizedVin(binding?.vin) !== vin) continue;
    const favorite = scope.startsWith('backend:')
      ? favoriteScope('backend', scope.replace(/:no-position$/, '') + ':' + id, undefined, '', id)
      : favoriteScope('ha', '', scope, vin, id);
    result.set(ledgerPrefix + JSON.stringify([scope, url, vin]), JSON.stringify(['private-v2', favorite]));
  }
  return result;
}

function lookup(entries: (Fee & { automatic?: boolean })[] = []) {
  const amounts = new Map<string, number>();
  for (const entry of entries) if (!entry.automatic) for (const id of entry.ids) amounts.set(id, entry.amount);
  return { get: (row: Charge) => amounts.get(row.id) ?? (row.sampledId ? amounts.get(row.sampledId) : undefined) };
}

async function annotations(owner: string, phone?: string) {
  const legacy = phone && JSON.stringify(['phone', phone]);
  async function withLegacy<T>(prefix: string) {
    const current = await readDataset<T>(prefix + owner);
    return current === undefined && legacy ? readDataset<T>(prefix + legacy) : current;
  }
  const [trips, charges, fees, rates] = owner ? await Promise.all([
    withLegacy<string[]>('deleted-trips:'), readDataset<string[]>('deleted-charges:' + owner),
    withLegacy<Fee[]>('charge-fees:'), readDataset<Fee[]>('charge-rates:' + owner),
  ]) : [];
  return { trips: new Set(trips), charges: new Set(charges), prices: { ...lookup(fees), rate: lookup(rates) } };
}

// Only load individual routes when opening a detail, export or visible thumbnail.
export async function readVinTrack(track: VinTrack, trip: Trip, preview: boolean, allowPreview = true) {
  const key = preview && track.preview || track.full || (allowPreview && track.preview);
  const rows = key ? await readDataset<TrackSample[]>(key) : undefined;
  return rows?.filter(p => p.at >= trip.startedAt && trip.endedAt != null && p.at <= trip.endedAt) ?? [];
}

export async function readVinHistory(rawVin: string, current: VinSource, location: boolean,
  settings: VehicleEnergySettings, signal: AbortSignal): Promise<VinHistory> {
  const vin = normalizedVin(rawVin);
  if (!isVehicleVin(vin) || !current.owner) throw new Error('无法核对本车的完整车架号。');
  const windowPrefix = 'ha-ledger-v3:';
  const [sources, ledgers, copies, windows, cutoff = 0] = await Promise.all([
    sourcesFor(vin, current, signal), keysWithPrefix(ledgerPrefix, signal), keysWithPrefix(copyPrefix, signal),
    keysWithPrefix(windowPrefix, signal),
    readDataset<number>(cutoffKey(vin, current.owner)),
  ]);
  const owners = previousOwners(vin);
  const phones = new Map<string, string>();
  for (const { owner, phone, ledger } of sources) {
    if (ledger) owners.set(ledger, owner);
    if (phone && phone !== current.phone) phones.set(phone, owner);
  }
  const phoneByOwner = new Map(Array.from(phones, ([phone, owner]) => [owner, phone]));
  const fees = new Map<string, number>(), rates = new Map<string, number>(), tracks = new Map<string, VinTrack>();
  let history = noHistory;
  const notes = new Map<string, Awaited<ReturnType<typeof annotations>>>();
  async function add(rows: HistoryCopy | undefined, owner: string, prefix?: string) {
    signal.throwIfAborted();
    if (!rows) return;
    const saved = notes.get(owner) ?? await annotations(owner, phoneByOwner.get(owner));
    notes.set(owner, saved);
    const trips = rows.trips.filter(t => t.endedAt != null && t.endedAt > cutoff &&
      !saved.trips.has(t.id) && !t.formerIds?.some(id => saved.trips.has(id)));
    const charges = rows.charges.filter(c => !c.active && c.endedAt != null && c.endedAt > cutoff &&
      !saved.charges.has(c.id) && !(c.sampledId && saved.charges.has(c.sampledId)));
    const copy = copyHistory({ trips, charges }, location, saved.prices);
    if (location && prefix && trips.length) {
      const keys = new Set(await keysWithPrefix(prefix, signal));
      trips.forEach((trip, i) => {
        if (!trip.id.startsWith('ha-trip-')) return;
        const base = prefix + JSON.stringify(trip.id.slice(8)) + ':';
        const full = keys.has(base + 20000) ? base + 20000 : undefined;
        const preview = keys.has(base + 120) ? base + 120 : undefined;
        if (full || preview) tracks.set(copy.trips[i].id, { full, preview });
      });
    }
    for (const fee of copy.fees) fees.set(fee.ids[0], fee.amount);
    for (const rate of copy.rates) rates.set(rate.ids[0], rate.amount);
    const merged = includeCopy({ trips: history.trips, aliases: new Map() },
      { charges: history.charges, aliases: new Map() }, copy);
    for (const [id, aliases] of merged.trips.aliases) {
      const track = aliases.map(key => tracks.get(key)).find(Boolean);
      if (track && !tracks.get(id)?.full) tracks.set(id, track);
    }
    for (const [id, aliases] of merged.charges.aliases) for (const map of [fees, rates]) {
      const amount = aliases.map(key => map.get(key)).find(value => value !== undefined);
      if (amount !== undefined && !map.has(id)) map.set(id, amount);
    }
    history = { trips: merged.trips.trips, charges: merged.charges.charges };
  }
  // A legacy window is only a fallback. A newer saved ledger can be
  // intentionally empty after reconciliation or clearing.
  const ledgerKeys = new Map(ledgers.map(key => [key, key]));
  const widest = new Map<string, number>();
  for (const key of windows) {
    let value: unknown;
    try { value = JSON.parse(key.slice(windowPrefix.length)); } catch { continue; }
    if (!Array.isArray(value) || value.length !== 4) continue;
    const [scope, url, car, days] = value;
    if (typeof scope !== 'string' || typeof url !== 'string' || typeof car !== 'string' ||
        normalizedVin(car) !== vin || !Number.isInteger(days) || days <= 0) continue;
    const saved = ledgerPrefix + JSON.stringify([scope, url, car]);
    if (ledgerKeys.get(saved) === saved || days <= (widest.get(saved) ?? 0)) continue;
    widest.set(saved, days);
    ledgerKeys.set(saved, key);
  }
  for (const [key, storage] of ledgerKeys) {
    const [scope, url, car] = parts(key, ledgerPrefix);
    if (!scope || !url || normalizedVin(car) !== vin || key === current.ledger) continue;
    const prefix = 'ha-track:' + JSON.stringify([scope, url, car]) + ':';
    await add(await readDataset<HistoryCopy>(storage), owners.get(key) ?? '', prefix);
  }
  for (const [key, owner] of phones) {
    signal.throwIfAborted();
    if (await readDataset<string>('vin-history-phone:' + key) !== vin) continue;
    const frames = await readCloudFrames('cloud-frames:' + key);
    const official = await readDataset<{ rows: Charge[] }>('cloud-charges:' + key);
    const now = Date.now();
    const charges = reconcileCharges(official?.rows ?? [], sampledCharges(frames, settings.capacityKwh, now), settings);
    await add({ trips: deriveTrips(frames, 'live', settings.capacityKwh, now),
      charges: location ? withChargePositions(charges, frames) : charges }, owner);
  }
  for (const key of copies) {
    const [owner, car] = parts(key, copyPrefix);
    if (owner && owner !== current.owner && normalizedVin(car) === vin) await add(await readDataset<HistoryCopy>(key), owner);
  }
  signal.throwIfAborted();
  return { ...history, vin, fees, rates, tracks };
}
