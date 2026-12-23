// The VIN owns finished records. Raw recorder frames, server cursors and
// credentials stay in their original sync stores and are never moved here.
import { isVehicleVin, normalizedVin } from './ha/discovery.ts';
import { copyHistory, copyId, type HistoryCopy } from './historyCopy.ts';
import { datasetTransaction } from './localDatabase.ts';
import type { VinHistory, VinTrack } from './vinHistory.ts';
import type { Charge, Trip } from './ha/measurements.ts';

export function vehicleHistoryScope(raw: string) {
  const vin = normalizedVin(raw);
  if (!isVehicleVin(vin)) throw new Error('无法核对完整车架号。');
  return 'vin-v1:' + vin;
}
const prefix = (vin: string) => 'records:' + vehicleHistoryScope(vin) + ':';
const tracksPrefix = (vin: string) => 'tracks:' + vehicleHistoryScope(vin) + ':';
const resetKey = (vin: string) => 'cleared:' + vehicleHistoryScope(vin);
type Entry = { trip: Trip; track?: VinTrack } | { charge: Charge; fee?: number; rate?: number };
export type Archive = VinHistory & {
  cleared: number; incomplete?: boolean;
  legacyRemoved?: { trips: Set<string>; charges: Set<string> };
};

export async function readVehicleArchive(vin: string, location: boolean, signal: AbortSignal): Promise<Archive> {
  const key = prefix(vin);
  const [rows, cleared] = await datasetTransaction<[Entry[], number]>('readonly', (store, finish) => {
    const reset = store.get(resetKey(vin));
    const entries = store.getAll(IDBKeyRange.bound(key, key + '\uffff'));
    entries.onsuccess = () => finish([entries.result, reset.result ?? 0]);
  }, signal);
  const result: Archive = { vin: normalizedVin(vin), cleared, trips: [], charges: [], fees: new Map(), rates: new Map(), tracks: new Map() };
  for (const row of rows) {
    if ('trip' in row) {
      result.trips.push(location ? row.trip : { ...row.trip, route: [], pointCount: 0 });
      if (location && row.track) result.tracks.set(row.trip.id, row.track);
    } else {
      result.charges.push(location ? row.charge : { ...row.charge, position: undefined });
      if (row.fee != null) result.fees.set(row.charge.id, row.fee);
      if (row.rate != null) result.rates.set(row.charge.id, row.rate);
    }
  }
  return result;
}

// Move cached routes into separate VIN keys in the same transaction as the
// summaries. Reading a list never has to load every 20,000-point track.
function preserveTrack(store: IDBObjectStore, vin: string, trip: Trip, track: VinTrack,
  fail: (reason: unknown) => void) {
  const result: VinTrack = {};
  for (const size of ['full', 'preview'] as const) {
    const source = track[size];
    if (!source) continue;
    const destination = tracksPrefix(vin) + trip.id + ':' + size;
    result[size] = destination;
    if (source === destination) continue;
    const request = store.get(source);
    request.onsuccess = () => {
      try {
        if (Array.isArray(request.result)) store.put(request.result, destination);
      } catch (error) { fail(error); }
    };
  }
  return result;
}

// Upserts only. A later restricted grant, shorter history window or interrupted
// upgrade must never replace a previously saved route or erase an older row.
export function storeVehicleRows(vin: string, rows: HistoryCopy, location: boolean,
  signal: AbortSignal, metadata?: VinHistory) {
  const key = prefix(vin);
  signal.throwIfAborted();
  if (metadata && metadata.vin !== normalizedVin(vin)) throw new Error('车辆记录不匹配。');
  const clean = copyHistory(rows, location);
  if (!clean.trips.length && !clean.charges.length) return Promise.resolve();
  return datasetTransaction<void>('readwrite', (store, finish, fail) => {
    const reset = store.get(resetKey(vin));
    reset.onsuccess = () => {
      try {
        const save = (row: Trip | Charge, entry: Entry) => {
          if (row.endedAt == null || row.endedAt <= (reset.result ?? 0)) return;
          const id = key + row.id;
          const old = store.get(id);
          old.onsuccess = () => {
            try {
              const prior = old.result as Entry | undefined;
              if (prior && 'trip' in prior && 'trip' in entry) {
                if (prior.trip.route.length > entry.trip.route.length) entry.trip = prior.trip;
                if (prior.track) entry.track = {
                  full: prior.track.full ?? entry.track?.full, preview: prior.track.preview ?? entry.track?.preview,
                };
              } else if (prior && 'charge' in prior && 'charge' in entry) {
                entry.charge.position ??= prior.charge.position;
                entry.fee = prior.fee ?? entry.fee;
                entry.rate = prior.rate ?? entry.rate;
              }
              if (location && 'trip' in entry && entry.track) {
                entry.track = preserveTrack(store, vin, entry.trip, entry.track, fail);
              }
              store.put(entry, id);
            } catch (error) { fail(error); }
          };
        };
        for (const trip of clean.trips) save(trip, { trip, track: location ? metadata?.tracks.get(trip.id) : undefined });
        for (const charge of clean.charges) save(charge, { charge, fee: metadata?.fees.get(charge.id), rate: metadata?.rates.get(charge.id) });
        finish();
      } catch (error) { fail(error); }
    };
  }, signal);
}

// Use lightweight identities on frequent telemetry refreshes. Route samples
// and curves are copied only for completed records that need a write.
export function pendingVehicleRows(rows: HistoryCopy, known: HistoryCopy) {
  const trips = new Map(known.trips.map(t => [t.id, t]));
  const charges = new Map(known.charges.map(c => [c.id, c]));
  return {
    trips: rows.trips.filter(t => {
      if (t.endedAt == null || t.mileageRemainder) return false;
      const prior = trips.get(copyId('trip', t));
      return !prior || t.route.length > prior.route.length || (t.complete && !prior.complete);
    }),
    charges: rows.charges.filter(c => {
      if (c.active || c.endedAt == null) return false;
      const prior = charges.get(copyId('charge', c));
      return !prior || (c.position && !prior.position) || (!c.partial && prior.partial);
    }),
  };
}

export function clearVehicleArchive(vin: string) {
  const key = prefix(vin);
  return datasetTransaction<void>('readwrite', (store, finish) => {
    store.put(Date.now(), resetKey(vin));
    store.delete(IDBKeyRange.bound(key, key + '\uffff'));
    const tracks = tracksPrefix(vin);
    store.delete(IDBKeyRange.bound(tracks, tracks + '\uffff'));
    for (const kind of ['charge-fees', 'charge-rates', 'deleted-trips', 'deleted-charges']) {
      store.delete(kind + ':' + vehicleHistoryScope(vin));
    }
    finish();
  });
}
