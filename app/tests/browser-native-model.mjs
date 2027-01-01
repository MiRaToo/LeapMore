// Use the production unpacker, IndexedDB, opaque iframe and viewer wrapper.
// Only the cloud packages and native filesystem bridge are fixtures.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync, strToU8 } from 'fflate';
import { browser } from './cdp.mjs';

const base = process.env.LEAPMORE_DEMO_ORIGIN ?? 'http://127.0.0.1:5175/';
// A cold /@vite/client navigation may serve index.html and initialise the
// web runtime before the native bridge stub. Open a static same-origin file.
const viewerHost = new URL('/viewer/isolated.js', base).href;
const pack = files => Buffer.from(zipSync(files)).toString('base64');
const h5 = pack({
  'index.js': strToU8(`window.newInit = async () => {
    const bytes = await (await fetch('./B10_2025/B10_2025_full_car.fbx')).arrayBuffer();
    if (new Uint8Array(bytes)[0] !== 42) throw Error('Missing FBX');
    window.onFirstFrame();
    window.onFullCarLoaded();
  };`),
  'FBX.worker.js': strToU8('self.onmessage = () => {}'),
});
const src = pack({ 'B10_2025/B10_2025_full_car.fbx': new Uint8Array([42]) });

async function exercise(platform, id, h5, src, restart, modelParam) {
  window.CapacitorCustomPlatform = { name: platform };
  const files = new Map(), calls = [], events = [];
  if (platform === 'openharmony') Object.defineProperty(window, 'caches', { value: undefined });
  window.Capacitor = {
    PluginHeaders: [{ name: 'Filesystem', methods: ['getUri', 'stat', 'readFile', 'writeFile', 'readdir', 'rmdir']
      .map(name => ({ name, rtype: 'promise' })) }],
    nativePromise: async (name, op, { path, data }) => {
      if (name !== 'Filesystem') throw Error('Unexpected native request');
      calls.push(op + '/' + path.split('/').pop());
      if (op === 'writeFile') { files.set(path, data); return {}; }
      if (op === 'rmdir') {
        for (const file of files.keys()) if (file.startsWith(path + '/')) files.delete(file);
        return {};
      }
      if (!files.has(path)) throw Error('No such file or directory');
      if (op === 'getUri') return { uri: 'file:///' + path };
      if (op === 'readFile') return { data: atob(files.get(path)) };
      return {};
    },
  };
  const { prepareCloud3D, sendViewerAssets, dropCloud3D } = await import('/src/data/cloud/cloud3d.ts');
  const { cloud3DCacheBytes, nativeModelPath, modelCacheId } = await import('/src/data/cloud/modelCache.ts');
  const bytes = text => Uint8Array.from(atob(text), char => char.charCodeAt(0)).buffer;
  let downloads = 0;
  const client = { get3DPackages: async () => {
    downloads++;
    if (modelParam && restart) throw Error('Restart should not require another package download');
    return { h5: bytes(h5), src: bytes(src), modelParam: modelParam ?? { carType: 'B10', year: '2025' } };
  } };
  const prepare = vehicle => prepareCloud3D(client, vehicle, undefined, undefined, step => events.push(step));
  const result = await prepare(id);
  if (platform !== 'openharmony') {
    const entry = nativeModelPath(await modelCacheId(id)) + '/view.html';
    files.delete(entry);
    await prepare(id);
    const repaired = files.has(entry) && downloads === 1;
    await dropCloud3D(id);
    const cleared = files.size === 0;
    await prepare(id);
    return { calls, events, downloads, repaired, cleared, restored: files.has(entry) };
  }
  if (!restart && !modelParam) return { calls, events, downloads, bytes: await cloud3DCacheBytes() };
  const frame = document.createElement('iframe');
  frame.sandbox = 'allow-scripts';
  frame.style.cssText = 'position:fixed;inset:0;width:100%;height:100%';
  const signals = [];
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Viewer signals: ' + signals.join(','))), modelParam ? 45000 : 7000);
    window.addEventListener('message', function observe(event) {
      if (event.source !== frame.contentWindow || event.origin !== 'null') return;
      const type = event.data?.t;
      if (['runtime-error', 'err'].includes(type)) reject(Error('Viewer error: ' + type));
      if (['viewer-boot', 'first', 'full', 'ready'].includes(type)) signals.push(type);
      if (type === 'ready' && event.data.full === true) {
        clearTimeout(timer);
        window.removeEventListener('message', observe);
        resolve();
      }
    });
    frame.onload = () => sendViewerAssets(frame.contentWindow, result.webId, result.params).catch(reject);
  });
  frame.srcdoc = result.document;
  document.body.append(frame);
  try { await ready; } finally { frame.remove(); }
  if (modelParam) {
    if (restart) await dropCloud3D(id);
    return { signals, downloads, bytes: await cloud3DCacheBytes() };
  }
  const beforeSwitch = downloads;
  const second = await prepare(id + '-other');
  await dropCloud3D(id);
  const remaining = await cloud3DCacheBytes();
  await prepare(id + '-other');
  await prepare(id);
  await dropCloud3D(id);
  await dropCloud3D(id + '-other');
  return { calls, events, signals, downloads, beforeSwitch, remaining, distinct: second.webId !== result.webId,
    cleared: await cloud3DCacheBytes() };
}

for (const platform of ['ios', 'android', 'openharmony']) {
  const tab = await browser(viewerHost);
  try {
    await tab.send('Page.bringToFront');
    const id = 'native-model-' + crypto.randomUUID();
    const run = restart => tab.run('(' + exercise.toString() + ')(...' + JSON.stringify([platform, id, h5, src, restart]) + ')');
    const first = await run(false);
    if (platform !== 'openharmony') {
      assert.equal(first.downloads, 2);
      assert.ok(first.cleared && first.restored);
      assert.ok(first.repaired && first.events.includes('hit'));
      const uri = first.calls.indexOf('getUri/view.html');
      assert.ok(uri > first.calls.indexOf('writeFile/view.html') && uri < first.calls.indexOf('writeFile/manifest.json'));
      assert.equal(first.calls.filter(call => call === 'getUri/view.html').length, 3);
    } else {
      assert.equal(first.downloads, 1);
      assert.ok(first.bytes > 0 && !first.calls.some(call => call.startsWith('getUri/')));
      await tab.reload();
      const next = await run(true);
      assert.deepEqual(next.signals, ['viewer-boot', 'first', 'full', 'ready']);
      assert.ok(next.events.includes('hit') && next.distinct);
      assert.equal(next.beforeSwitch, 0);
      assert.equal(next.remaining, first.bytes);
      assert.equal(next.downloads, 2);
      assert.equal(next.cleared, 0);
    }
    assert.deepEqual(tab.errors, []);
    console.log(platform, 'model cache and viewer entry passed');
  } finally { await tab.close(); }
}

// Optional local assets never enter CI or the shipped app. Exercise the same
// opaque viewer with the actual worker, meshes and textures, then reload it
// with the download endpoint disabled. Run after scripts/assets.mjs --demo.
if (process.argv.includes('--full')) {
  const root = fileURLToPath(new URL('../public/car3d-demo/', import.meta.url));
  const files = (folder, prefix) => Object.fromEntries(readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter(item => item.isFile()).map(item => {
      const path = join(item.parentPath, item.name);
      return [prefix + path.slice(folder.length + 1), readFileSync(path)];
    }));
  const viewer = pack({ 'index.js':readFileSync(join(root,'index.js')), 'FBX.worker.js':readFileSync(join(root,'FBX.worker.js')),
    ...files(join(root,'models'),'models/'), ...files(join(root,'textures'),'textures/') });
  const models = [['C10', 2026, '605激光雷达版', 2, join(root,'C10_2026')]];
  if (process.env.LEAPMORE_B10_MODEL_DIR) models.push(['B10', 2025, '510悦享版', 5, process.env.LEAPMORE_B10_MODEL_DIR]);
  for (const [carType,year,carTypeCode,colorCode,folder] of models) {
    const tab = await browser(viewerHost, 390, 844);
    const id = 'harmony-full-' + crypto.randomUUID();
    try {
      await tab.send('Page.bringToFront');
      const model = pack(files(folder, carType+'_'+year+'/'));
      for (const restart of [false, true]) {
        if (restart) await tab.reload();
        const args = ['openharmony', id, restart ? null : viewer, restart ? null : model, restart,
          { carType, year, carTypeCode, colorCode, seat: 5, radius: 19, offset: .44 }];
        const report = await tab.run('(' + exercise.toString() + ')(...' + JSON.stringify(args) + ')');
        assert.equal(report.downloads, restart ? 0 : 1);
        assert.equal(report.bytes > 0, !restart);
        assert.ok(report.signals.includes('first') && report.signals.includes('full') && report.signals.includes('ready'));
        console.log('Harmony path', carType, restart ? 'cached' : 'cold', report);
      }
      assert.deepEqual(tab.errors, []);
    } finally { await tab.close(); }
  }
}
