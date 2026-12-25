import { archivedChargePosition } from './chargePosition.ts';
import type { Point } from './measurements.ts';
import type { RawObservation } from './archiveTypes.ts';
import { datasetTransaction, readDataset } from '../localDatabase.ts';
import { BLOCK, Rows, load, type Table, type Size } from './archiveBlocks.ts';
import { secureUUID } from '../../platform/secureUUID.ts';
import { archiveKey, archivePointer } from './cacheKeys.ts';
import type { HAConfig } from './schema.ts';
import type { Archive } from './archive.ts';
import { ArchiveError } from './socket.ts';

type RecordRow = Archive['records'][string];
type Membership = Archive['membership'][string];
type StoredRecord = { key: string; record: RecordRow; membership?: Membership };

// Keep DB version 1 so an older app can still open all its data. The v2 pointer
// and snapshot are left intact for rollback and are never overwritten by v3.
export const archiveHead = (config: HAConfig, vehicle: string) => 'archive-v3:' + JSON.stringify([
  config.localScope, config.url, config.backendVehicle, !!config.hideLocation, vehicle,
]);
export interface ArchiveSnapshot {
  head: string;
  scope: string;
  generation: string;
  revision: string;
  cursor: string;
  observations: Size;
  events: Size;
  records: number;
  memberships: boolean;
}
const READ_BLOCKS = 8;
const stageKey = (head: string) => head + ':staging';
const range = (generation: string) => IDBKeyRange.bound([generation], [generation, []]);

export function archiveChanges() {
  return {
    observations: new Map<string, Archive['observations'][string] | null>(),
    events: new Map<string, Archive['events'][string]>(),
    records: new Map<string, RecordRow | null>(),
  };
}

// Every write rechecks ownership inside the IDB transaction. A stale request
// cannot replace a newer cursor, resurrect cleared data or consume another
// window's staging area. The first snapshot is built under a private generation.
export class ArchiveWriter {
  readonly snapshot: ArchiveSnapshot;
  readonly observations: Rows<Archive['observations'][string]>;
  readonly events: Rows<Archive['events'][string]>;
  readonly records = new Map<string, RecordRow | null>();
  readonly membership = new Map<string, Membership>();
  private signal: AbortSignal;
  private check?: () => void;
  private previous?: ArchiveSnapshot;
  private source?: ArchiveSnapshot;
  private staging?: string;
  private changed = false;
  private order?: string[];
  private removed = new Set<string>();

  constructor(head: string, scope: string, signal: AbortSignal, check?: () => void, previous?: ArchiveSnapshot, reset = false) {
    this.previous = previous;
    this.source = !reset && previous?.scope === scope ? previous : undefined;
    this.check = check;
    this.signal = signal;
    const prior = this.source;
    this.snapshot = {
      head, scope, generation: prior?.generation ?? secureUUID(), revision: secureUUID(),
      cursor: prior?.cursor ?? '', memberships: prior?.memberships ?? false, records: prior?.records ?? 0,
      observations: prior ? { ...prior.observations } : { next: 0, count: 0 },
      events: prior ? { ...prior.events } : { next: 0, count: 0 },
    };
    this.observations = new Rows('observations', this.snapshot.observations, signal, prior?.generation);
    this.events = new Rows('events', this.snapshot.events, signal, prior?.generation);
  }

  // Before the first bootstrap there is no prior revision to compare. Reserve
  // a private stage so a concurrent clear can invalidate even the first page.
  reserve() { return this.write(false); }

  private async write(complete: boolean) {
    const { head, generation } = this.snapshot;
    const stage = this.staging ?? (this.source ? secureUUID() : generation);
    await datasetTransaction<void>('readwrite', (store, finish, fail) => {
      const active = store.get(head), pending = store.get(stageKey(head));
      pending.onsuccess = () => {
        try {
          this.check?.();
          if (active.result?.revision !== this.previous?.revision || this.staging && pending.result !== stage) {
            throw new ArchiveError('conflict');
          }
          if (pending.result && pending.result !== stage) store.delete(range(pending.result));
          const save = () => {
            if (complete) {
              const batch = this.observations.writeIndexBatch(store, generation) ?? this.events.writeIndexBatch(store, generation);
              if (batch) {
                batch.onsuccess = () => {
                  try { this.check?.(); save(); } catch (error) { fail(error); }
                };
                return;
              }
            }
            this.observations.writeBlocks(store, complete ? generation : stage, complete);
            this.events.writeBlocks(store, complete ? generation : stage, complete);
            let marker: IDBRequest<IDBValidKey>;
            if (!complete) marker = store.put(stage, stageKey(head));
            else {
              for (const [key, record] of this.records) {
                const row = [generation, 'record', key];
                if (record) store.put({ key, record, membership: this.membership.get(key) }, row);
                else store.delete(row);
              }
              if (this.order) store.put(this.order, [generation, 'order']);
              if (this.previous && !this.source) store.delete(range(this.previous.generation));
              if (pending.result) store.delete(stageKey(head));
              marker = store.put(this.snapshot, head);
            }
            // Access may expire while a large write is queued. This is the
            // last IDB callback in which the entire batch is still abortable.
            marker.onsuccess = () => {
              try { this.check?.(); finish(); } catch (error) { fail(error); }
            };
          };
          // Only a large multi-page catch-up spills to a temporary generation.
          // Replay those blocks in the same transaction as the final cursor.
          if (complete && this.source && this.staging) {
            const scan = store.openCursor(range(stage));
            scan.onsuccess = () => {
              try {
                this.check?.();
                const cursor = scan.result;
                if (!cursor) return save();
                const [, table, block] = cursor.key as IDBValidKey[];
                store.put(cursor.value, [generation, table, block]);
                cursor.delete();
                cursor.continue();
              } catch (error) { fail(error); }
            };
          } else save();
        } catch (error) { fail(error); }
      };
    }, this.signal);
    this.staging = complete ? undefined : stage;
  }

  async apply(page: ReturnType<typeof archiveChanges>, unique: boolean) {
    this.signal.throwIfAborted();
    this.check?.();
    if (page.observations.size || page.events.size || page.records.size) this.changed = true;
    for (const [id, row] of page.observations) {
      if (!row) this.removed.add(id);
      else if (this.removed.size) this.removed.delete(id);
    }
    for (const [key, value] of page.records) {
      if (unique && this.records.has(key)) throw new ArchiveError('scope');
      this.records.set(key, value);
      this.membership.delete(key);
    }
    await Promise.all([
      this.observations.apply(page.observations, unique, this.staging),
      this.events.apply(page.events, unique, this.staging),
    ]);
    if (this.observations.buffered + this.events.buffered >= 16) await this.write(false);
  }

  async prepareRecords(supported: boolean) {
    // An upgraded server may start offering memberships for already-known rows.
    if (this.source && (this.removed.size || supported && !this.source.memberships)) {
      for await (const rows of archiveReader(this.source, this.signal, this.check).records()) {
        for (const { key, record, membership } of rows) {
          if (this.records.has(key)) continue;
          if (membership && this.removed.size && membership.observation_ids.some(id => this.removed.has(id))) {
            throw new ArchiveError('scope');
          }
          if (supported && !this.source.memberships) this.records.set(key, record);
        }
      }
    }
    this.snapshot.memberships = supported;
    const keys = [...this.records.keys()];
    const previous = this.source ? await load<StoredRecord>(
      keys.map(key => [this.source!.generation, 'record', key]), this.signal) : [];
    if (keys.some((key, i) => !!this.records.get(key) !== !!previous[i])) {
      const prior = this.source?.records ? await recordOrder(this.source, this.signal) : [];
      const order = new Set(prior);
      for (const [key, record] of this.records) {
        if (record) order.add(key);
        else order.delete(key);
      }
      this.order = [...order];
      this.snapshot.records = order.size;
    }
    const missing: [string, RecordRow][] = [];
    for (const [i, key] of keys.entries()) {
      const record = this.records.get(key);
      if (!record?.membership_revision || record.membership_coverage === 'unavailable') {
        this.membership.delete(key);
        continue;
      }
      const member = this.membership.get(key) ?? previous[i]?.membership;
      if (member?.membership_revision === record.membership_revision &&
          (!record.membership_coverage || member.coverage === record.membership_coverage) &&
          (record.observation_count == null || member.observation_ids.length === record.observation_count)) {
        if (this.removed.size && member.observation_ids.some(id => this.removed.has(id))) throw new ArchiveError('scope');
        this.membership.set(key, member);
      } else if (supported) missing.push([key, record]);
    }
    return missing;
  }

  async commit() {
    this.signal.throwIfAborted();
    this.check?.();
    if (!this.snapshot.cursor) throw new ArchiveError('pagination');
    if (!this.changed && this.source?.cursor === this.snapshot.cursor &&
        this.source.memberships === this.snapshot.memberships) {
      await archiveReader(this.source, this.signal, this.check).verify();
      return this.source;
    }
    await Promise.all([this.observations.splitIndex(), this.events.splitIndex()]);
    await this.write(true);
    return this.snapshot;
  }

  async discard() {
    if (!this.staging) return;
    const key = stageKey(this.snapshot.head);
    await datasetTransaction<void>('readwrite', store => {
      const pending = store.get(key);
      pending.onsuccess = () => {
        if (pending.result === this.staging) {
          store.delete(range(this.staging!));
          store.delete(key);
        }
      };
    });
  }
}

function ownsLegacy(config: HAConfig, vehicle: string, key: unknown) {
  if (typeof key !== 'string' || !key.startsWith('archive-v2:')) return false;
  try {
    const [, source, dataset] = JSON.parse(key.slice('archive-v2:'.length));
    return key === archiveKey(config, source, dataset, vehicle);
  } catch { return false; }
}

async function removeArchive(config: HAConfig, vehicle: string, rollback?: { snapshot: ArchiveSnapshot; data: Archive }, signal?: AbortSignal) {
  const head = archiveHead(config, vehicle), pointer = archivePointer(config, vehicle);
  await datasetTransaction<void>('readwrite', (store, finish, fail) => {
    const legacy = store.get(pointer), current = store.get(head), pending = store.get(stageKey(head));
    pending.onsuccess = () => {
      try {
        if (rollback) {
          config.checkHistoryAccess?.();
          // A crashed catch-up may have left a private stage. A downgrade
          // consumes only the last committed revision and invalidates that stage.
          if (current.result?.revision !== rollback.snapshot.revision ||
              !ownsLegacy(config, vehicle, rollback.snapshot.scope)) throw new ArchiveError('conflict');
          store.put(rollback.data, rollback.snapshot.scope);
          store.put(rollback.snapshot.scope, pointer);
        } else {
          if (ownsLegacy(config, vehicle, legacy.result)) store.delete(legacy.result);
          store.delete(pointer);
        }
        if (current.result) store.delete(range(current.result.generation));
        if (pending.result) store.delete(range(pending.result));
        store.delete(head);
        store.delete(stageKey(head)).onsuccess = () => {
          try {
            if (rollback) config.checkHistoryAccess?.();
            finish();
          } catch (error) { fail(error); }
        };
      } catch (error) { fail(error); }
    };
  }, signal);
}

export const clearArchive = (config: HAConfig, vehicle: string) => removeArchive(config, vehicle);

// Explicit local downgrade only. Include all increments since the migration.
// If old-format serialization exceeds quota, the complete v3 remains usable.
export async function restoreLegacyArchive(config: HAConfig, vehicle: string, signal: AbortSignal) {
  signal.throwIfAborted();
  config.checkHistoryAccess?.();
  const snapshot = await readDataset<ArchiveSnapshot>(archiveHead(config, vehicle));
  if (!snapshot) return;
  const reader = archiveReader(snapshot, signal, config.checkHistoryAccess);
  const data: Archive = { cursor: snapshot.cursor, observations: {}, events: {}, records: {}, membership: {} };
  for await (const block of reader.observations()) Object.assign(data.observations, block);
  for await (const block of reader.events()) Object.assign(data.events, block);
  for await (const rows of reader.records()) for (const { key, record, membership } of rows) {
    data.records[key] = record;
    if (membership) data.membership[key] = membership;
  }
  await removeArchive(config, vehicle, { snapshot, data }, signal);
}

async function recordOrder(snapshot: ArchiveSnapshot, signal?: AbortSignal) {
  const [keys] = await load<string[]>([[snapshot.generation, 'order']], signal);
  if (!keys || keys.length !== snapshot.records || new Set(keys).size !== keys.length) {
    throw new ArchiveError('resync_required');
  }
  return keys;
}

export function archiveReader(snapshot: ArchiveSnapshot, signal?: AbortSignal, check?: () => void) {
  // Check the revision inside each read transaction. A reset, edit or purge
  // during export must never mix generations in one file.
  const read = <T>(table: Table, lower: number) =>
    datasetTransaction<T[]>('readonly', (store, finish, fail) => {
      const { head, generation, revision } = snapshot;
      const active = store.get(head);
      const bounds = IDBKeyRange.bound([generation, table, lower], [generation, table, []], true);
      const rows = store.getAll(bounds, READ_BLOCKS);
      rows.onsuccess = () => {
        try {
          check?.();
          if (active.result?.revision !== revision) throw new ArchiveError('archive_unavailable');
          finish(rows.result);
        } catch (error) { fail(error); }
      };
    }, signal);
  async function* blocks<K extends Table>(table: K) {
    const { next, count } = snapshot[table];
    let total = 0;
    for (let first = 0; first < Math.ceil(next / BLOCK); first += READ_BLOCKS) {
      const rows = await read<Archive[K]>(table, first - 1);
      if (rows.length !== Math.min(READ_BLOCKS, Math.ceil(next / BLOCK) - first)) throw new ArchiveError('archive_unavailable');
      for (const block of rows) {
        total += Object.keys(block).length;
        yield block;
      }
    }
    if (total !== count) throw new ArchiveError('archive_unavailable');
  }
  async function* records() {
    if (!snapshot.records) return;
    const keys = await recordOrder(snapshot, signal);
    for (let i = 0; i < keys.length; i += 64) {
      const group = keys.slice(i, i + 64);
      const rows = await load<StoredRecord>(group.map(key => [snapshot.generation, 'record', key]), signal);
      await verify();
      yield rows.map((row, index) => {
        if (!row || row.key !== group[index]) throw new ArchiveError('archive_unavailable');
        return row;
      });
    }
  }
  const verify = () => datasetTransaction<void>('readonly', (store, finish, fail) => {
    const current = store.get(snapshot.head);
    current.onsuccess = () => {
      try {
        check?.();
        if (current.result?.revision !== snapshot.revision) throw new ArchiveError('archive_unavailable');
        finish();
      } catch (error) { fail(error); }
    };
  }, signal);
  return { cursor: snapshot.cursor, observations: () => blocks('observations'), events: () => blocks('events'), records, verify };
}
export type ArchiveReader = ReturnType<typeof archiveReader>;

// A paired HA may still predate per-session positions. Resolve only the
// requested charge memberships, in the same vehicle and snapshot revision.
export async function readChargePositions(config: HAConfig, vehicle: string, sessions: [string, number, number][],
  signal: AbortSignal) {
  const result = new Map<string, Point>();
  if (config.hideLocation || !vehicle || !sessions.length) return result;
  config.checkHistoryAccess?.();
  const head = archiveHead(config, vehicle);
  const snapshot = await readDataset<ArchiveSnapshot>(head);
  if (!snapshot?.memberships || snapshot.head !== head) return result;
  const reader = archiveReader(snapshot, signal, config.checkHistoryAccess);
  const observations = new Rows<RawObservation>('observations', snapshot.observations, signal, snapshot.generation);
  for (let i = 0; i < sessions.length; i += READ_BLOCKS) {
    const group = sessions.slice(i, i + READ_BLOCKS);
    const records = await load<StoredRecord>(group.map(([id]) => [snapshot.generation, 'record', 'charge:' + id]), signal);
    await reader.verify();
    const pending = records.flatMap((item, index) => {
      const [id, start, end] = group[index];
      const record = item?.record, membership = item?.membership;
      if (!record || record.kind !== 'charge' || record.vehicle_id !== vehicle || record.record_id !== id ||
          !membership || membership.coverage === 'unavailable' || membership.membership_revision !== record.membership_revision) return [];
      return [{ id, start, end, ids: membership.observation_ids }];
    });
    // Nearly all sessions resolve on their first frame. Fetch further
    // blocks only for sessions without a usable fix.
    for (let offset = 0; pending.some(row => !result.has(row.id) && offset < row.ids.length); offset += BLOCK) {
      const batch = pending.filter(row => !result.has(row.id) && offset < row.ids.length);
      const frames = await observations.read(batch.flatMap(row => row.ids.slice(offset, offset + BLOCK)));
      await reader.verify();
      for (const row of batch) for (const id of row.ids.slice(offset, offset + BLOCK)) {
        const sample = frames.get(id);
        if (sample?.vehicle_id !== vehicle || sample.observation_id !== id) continue;
        const fix = archivedChargePosition(sample, row.start, row.end);
        if (fix) { result.set(row.id, fix); break; }
      }
    }
  }
  return result;
}
