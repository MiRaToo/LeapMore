import { ArchiveError, usingHASocket } from './socket.ts';
import { BackendError, loadBackend, usingBackendHistory } from './backend.ts';
export { ArchiveError } from './socket.ts';
import { readDataset } from '../localDatabase.ts';
import { ArchiveWriter, archiveChanges, archiveHead, type ArchiveSnapshot } from './archiveStore.ts';
import { archiveKey, archivePointer } from './cacheKeys.ts';
export { archivePointer } from './cacheKeys.ts';

import type { RawObservation, RawRecord, SyncChange } from './archiveTypes.ts';
import type { RegisteredEntity, RegisteredVehicle } from './discovery.ts';
import type { HAConfig } from './schema.ts';
import { anonymousSignals, timestampField } from './archiveSignals.ts';
import { shareExpired } from '../backend/protocol.ts';
import { historyDenial } from './historyAccess.ts';

interface Scope { source_id: string; dataset_id: string; vehicle_id: string }
interface Info extends Omit<Scope, 'vehicle_id'> { protocol_version: number; ready: boolean; membership_contract_version?: number;
  archive_page_limit?: number; membership_batch_size?: number; supports_omit_location?: boolean; }
export interface ArchiveVehicle { vehicle_id: string; name?: string; vin?: string; entry_id?: string; migration_status?: string }
interface Membership {
  coverage: 'complete' | 'partial' | 'unavailable';
  membership_revision: number;
  observation_ids: string[];
}
type ArchiveRecord = RawRecord & { membership_revision?: number; membership_coverage?: string; observation_count?: number };
interface Capture { event_id: string; vehicle_id: string; event?: string; occurred_at_ms?: number; kind?: string; at_ms?: number }
export interface Archive {
  cursor: string;
  observations: Record<string, RawObservation>;
  records: Record<string, ArchiveRecord>;
  events: Record<string, Capture>;
  membership: Record<string, Membership>;
}
interface Socket {
  command<T>(type: string, data?: Record<string, unknown>): Promise<T>;
}

async function usingSocket<T>(config: HAConfig, fn: (socket: Socket) => Promise<T>, signal?: AbortSignal) {
  if (config.backendVehicle === undefined && config.backendScope === undefined && config.recordKey === undefined) return usingHASocket(config, fn, signal);
  const check = () => { signal?.throwIfAborted(); config.checkHistoryAccess?.(); };
  check();
  try {
    if (!config.backendVehicle || !config.backendScope) throw new ArchiveError('unauthorized');
    const connection = await loadBackend(config.recordKey);
    check();
    if (!connection || connection.accountScope !== config.backendScope || connection.url !== config.url) throw new ArchiveError('unauthorized');
    const vehicle = connection.vehicles.find(car => car.id === config.backendVehicle);
    if (!vehicle?.grants?.mileage || shareExpired(vehicle) || (!vehicle.grants.location && !config.hideLocation)) {
      throw new ArchiveError('vehicle_unavailable');
    }
    const result = await usingBackendHistory(connection, async channel => {
      check();
      const scope = { vehicle_ref: config.backendVehicle, ...(config.hideLocation ? { omit_location: true } : {}) };
      const info = config.hideLocation ? await channel.command<Info>('v1/info', scope) : undefined;
      check();
      if (config.hideLocation && info?.supports_omit_location !== true) throw new ArchiveError('unsupported');
      return fn({
        async command<R>(type: string, data: Record<string, unknown> = {}) {
          check();
          const operation = type.replace(/^leapmotor\//, '');
          if (info && operation === 'v1/info') return info as R;
          if (config.hideLocation && operation === 'trips/track') throw new ArchiveError('forbidden');
          const reply = await channel.command<R>(operation, { ...data, ...scope });
          check();
          return reply;
        },
      });
    }, signal);
    check();
    return result;
  } catch (error) {
    const denial = historyDenial(error);
    if (denial && !signal?.aborted) config.denyHistoryAccess?.(denial);
    if (error instanceof BackendError) throw new ArchiveError(error.code);
    throw error;
  }
}

async function requireInfo(socket: Socket) {
  const info = await socket.command<Info>('v1/info');
  if (info?.protocol_version !== 1 || typeof info.source_id !== 'string' || !info.source_id ||
      typeof info.dataset_id !== 'string' || !info.dataset_id || !info.ready) throw new ArchiveError('archive_unavailable');
  return info;
}

export async function archiveVehicles(config: HAConfig, signal?: AbortSignal, expectedVin?: string) {
  return usingSocket(config, async socket => {
    const info = await requireInfo(socket);
    const list = await socket.command<{ vehicles: ArchiveVehicle[]; source_id: string; dataset_id: string }>('v1/vehicles');
    if (list.source_id !== info.source_id || list.dataset_id !== info.dataset_id || !Array.isArray(list.vehicles)) throw new ArchiveError('scope');
    if (config.backendVehicle && (!list.vehicles.length || expectedVin &&
        list.vehicles.filter(row => typeof row?.vin === 'string' && row.vin.trim().toUpperCase() === expectedVin).length !== 1)) {
      throw new ArchiveError('vehicle_unavailable');
    }
    return list.vehicles;
  }, signal);
}

export async function entityRegistry(config: HAConfig, signal?: AbortSignal) {
  if (config.backendScope || config.backendVehicle || config.recordKey) throw new ArchiveError('unsupported');
  return usingSocket(config, async socket => {
    const optional = (error: unknown) => {
      if (error instanceof ArchiveError) return null;
      throw error;
    };
    const [entries, catalog] = await Promise.all([
      socket.command<RegisteredEntity[]>('config/entity_registry/list').catch(optional),
      socket.command<{ vehicles: RegisteredVehicle[] }>('leapmotor/vehicles/list').catch(optional),
    ]);
    return { entries: Array.isArray(entries) ? entries : [], catalog: Array.isArray(catalog?.vehicles) ? catalog.vehicles : [],
      registryReadable: Array.isArray(entries) };
  }, signal);
}

export async function vehicleLedger<T extends { vin?: string }>(config: HAConfig, vin: string,
  command: 'trips/list' | 'trips/track' | 'trips/end' | 'charging/history' | 'energy/daily' | 'energy/lastweek' | 'temperature',
  parameters: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  return usingSocket(config, async socket => {
    const data = await socket.command<T>('leapmotor/' + command, { ...parameters, vin });
    if (typeof data?.vin !== 'string' || data.vin.trim().toUpperCase() !== vin) throw new ArchiveError('scope');
    return data;
  }, signal);
}

interface ChargeIndexPage extends Scope {
  vin: string;
  protocol_version: number;
  contract_version: number;
  snapshot_id: string;
  coverage: 'complete' | 'partial' | 'unavailable';
  requested_range: { from_ms: number; to_ms: number };
  rows: Record<string, unknown>[];
  has_more: boolean;
  next_page_token?: string | null;
}

export async function vehicleChargeIndex(config: HAConfig, vin: string, from: number, to: number, signal: AbortSignal) {
  return usingSocket(config, async socket => {
    const rows: Record<string, unknown>[] = [], seen = new Set<string>();
    let pageToken: string | null = null, first: ChargeIndexPage | undefined;
    do {
      const page: ChargeIndexPage = await socket.command('leapmotor/charging/records/v1', {
        vin, from_ms: from, to_ms: to, limit: 200, ...(pageToken ? { page_token: pageToken } : {}),
      });
      signal.throwIfAborted();
      if (page?.protocol_version !== 1 || page.contract_version !== 1 || page.vin?.toUpperCase() !== vin ||
          !page.source_id || !page.dataset_id || !page.vehicle_id || !page.snapshot_id || !Array.isArray(page.rows) ||
          page.requested_range?.from_ms !== from || page.requested_range?.to_ms !== to) throw new ArchiveError('scope');
      if (first) {
        checked(page, first);
        if (page.snapshot_id !== first.snapshot_id) throw new ArchiveError('scope');
      } else first = page;
      rows.push(...page.rows);
      pageToken = page.has_more ? page.next_page_token ?? '' : null;
      if (page.has_more && (!pageToken || seen.has(pageToken))) throw new ArchiveError('pagination');
      if (pageToken) seen.add(pageToken);
    } while (pageToken);
    return { rows, coverage: first.coverage };
  }, signal);
}

const checked = (page: Scope, scope: Scope) => {
  if (page.source_id !== scope.source_id || page.dataset_id !== scope.dataset_id || page.vehicle_id !== scope.vehicle_id) {
    throw new ArchiveError('scope');
  }
};
const keyOf = (kind: string, id: string) => kind + ':' + id;
// A backend that claims to omit coordinates can still return an old, unfiltered frame.
// Store only non-location telemetry in the restricted archive, including for incremental pulls.
function restrictedObservation(raw: RawObservation): RawObservation {
  const { observation_id, vehicle_id, origin, fidelity, field_schema, layout, received_at_ms } = raw;
  const signals_raw = Object.fromEntries(Object.entries(raw.signals_raw ?? {}).filter(([key, value]) =>
    anonymousSignals.has(key) && (value == null || ['number', 'boolean', 'string'].includes(typeof value))));
  const source_timestamps = Object.fromEntries(Object.entries(raw.source_timestamps ?? {}).filter(([key, value]) =>
    timestampField.test(key)
      && (typeof value === 'number' || typeof value === 'string')));
  return { observation_id, vehicle_id, origin, fidelity, field_schema, layout, received_at_ms,
    coordinate_system: 'unknown', signals_raw, source_timestamps };
}
// Match the backend's no-location projection, including legacy event aliases.
// Never keep unknown fields such as route points, addresses or raw details.
function restrictedRecord(raw: ArchiveRecord): ArchiveRecord {
  const { record_id, vehicle_id, kind, phase, revision, membership_revision, membership_coverage, observation_count } = raw;
  const boundary_hint = Object.fromEntries(Object.entries(raw.boundary_hint ?? {}).filter(([key, value]) =>
    (key === 'started_at_ms' || key === 'ended_at_ms') && typeof value === 'number'));
  return { record_id, vehicle_id, kind, phase, revision, membership_revision, membership_coverage, observation_count,
    ...('legacy_source' in raw && typeof raw.legacy_source === 'string' && { legacy_source: raw.legacy_source }),
    ...(Object.keys(boundary_hint).length && { boundary_hint }) };
}
function restrictedEvent(raw: Capture): Capture {
  const { event_id, vehicle_id, event, kind, occurred_at_ms, at_ms } = raw;
  return { event_id, vehicle_id, event, kind, occurred_at_ms, at_ms,
    ...('origin' in raw && typeof raw.origin === 'string' && { origin: raw.origin }),
    ...('observation_id' in raw && typeof raw.observation_id === 'string' && { observation_id: raw.observation_id }),
    ...('sampling_interval_seconds' in raw && typeof raw.sampling_interval_seconds === 'number' &&
      { sampling_interval_seconds: raw.sampling_interval_seconds }) };
}
function apply(data: ReturnType<typeof archiveChanges>, kind: string, id: string, payload: unknown,
  vehicle: string, hideLocation = false, unique = false) {
  if (typeof id !== 'string' || !id || ['__proto__', 'constructor', 'prototype'].includes(id)) throw new ArchiveError('scope');
  const payloadVehicle = (payload as Scope | null)?.vehicle_id;
  if (payloadVehicle && payloadVehicle !== vehicle) throw new ArchiveError('scope');
  if (kind === 'observation.delete') {
    data.observations.set(id, null);
    return;
  }
  if (kind === 'record.delete') {
    const type = (payload as { kind?: string } | null)?.kind;
    if (type !== 'trip' && type !== 'charge') throw new ArchiveError('invalid_record_tombstone');
    data.records.set(keyOf(type, id), null);
    return;
  }
  if (!payload) throw new ArchiveError('scope');
  if (kind === 'record.upsert' || kind === 'record') {
    const record = payload as ArchiveRecord;
    if (record.kind !== 'trip' && record.kind !== 'charge') throw new ArchiveError('invalid_record');
    // Older LeapToHA records omit the vehicle ID. Both callers verify the enclosing page's scope first.
    const key = keyOf(record.kind, id);
    if ((payloadVehicle != null && payloadVehicle !== '' && payloadVehicle !== vehicle) || record.record_id !== id ||
        unique && data.records.has(key)) throw new ArchiveError('scope');
    data.records.set(key, { ...(hideLocation ? restrictedRecord(record) : record), vehicle_id: vehicle });
    return;
  }
  if (payloadVehicle !== vehicle) throw new ArchiveError('scope');
  if (kind === 'observation.upsert' || kind === 'observation') {
    const observation = payload as RawObservation;
    if (observation.observation_id !== id || unique && data.observations.has(id)) throw new ArchiveError('scope');
    data.observations.set(id, hideLocation ? restrictedObservation(observation) : observation);
  } else if (kind === 'capture_event.append' || kind === 'capture_event') {
    const event = payload as Capture;
    if (event.event_id !== id || unique && data.events.has(id)) throw new ArchiveError('scope');
    data.events.set(id, hideLocation ? restrictedEvent(event) : event);
  } else throw new ArchiveError('scope');
}

// Import only the v2 snapshot actually selected by this server, vehicle and
// local account. Its old cursor remains available even if the upgrade aborts.
async function migrate(writer: ArchiveWriter, config: HAConfig, vehicle: string) {
  const key = writer.snapshot.scope;
  if (await readDataset<string>(archivePointer(config, vehicle)) !== key) return;
  const legacy = await readDataset<Archive>(key);
  if (!legacy?.cursor || !legacy.observations || !legacy.events || !legacy.records || !legacy.membership) return;
  for (const [table, type] of [['observations', 'observation'], ['events', 'capture_event'], ['records', 'record']] as const) {
    let batch = archiveChanges(), count = 0;
    for (const id in legacy[table]) {
      const row = legacy[table][id];
      const entity = table === 'records' ? legacy.records[id].record_id : id;
      if (table === 'records' && id !== keyOf(legacy.records[id].kind, entity)) throw new ArchiveError('scope');
      apply(batch, type, entity, row, vehicle, config.hideLocation, true);
      if (++count === 512) {
        await writer.apply(batch, true);
        batch = archiveChanges();
        count = 0;
      }
    }
    if (count) await writer.apply(batch, true);
  }
  for (const [key, member] of Object.entries(legacy.membership)) {
    if (!writer.records.has(key)) throw new ArchiveError('scope');
    await writer.observations.require(member.observation_ids);
    writer.membership.set(key, member);
  }
  writer.snapshot.cursor = legacy.cursor;
}

async function bootstrap(socket: Socket, scope: Scope, writer: ArchiveWriter, signal: AbortSignal, limit: number, hideLocation?: boolean) {
  const seen = new Set<string>();
  let next: string | null = null;
  do {
    signal.throwIfAborted();
    const page: Scope & { items: { entity_type: string; data: RawObservation | RawRecord | Capture }[]; next_page_token?: string; has_more: boolean; cursor?: string } =
      await socket.command('v1/bootstrap', { vehicle_id: scope.vehicle_id, limit, ...(next ? { page_token: next } : {}) });
    checked(page, scope);
    if (typeof page.has_more !== 'boolean' || !Array.isArray(page.items)) throw new ArchiveError('pagination');
    const batch = archiveChanges();
    for (const item of page.items) {
      const row = item.data;
      if (!row || !['capture_event', 'record', 'observation'].includes(item.entity_type)) throw new ArchiveError('scope');
      const id = item.entity_type === 'capture_event' ? (row as Capture).event_id
        : item.entity_type === 'record' ? (row as RawRecord).record_id : (row as RawObservation).observation_id;
      apply(batch, item.entity_type, id, row, scope.vehicle_id, hideLocation, true);
    }
    if (page.has_more && (!page.next_page_token || seen.has(page.next_page_token))) throw new ArchiveError('pagination');
    await writer.apply(batch, true);
    next = page.has_more ? page.next_page_token! : null;
    if (next) seen.add(next);
    if (!next) writer.snapshot.cursor = page.cursor ?? '';
  } while (next);
  if (typeof writer.snapshot.cursor !== 'string' || !writer.snapshot.cursor) throw new ArchiveError('pagination');
}

interface MemberPage extends Scope, Membership {
  record_id: string; kind: string; protocol_version?: number; observation_count?: number; next_page_token?: string; has_more: boolean;
}
const memberParams = (record: ArchiveRecord) => ({
  kind: record.kind, record_id: record.record_id, membership_revision: record.membership_revision,
});

async function syncMembership(socket: Socket, scope: Scope, writer: ArchiveWriter, signal: AbortSignal,
  limit: number, batchSize: number, supported: boolean) {
  const missing = await writer.prepareRecords(supported);
  for (let start = 0; start < missing.length; start += batchSize) {
    const group = missing.slice(start, start + batchSize);
    let pages: MemberPage[] | undefined;
    signal.throwIfAborted();
    if (group.length > 1) {
      const result = await socket.command<Scope & { protocol_version: number; pages: MemberPage[] }>('v2/memberships', {
        vehicle_id: scope.vehicle_id, records: group.map(([, record]) => memberParams(record)), limit: 150,
      });
      checked(result, scope);
      if (result.protocol_version !== 2 || !Array.isArray(result.pages) || result.pages.length !== group.length) {
        throw new ArchiveError('scope');
      }
      pages = result.pages;
    }
    for (const [index, [key, record]] of group.entries()) {
      const ids = new Set<string>(), seen = new Set<string>();
      let next: string | undefined, coverage: Membership['coverage'] = 'unavailable';
      let expected = record.observation_count;
      do {
        signal.throwIfAborted();
        const page: MemberPage = !next && pages ? pages[index] : await socket.command('v2/membership', {
          vehicle_id: scope.vehicle_id, ...memberParams(record), limit, ...(next ? { page_token: next } : {}),
        });
        if (!page || page.record_id !== record.record_id || page.kind !== record.kind ||
            page.membership_revision !== record.membership_revision || !Array.isArray(page.observation_ids) ||
            !['complete', 'partial', 'unavailable'].includes(page.coverage) || typeof page.has_more !== 'boolean' ||
            (pages && !next && page.protocol_version !== 2)) throw new ArchiveError('scope');
        checked(page, scope);
        if (next && coverage !== page.coverage || record.membership_coverage && record.membership_coverage !== page.coverage) {
          throw new ArchiveError('scope');
        }
        expected ??= page.observation_count;
        if (page.observation_count !== undefined && expected !== page.observation_count) throw new ArchiveError('scope');
        for (const id of page.observation_ids) {
          if (typeof id !== 'string' || !id || ids.has(id)) throw new ArchiveError('scope');
          ids.add(id);
        }
        await writer.observations.require(page.observation_ids);
        coverage = page.coverage;
        if (page.has_more && (!page.next_page_token || seen.has(page.next_page_token))) throw new ArchiveError('pagination');
        next = page.has_more ? page.next_page_token : undefined;
        if (next) seen.add(next);
      } while (next);
      if (expected !== undefined && ids.size !== expected) throw new ArchiveError('scope');
      writer.membership.set(key, { membership_revision: record.membership_revision!, observation_ids: [...ids], coverage });
    }
  }
}

export async function syncArchive(config: HAConfig, vehicle: string, signal: AbortSignal) {
  return usingSocket(config, async socket => {
    const info = await requireInfo(socket);
    const scope = { ...info, vehicle_id: vehicle };
    const limit = config.backendVehicle && Number.isInteger(info.archive_page_limit) && info.archive_page_limit! > 150
      ? Math.min(1000, info.archive_page_limit!) : 150;
    const batchSize = config.backendVehicle && Number.isInteger(info.membership_batch_size) && info.membership_batch_size! > 1
      ? Math.min(32, info.membership_batch_size!) : 1;
    const key = archiveKey(config, scope.source_id, scope.dataset_id, vehicle);
    const head = archiveHead(config, vehicle);
    const previous = await readDataset<ArchiveSnapshot>(head);
    for (let attempt = 0; attempt < 2; attempt++) {
      const writer = new ArchiveWriter(head, key, signal, config.checkHistoryAccess, previous, attempt > 0);
      const data = writer.snapshot;
      try {
        if (!previous) {
          await writer.reserve();
          if (!attempt) await migrate(writer, config, vehicle);
        }
        if (!data.cursor) {
          await bootstrap(socket, scope, writer, signal, limit, config.hideLocation);
        } else {
          let more = true;
          const seen = new Set<string>([data.cursor]);
          while (more) {
            signal.throwIfAborted();
            const page: Scope & { changes: SyncChange[]; next_cursor: string; has_more: boolean } =
              await socket.command('v1/pull', { vehicle_id: vehicle, cursor: data.cursor, limit });
            checked(page, scope);
            if (typeof page.has_more !== 'boolean' || !Array.isArray(page.changes) || typeof page.next_cursor !== 'string' ||
                !page.next_cursor || (page.has_more && seen.has(page.next_cursor))) throw new ArchiveError('pagination');
            seen.add(page.next_cursor);
            const batch = archiveChanges();
            for (const change of page.changes) apply(batch, change.op, change.entity_id, change.data, vehicle, config.hideLocation);
            await writer.apply(batch, false);
            data.cursor = page.next_cursor;
            more = page.has_more;
          }
        }
        await syncMembership(socket, scope, writer, signal, limit, batchSize, info.membership_contract_version === 1);
        return await writer.commit();
      } catch (error) {
        await writer.discard().catch(() => {}); // The next writer reclaims any abandoned stage.
        if (attempt !== 0 || !(error instanceof ArchiveError || error instanceof BackendError) ||
            !['snapshot_expired', 'reset_required', 'cursor_expired', 'resync_required', 'invalid_cursor'].includes(error.code)) throw error;
        if ((await readDataset<ArchiveSnapshot>(head))?.revision !== previous?.revision) throw new ArchiveError('conflict');
      }
    }
    throw new ArchiveError('archive_unavailable');
  }, signal);
}
