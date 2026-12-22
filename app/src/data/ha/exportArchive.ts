import type { Archive } from './archive.ts';
import type { ArchiveReader } from './archiveStore.ts';
import { anonymousSignals, timestampField } from './archiveSignals.ts';

const sources = ['leapmotor_cloud', 'ha_cloud', 'phone_gnss', 'legacy_ha_trip', 'legacy_ha_charge'];
const fidelities = ['native_raw', 'legacy_processed', 'legacy_partial', 'legacy_summary'];
const layouts = ['signal_map', 'named_signal', 'named_data', 'legacy_points'];
const events = ['collector_started', 'collector_stopped', 'poll_success', 'poll_failed', 'vehicle_unavailable', 'archive_recovered'];
const states = ['pending', 'partial', 'complete'];
const known = (value: unknown, options: string[]) => typeof value === 'string' && options.includes(value) ? value : 'unknown';
const time = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000 ? value : null;
const numeric = (value: unknown) => {
  const result = typeof value === 'string' && /^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value) ? Number(value) : value;
  return typeof result === 'number' && Number.isFinite(result) ? result : undefined;
};
function fields(values: Record<string, unknown>, clocks: boolean) {
  const output: Record<string, number | boolean> = {};
  for (const [key, value] of Object.entries(values ?? {})) {
    if (clocks ? !timestampField.test(key) : !anonymousSignals.has(key)) continue;
    const number = numeric(value);
    if (number !== undefined) output[key] = number;
    else if (!clocks && typeof value === 'boolean') output[key] = value;
  }
  return output;
}

export class InvalidArchive extends Error {
  constructor() { super('档案中的车辆、时间或采样关联不一致，请重新同步后再试。'); }
}
export type ExportedArchive = Awaited<ReturnType<typeof exportArchive>>;

// Keep raw identifiers, arbitrary strings, location, legacy payloads, request details and cursors
// off the exported file. Ordinals are local to this file and preserve the grouping of samples.
export async function exportArchive(data: Archive | ArchiveReader, vehicle: string, migrationStatus?: string, signal?: AbortSignal) {
  if (!data.cursor || !vehicle) throw new InvalidArchive();
  const counts = { samples: 0, trips: 0, charges: 0, events: 0, links: 0, incomplete: 0 };
  const migration = known(migrationStatus, states);
  const created = Date.now();
  signal?.throwIfAborted();
  const { sha256: algorithm } = await import('@noble/hashes/sha2.js');
  const digest = algorithm.create();
  const utf8 = new TextEncoder();
  const chunks: Blob[] = [];
  const legacy = 'membership' in data;
  // IDB supplies bounded pages and yields between reads. Retain the v2 shape
  // for offline callers, and yield manually there to keep cancellation responsive.
  let lines = '';
  const write = (row: object) => { lines += JSON.stringify(row) + '\n'; };
  async function flush() {
    const bytes = utf8.encode(lines);
    digest.update(bytes);
    chunks.push(new Blob([bytes]));
    lines = '';
    if (legacy) await new Promise(resolve => setTimeout(resolve, 0));
    signal?.throwIfAborted();
  }
  signal?.throwIfAborted();
  write({ type: 'leapmore-history', version: 1, created, migration, location: false });
  const samples = new Map<string, number>();
  let first: number | null = null, last: number | null = null;
  const observations = legacy ? [data.observations] : data.observations();
  for await (const block of observations) for (const id in block) {
    const raw = block[id];
    const at = time(raw.received_at_ms);
    if (!id || samples.has(id) || id !== raw.observation_id || raw.vehicle_id !== vehicle || at === null) throw new InvalidArchive();
    samples.set(id, ++counts.samples);
    if (at > 0) {
      first = first == null ? at : Math.min(first, at);
      last = last == null ? at : Math.max(last, at);
    }
    write({ type: 'sample', n: counts.samples, at, source: known(raw.origin, sources), fidelity: known(raw.fidelity, fidelities),
      layout: known(raw.layout, layouts), clocks: fields(raw.source_timestamps, true), signals: fields(raw.signals_raw, false) });
    if (lines.length >= 256 * 1024) await flush();
  }
  if (legacy) for (const key in data.membership) if (!Object.hasOwn(data.records, key)) throw new InvalidArchive();
  const records = legacy ? [Object.entries(data.records).map(([key, record]) =>
    ({ key, record, membership: data.membership[key] }))] : data.records();
  for await (const group of records) for (const { key, record, membership: members } of group) {
    const { kind, record_id: id, phase, boundary_hint: boundary } = record;
    if (!id || record.vehicle_id !== vehicle || !['trip', 'charge'].includes(kind) || key !== kind + ':' + id ||
      !['completed', 'partial', 'recording'].includes(phase)) throw new InvalidArchive();
    const coverage = members?.coverage ?? 'unavailable';
    if (!['complete', 'partial', 'unavailable'].includes(coverage) ||
      (record.membership_coverage && record.membership_coverage !== coverage) ||
      (members && members.membership_revision !== record.membership_revision)) throw new InvalidArchive();
    const ids = members?.observation_ids ?? [];
    if ((coverage === 'unavailable' && ids.length) || (record.observation_count != null && record.observation_count !== ids.length)
      || new Set(ids).size !== ids.length) throw new InvalidArchive();
    const refs = ids.map(value => {
      const n = samples.get(value);
      if (!n) throw new InvalidArchive();
      return n;
    });
    const start = time(boundary?.started_at_ms), end = time(boundary?.ended_at_ms);
    if (start && end && end < start) throw new InvalidArchive();
    counts.links += refs.length;
    if (phase !== 'completed' || coverage !== 'complete' || !refs.length) counts.incomplete++;
    write({ type: kind, n: kind === 'trip' ? ++counts.trips : ++counts.charges, phase, coverage, start, end, refs });
    if (lines.length >= 256 * 1024) await flush();
  }
  samples.clear();
  const eventBlocks = legacy ? [data.events] : data.events();
  for await (const block of eventBlocks) for (const id in block) {
    const event = block[id];
    const at = time(event.occurred_at_ms ?? event.at_ms);
    if (!id || event.event_id !== id || event.vehicle_id !== vehicle || at == null) throw new InvalidArchive();
    write({ type: 'event', n: ++counts.events, at, event: known(event.event ?? event.kind, events) });
    if (lines.length >= 256 * 1024) await flush();
  }
  write({ type: 'summary', ...counts, first, last });
  await flush();
  if (!legacy) await data.verify();
  signal?.throwIfAborted();
  const sha256 = Array.from(digest.digest(), byte => byte.toString(16).padStart(2, '0')).join('');
  const file = new Blob([...chunks, JSON.stringify({ sha256 }) + '\n'], { type: 'text/plain;charset=utf-8' });
  const name = 'leapmore-archive-' + new Date(created).toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-') + '.txt';
  return { name, file, migration, counts, first, last, sha256 };
}
