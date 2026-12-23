const DB = 'leapmore-records';
let connection: Promise<IDBDatabase> | undefined;

function open() {
  connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore('datasets');
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); connection = undefined; };
      db.onclose = () => { connection = undefined; };
      resolve(db);
    };
    req.onerror = () => reject(new Error('无法打开本地记录库。'));
  }).catch(error => { connection = undefined; throw error; });
  return connection;
}

export async function readDataset<T>(key: string): Promise<T | undefined> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const req = db.transaction('datasets').objectStore('datasets').get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(new Error('本地记录读取失败。'));
  });
}

// Issue requests immediately or in IDB callbacks. Browsers may commit a transaction
// across an await. finish captures the result, but publishes it only after commit.
export async function datasetTransaction<T>(mode: 'readonly' | 'readwrite',
  run: (store: IDBObjectStore, finish: (value: T) => void, fail: (reason: unknown) => void) => void,
  signal?: AbortSignal): Promise<T> {
  const db = await open();
  signal?.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction('datasets', mode);
    let result: T, failure: unknown;
    const abort = () => { try { tx.abort(); } catch { /* transaction already settled */ } };
    const cleanup = () => signal?.removeEventListener('abort', abort);
    const fail = (error: unknown) => { failure = error; abort(); };
    signal?.addEventListener('abort', abort, { once: true });
    tx.oncomplete = () => { cleanup(); resolve(result); };
    tx.onabort = () => {
      cleanup();
      reject(signal?.reason ?? failure ?? new Error(mode === 'readonly' ? '本地记录读取失败。' : '本地记录保存失败。'));
    };
    try { run(tx.objectStore('datasets'), value => { result = value; }, fail); }
    catch (error) { fail(error); }
  });
}
const mutate = (change: (store: IDBObjectStore) => void, signal?: AbortSignal) =>
  datasetTransaction<void>('readwrite', change, signal);
export const saveDataset = (key: string, value: unknown) => mutate(store => store.put(value, key));
export const saveDatasets = (entries: [string, unknown][], signal?: AbortSignal) =>
  mutate(store => { for (const [key, value] of entries) store.put(value, key); }, signal);
export const deleteDataset = (key: string) => mutate(store => store.delete(key));
export const deleteDatasetsWithPrefix = (prefix: string) => mutate(store => store.delete(IDBKeyRange.bound(prefix, prefix + '\uffff')));

// Read-modify-write a group without dropping concurrent changes to individual keys.
export function updateDatasets(keys: string[], convert: (values: unknown[]) => unknown[], signal: AbortSignal) {
  if (!keys.length || new Set(keys).size !== keys.length) throw new Error('无效的本机存储目标。');
  return datasetTransaction<void>('readwrite', (store, finish, fail) => {
    const previous = keys.map(key => store.get(key));
    previous[previous.length - 1].onsuccess = () => {
      try {
        signal.throwIfAborted();
        const values = convert(previous.map(request => request.result));
        if (values.length !== keys.length) throw new Error('本机数据不完整。');
        keys.forEach((key, index) => store.put(values[index], key));
        finish();
      } catch (error) { fail(error); }
    };
  }, signal);
}

export async function updateDataset<T>(key: string, update: (value: T | undefined) => T, signal?: AbortSignal): Promise<T> {
  let value: T;
  await mutate(store => {
    const request = store.get(key);
    request.onsuccess = () => {
      value = update(request.result as T | undefined);
      store.put(value, key);
    };
  }, signal);
  return value!;
}

export function readSetting<T>(key: string, initial: T): T {
  try { return JSON.parse(localStorage.getItem('leapmore.' + key) ?? 'null') ?? initial; }
  catch { return initial; }
}
export function saveSetting(key: string, value: unknown) {
  localStorage.setItem('leapmore.' + key, JSON.stringify(value));
}
