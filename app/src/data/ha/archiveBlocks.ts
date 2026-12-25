import { datasetTransaction } from '../localDatabase.ts';
import { ArchiveError } from './socket.ts';

export type Table = 'observations' | 'events';
type Block<T> = Record<string, T>;
export type Size = { next: number; count: number };

// Persistent layout. Changes require a new format version.
export const BLOCK = 256;
const INDEX_PAGE = 128;
// Linear hashing grows one index page at a time. Each new bucket splits one
// old bucket. None of the other IDs need moving as the archive grows.
const pagesFor = (next: number) => Math.max(1, Math.ceil(next / INDEX_PAGE));
const powerOfTwo = (n: number) => 1 << (31 - Math.clz32(n));
function idBucket(id: string, pages: number) {
  if (pages === 1) return 0;
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = Math.imul(31, hash) + id.charCodeAt(i);
  const half = powerOfTwo(pages - 1);
  const slot = hash & (2 * half - 1);
  return slot < pages ? slot : slot - half;
}

export function load<T>(keys: IDBValidKey[], signal?: AbortSignal): Promise<(T | undefined)[]> {
  if (!keys.length) return Promise.resolve([]);
  return datasetTransaction('readonly', (store, finish) => {
    const requests = keys.map(key => store.get(key));
    requests[requests.length - 1].onsuccess = () => finish(requests.map(request => request.result));
  }, signal);
}

// Observation and event IDs are random, not sequential. Pack rows in insertion
// order and locate an updated row via a small ID -> block index. A normal pull
// touches a few index buckets and the current tail, independent of archive age.
export class Rows<T> {
  private table: Table;
  private size: Size;
  private source?: string;
  private signal: AbortSignal;
  private indexes = new Map<number, Map<string, number>>();
  private pages: number;
  private dirty = new Set<number>();
  private blocks = new Map<number, Block<T>>();
  private staged = new Set<number>();

  constructor(table: Table, size: Size, signal: AbortSignal, source?: string) {
    this.table = table;
    this.size = size;
    this.signal = signal;
    this.source = source;
    this.pages = pagesFor(size.next);
  }

  private async loadIndex(missing: Set<number>) {
    if (!missing.size) return;
    const buckets = [...missing];
    const values = this.source ? await load<Map<string, number>>(
      buckets.map(bucket => [this.source!, this.table + '-index', bucket]), this.signal) : [];
    buckets.forEach((bucket, i) => this.indexes.set(bucket, values[i] ?? new Map()));
  }

  private locate(ids: Iterable<string>) {
    const missing = new Set<number>();
    for (const id of ids) {
      const bucket = idBucket(id, this.pages);
      if (!this.indexes.has(bucket)) missing.add(bucket);
    }
    return this.loadIndex(missing);
  }

  async splitIndex() {
    const next = pagesFor(this.size.next);
    if (next === this.pages) return;
    const bases = new Set<number>();
    for (let i = this.pages; i < next; i++) {
      const base = i - powerOfTwo(i);
      if (base < this.pages) bases.add(base);
    }
    await this.loadIndex(new Set([...bases].filter(i => !this.indexes.has(i))));
    let moved = 0;
    for (const base of bases) {
      const old = this.indexes.get(base)!;
      this.indexes.set(base, new Map());
      this.dirty.add(base);
      for (const [id, block] of old) {
        const target = idBucket(id, next);
        if (!this.indexes.has(target)) this.indexes.set(target, new Map());
        this.indexes.get(target)!.set(id, block);
        this.dirty.add(target);
        // The initial split can cover years of samples. Let cancellation,
        // rendering and input run between batches before opening the writer.
        if (++moved % 16384 === 0) {
          await new Promise(resolve => setTimeout(resolve, 0));
          this.signal.throwIfAborted();
        }
      }
    }
    this.pages = next;
  }

  // Targeted, read-only lookup for existing archives. Do not retain full
  // telemetry blocks or allocate another copy of the complete archive.
  async read(ids: string[]): Promise<Map<string, T>> {
    const result = new Map<string, T>();
    if (!this.source || !ids.length) return result;
    await this.locate(ids);
    const groups = new Map<number, string[]>();
    for (const id of ids) {
      const block = this.indexes.get(idBucket(id, this.pages))?.get(id);
      if (block === undefined) continue;
      if (!groups.has(block)) groups.set(block, []);
      groups.get(block)!.push(id);
    }
    const keys = [...groups.keys()];
    for (let i = 0; i < keys.length; i += 8) {
      const batch = keys.slice(i, i + 8);
      const blocks = await load<Block<T>>(batch.map(n => [this.source!, this.table, n]), this.signal);
      blocks.forEach((block, index) => {
        if (block) for (const id of groups.get(batch[index])!) if (Object.hasOwn(block, id)) result.set(id, block[id]);
      });
    }
    return result;
  }

  async require(ids: string[]) {
    await this.locate(ids);
    for (const id of ids) {
      if (!this.indexes.get(idBucket(id, this.pages))!.has(id)) throw new ArchiveError('scope');
    }
  }

  async apply(rows: Map<string, T | null>, unique: boolean, staging?: string) {
    if (!rows.size) return;
    await this.locate(rows.keys());
    const existing = Math.ceil(this.size.next / BLOCK);
    const changes = new Map<number, [string, T | null][]>();
    for (const [id, value] of rows) {
      const bucket = idBucket(id, this.pages), index = this.indexes.get(bucket)!;
      let block = index.get(id);
      if (block === undefined) {
        if (value === null) continue;
        block = Math.floor(this.size.next++ / BLOCK);
        index.set(id, block);
        this.size.count++;
        this.dirty.add(bucket);
      } else {
        if (unique) throw new ArchiveError('scope');
        if (value === null) {
          index.delete(id);
          this.size.count--;
          this.dirty.add(bucket);
        }
      }
      if (!changes.has(block)) changes.set(block, []);
      changes.get(block)!.push([id, value]);
    }
    const missing = [...changes.keys()].filter(block => block < existing && !this.blocks.has(block));
    if (missing.length) {
      const loaded = await load<Block<T>>(missing.map(block =>
        [this.staged.has(block) ? staging! : this.source!, this.table, block]), this.signal);
      missing.forEach((block, i) => {
        if (!loaded[i]) throw new ArchiveError('resync_required');
        this.blocks.set(block, loaded[i]!);
      });
    }
    for (const [block, items] of changes) {
      const current = this.blocks.get(block) ?? {};
      for (const [id, value] of items) {
        if (value === null) delete current[id];
        else current[id] = value;
      }
      this.blocks.set(block, current);
    }
  }

  get buffered() { return this.blocks.size; }

  writeBlocks(store: IDBObjectStore, generation: string, final: boolean) {
    for (const [block, rows] of this.blocks) {
      if (!final && block === Math.floor(this.size.next / BLOCK)) continue;
      store.put(rows, [generation, this.table, block]);
      this.staged.add(block);
      this.blocks.delete(block);
    }
  }

  // Chain IDB requests rather than awaiting inside the atomic publication.
  writeIndexBatch(store: IDBObjectStore, generation: string) {
    let issued = 0;
    for (const bucket of this.dirty) {
      const request = store.put(this.indexes.get(bucket), [generation, this.table + '-index', bucket]);
      this.dirty.delete(bucket);
      if (++issued === 256 && this.dirty.size) return request;
    }
  }
}
