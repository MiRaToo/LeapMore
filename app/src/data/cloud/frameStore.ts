import type { Frame } from '../ha/measurements.ts';
import { datasetTransaction } from '../localDatabase.ts';
import { appendCloudFrame, mergeTripFrames } from './records.ts';

// Compound keys keep vehicle/account strings opaque, including ':' and non-ASCII IDs.
// A rolling first offset lets the 40k cap evict a sample without shifting every block.
const schema = 'cloud-frames-v2';
const size = 128;
const block = (index: number) => Math.floor(index / size);
const range = (key: string, first = 0, last = Number.MAX_SAFE_INTEGER) =>
  IDBKeyRange.bound([schema, key, first], [schema, key, last]);
type Header = { revision: string; first: number; count: number };
type Snapshot = { header?: Header; frames: Frame[] };

function saveChanges(store: IDBObjectStore, key: string, prior: Snapshot, frames: Frame[]): Header {
  const old = prior.header;
  const shift = old && frames.length ? Math.max(0, prior.frames.indexOf(frames[0])) : 0;
  const first = (old?.first ?? 0) + shift;
  const end = first + frames.length;
  const oldEnd = old ? old.first + old.count : 0;
  const header = { revision: crypto.getRandomValues(new Uint32Array(4)).join('.'), first, count: frames.length };
  if (old && block(old.first) < block(first)) store.delete(range(key, block(old.first), block(first) - 1));
  // Only remove blocks strictly beyond the retained window. A shortened
  // window may end on an unchanged full block that will not be put again.
  const unused = frames.length ? block(end - 1) + 1 : block(first);
  if (old && unused <= block(oldEnd - 1)) store.delete(range(key, unused, block(oldEnd - 1)));
  // Identity compares only immutable JS references. Both late replacements and
  // compaction of idle observations can dirty a block without changing its length.
  for (let start = first; start < end;) {
    const id = block(start);
    const stop = Math.min(end, (id + 1) * size);
    let changed = !old || Math.max(old.first, id * size) !== start || Math.min(oldEnd, (id + 1) * size) !== stop;
    for (let i = start; !changed && i < stop; i++) {
      changed = frames[i - first] !== prior.frames[i - first + shift];
    }
    if (changed) store.put(frames.slice(start - first, stop - first), [schema, key, id]);
    start = stop;
  }
  store.put(header, [schema, key]);
  return header;
}

// Per-mounted vehicle cache. Always compare the committed header inside the
// transaction so other tabs, restores and logout cannot overwrite a later writer.
export class CloudFrameStore {
  private snapshot?: Snapshot;
  private readonly key: string;

  constructor(key: string) {
    this.key = key;
  }

  private async access(batch?: Frame[], rollback = false, signal?: AbortSignal) {
    const key = this.key;
    const snapshot = await datasetTransaction<Snapshot>(batch || rollback ? 'readwrite' : 'readonly', (store, finish, fail) => {
      const legacyRequest = store.get(key);
      const head = store.get([schema, key]);
      function apply(prior: Snapshot) {
        const legacy: Frame[] | undefined = legacyRequest.result;
        if (legacy !== undefined && !Array.isArray(legacy)) throw new Error('本机车况采样格式无效。');
        // Old versions can have committed more native data after a downgrade.
        let frames = legacy && prior.header ? mergeTripFrames(prior.frames, legacy) : legacy ?? prior.frames;
        if (rollback) {
          store.put(frames, key);
          store.delete([schema, key]);
          store.delete(range(key));
          finish({ frames });
        } else if (batch) {
          frames = batch.length === 1 && (!frames.length || batch[0].at > frames[frames.length - 1].at)
            ? appendCloudFrame(frames, batch[0]) : mergeTripFrames(frames, batch);
          const header = saveChanges(store, key, prior, frames);
          if (legacy) store.delete(key);
          finish({ frames, header });
        } else {
          finish({ frames, header: legacy ? undefined : prior.header });
        }
      }
      head.onsuccess = () => {
        try {
          const header: Header | undefined = head.result;
          if (header === undefined) return apply({ frames: [] });
          if (!Number.isSafeInteger(header.first) || header.first < 0 || !Number.isSafeInteger(header.count) ||
            header.count < 0 || header.count > 40_000 || !header.revision) throw new Error('本机车况索引无效。');
          if (this.snapshot?.header?.revision === header.revision) return apply(this.snapshot);
          const blocks = store.getAll(range(key));
          blocks.onsuccess = () => {
            try {
              const frames: Frame[] = blocks.result.flat();
              if (frames.length !== header.count) throw new Error('本机车况采样不完整。');
              apply({ frames, header });
            } catch (error) { fail(error); }
          };
        } catch (error) { fail(error); }
      };
    }, signal);
    this.snapshot = snapshot;
    return snapshot.frames;
  }

  read() { return this.access(); }
  append(batch: Frame[], signal?: AbortSignal) { return this.access(batch, false, signal); }

  // A local rollback must include observations captured *after* the upgrade.
  // A failed conversion leaves the current layout and the native cursor intact.
  restoreLegacy() { return this.access(undefined, true); }

  async clear(otherKeys: string[] = []) {
    await datasetTransaction<void>('readwrite', store => {
      store.delete([schema, this.key]);
      store.delete(range(this.key));
      for (const key of [this.key, ...otherKeys]) store.delete(key);
    });
    this.snapshot = undefined;
  }
}

export const readCloudFrames = (key: string) => new CloudFrameStore(key).read();
