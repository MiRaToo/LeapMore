// Isolated real IndexedDB and React. The temporary loopback origin contains no login.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { build } from 'vite';
import { browser, wait } from './cdp.mjs';

async function exercise({ createRoot, flushSync, h, QueryClient, QueryClientProvider, useCloudRecords, readCloudFrames }) {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('leapmore-records', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('datasets');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  // Hold a real competing write transaction until React commits the next scope.
  function lock() {
    return new Promise(resolve => {
      const store = db.transaction('datasets', 'readwrite').objectStore('datasets');
      let active = true;
      const step = () => {
        if (!active) return;
        store.get('test:lock').onsuccess = () => { resolve(() => { active = false; }); step(); };
      };
      step();
    });
  }
  const root = createRoot(document.querySelector('main'));
  const client = new QueryClient();
  let current;
  function View({ scope, location }) {
    current = useCloudRecords(scope, 'car', null, false, location, undefined, { capacityKwh: 60 }, 0);
    return null;
  }
  const select = (scope, location = true) => flushSync(() => root.render(scope ?
    h(QueryClientProvider, { client }, h(View, { scope, location })) : null));
  const frame = n => ({ at: 1_800_000_000_000 + n * 6000, changed: ['tracker', 'speed'],
    data: { speed: 5, position: { lat: 31, lon: 121, coordinate: 'gcj02' } } });
  const read = id => readCloudFrames('cloud-frames:' + id);
  const accepted = promise => promise.then(() => true, () => false);
  const A = 'one:car', B = 'two:car';
  try {
    select(A);
    await current.importFrames([frame(0)]);
    select(A, false);
    await current.importFrames([frame(1)]);
    const results = [];
    for (const [index, next] of [[2, [A, false]], [3, [B]], [4, []]]) {
      select(A);
      const old = current.importFrames;
      const release = await lock();
      let issued;
      const started = new Promise(resolve => { issued = resolve; });
      const base = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function(...args) {
        const tx = base.apply(this, args);
        if (args[1] === 'readwrite') issued();
        return tx;
      };
      let writing;
      try {
        writing = accepted(old([frame(index)]));
        await started;
        select(...next);
      } finally {
        IDBDatabase.prototype.transaction = base;
        release();
      }
      const committed = await writing;
      select(A);
      results.push([committed, await accepted(old([frame(10 + index)]))]);
    }
    const rows = await read(A);
    // A permission-only change invalidates the writer but the same vehicle's
    // in-memory snapshot must still follow an already requested clear.
    const release = await lock();
    const clearing = current.clear();
    select(A, false);
    release();
    await clearing;
    await new Promise(resolve => setTimeout(resolve, 25));
    return { results, stored: rows.map(row => !!row.data.position), other: (await read(B)).length,
      cleared: [(await read(A)).length, current.frames.length] };
  } finally {
    root.unmount();
    client.clear();
    db.close();
  }
}

const root = resolve(import.meta.dirname, '..');
const entry = resolve(root, 'scope-check.mjs');
const code = `
  import { createRoot } from 'react-dom/client';
  import { flushSync } from 'react-dom';
  import { createElement as h } from 'react';
  import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
  import { useCloudRecords } from './src/data/cloud/useRecords.ts';
  import { readCloudFrames } from './src/data/cloud/frameStore.ts';
  window.probe = () => (${exercise.toString()})({ createRoot, flushSync, h, QueryClient, QueryClientProvider, useCloudRecords, readCloudFrames });
`;
const bundle = await build({ root, configFile: false, publicDir: false, logLevel: 'error',
  plugins: [{ name: 'recording-scope', enforce: 'pre', resolveId: id => id === entry ? id : undefined,
    load: id => id === entry ? code : undefined }],
  build: { write: false, rollupOptions: { input: entry, output: { inlineDynamicImports: true } } } });
const server = createServer((request, response) => {
  if (request.url === '/check.js') response.writeHead(200, { 'Content-Type': 'application/javascript' }).end(bundle.output[0].code);
  else response.writeHead(200, { 'Content-Type': 'text/html' }).end('<main></main><script type="module" src="/check.js"></script>');
}).listen(0, '127.0.0.1');
await once(server, 'listening');
let page;
try {
  page = await browser('http://127.0.0.1:' + server.address().port + '/');
  for (let n = 0; n < 100 && !await page.run('!!window.probe'); n++) await wait(20);
  assert.deepEqual(page.errors, []);
  const result = await page.run('Promise.race([probe(),new Promise((_,reject)=>setTimeout(()=>reject(Error("storage timeout")),10000))])');
  assert.deepEqual(result, { results: Array.from({ length: 3 }, () => [false, false]), stored: [true, false], other: 0,
    cleared: [0, 0] });
  assert.deepEqual(page.errors, []);
  console.log('PASS no pending or stale writes after revocation, vehicle scope change or unmount');
} finally {
  if (page) await page.close();
  server.close();
  server.closeAllConnections();
}
