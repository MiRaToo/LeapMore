import md5 from 'blueimp-md5';
import { secureGet, secureRemove, secureSet } from '../platform/secure.ts';
import { consumeDataset, deleteDataset, readDataset, saveDataset } from './localDatabase.ts';
import { isVehicleVin, normalizedVin } from './ha/discovery.ts';
import { addHistoryCopy, noHistory, type HistoryCopy, type Fee, type MovingHistory } from './historyCopy.ts';

export type HistoryOwner = { vin: string; scope: string; location: boolean };
type Ticket = { owner: string; vin: string; key: number[]; token: string; code: string; until: number; attempts: number };
type Envelope = { iv: Uint8Array<ArrayBuffer>; payload: ArrayBuffer };
const duration = 24 * 60 * 60_000;
const pending = (ticket: Ticket) => 'moving-history:' + ticket.token;
const secret = (vin: string) => 'history-transfer:' + md5(normalizedVin(vin));
export const copyKey = ({ scope, vin }: HistoryOwner) => 'copied-history:' + JSON.stringify([scope, normalizedVin(vin)]);
const associated = (ticket: Ticket) => new TextEncoder().encode(JSON.stringify([
  'leapmore-local-history-1', ticket.owner, ticket.vin, ticket.token, ticket.until,
]));
const invalid = () => new Error('迁移码无效或已过期，请核对车辆和迁移码。');
let queue = Promise.resolve();
function locked<T>(action: () => Promise<T>) {
  const task = queue.then(action);
  queue = task.then(() => {}, () => {});
  return task;
}
function valid(owner: HistoryOwner) {
  if (!isVehicleVin(owner.vin) || !owner.scope) throw invalid();
}
async function erase(ticket: Ticket) {
  await secureRemove(secret(ticket.vin));
  await deleteDataset(pending(ticket)).catch(() => {});
}
async function ticketFor(owner: HistoryOwner) {
  valid(owner);
  const previous = await secureGet<Ticket>(secret(owner.vin));
  if (!previous || previous.vin !== normalizedVin(owner.vin)) return null;
  if (previous.until <= Date.now() || previous.until > Date.now() + duration || previous.attempts >= 5) {
    await erase(previous);
    return null;
  }
  return previous;
}

// Authorization to move history is separate from access to the car. No server
// receives the code. Only a user on this installation can redeem it, once.
export function prepareTransfer(owner: HistoryOwner, rows: MovingHistory, signal: AbortSignal) {
  return locked(async () => {
    signal.throwIfAborted();
    const previous = await ticketFor(owner);
    if (!rows.trips.length && !rows.charges.length) throw new Error('没有可迁移的记录。');
    const key = crypto.getRandomValues(new Uint8Array(32));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ticket: Ticket = { owner: owner.scope, vin: normalizedVin(owner.vin), token: crypto.randomUUID(),
      key: Array.from(key), until: Date.now() + duration, attempts: 0,
      code: Array.from(crypto.getRandomValues(new Uint8Array(8)), n => String(n % 10)).join('') };
    const cipher = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt']);
    const payload = await crypto.subtle.encrypt({name: 'AES-GCM', iv, additionalData: associated(ticket)}, cipher,
      new TextEncoder().encode(JSON.stringify(rows)));
    signal.throwIfAborted();
    await saveDataset(pending(ticket), { iv, payload } satisfies Envelope);
    try {
      signal.throwIfAborted();
      await secureSet(secret(ticket.vin), ticket);
    } catch (error) {
      await deleteDataset(pending(ticket)).catch(() => {});
      throw error;
    }
    if (previous) await deleteDataset(pending(previous)).catch(() => {});
    if (signal.aborted) await erase(ticket);
    signal.throwIfAborted();
    return ticket.code;
  });
}

export function cancelTransfer(owner: HistoryOwner) {
  return locked(async () => {
    const ticket = await ticketFor(owner);
    if (ticket?.owner === owner.scope) await erase(ticket);
  });
}

export function acceptTransfer(owner: HistoryOwner, code: string, signal: AbortSignal) {
  return locked(async () => {
    signal.throwIfAborted();
    const ticket = await ticketFor(owner);
    if (!ticket || !/^\d{8}$/.test(code)) throw invalid();
    if (code !== ticket.code) {
      if (++ticket.attempts >= 5) await erase(ticket);
      else await secureSet(secret(ticket.vin), ticket);
      throw invalid();
    }
    const source = pending(ticket);
    const envelope = await readDataset<Envelope>(source);
    if (!envelope) throw invalid();
    const key = await crypto.subtle.importKey('raw', new Uint8Array(ticket.key), 'AES-GCM', false, ['decrypt']);
    const decoded = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: envelope.iv, additionalData: associated(ticket) },
      key, envelope.payload);
    const incoming = JSON.parse(new TextDecoder().decode(decoded)) as MovingHistory;
    signal.throwIfAborted();
    const keys = [copyKey(owner), 'charge-fees:' + owner.scope, 'charge-rates:' + owner.scope];
    await consumeDataset(source, keys, (_, [prior, fees, rates]) => {
      if (Date.now() >= ticket.until) throw invalid();
      const added = addHistoryCopy((prior ?? noHistory) as HistoryCopy, incoming,
        (fees ?? []) as Fee[], (rates ?? []) as Fee[], owner.location);
      return [added.copy, added.fees, added.rates];
    }, signal);
    // Even if the platform vault is temporarily unavailable, the encrypted
    // input is gone after commit and a second import cannot succeed.
    await secureRemove(secret(ticket.vin)).catch(() => {});
    return { trips: incoming.trips.length, charges: incoming.charges.length };
  });
}
