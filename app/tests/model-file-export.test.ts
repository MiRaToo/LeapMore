import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { zipSync } from 'fflate';
import ts from 'typescript';

const filename = 'leapmore-model-20261222-193600.';
const bin = 'application/octet-stream';
function glb() {
  const json = Buffer.from('{"asset":{"version":"2.0"}} ');
  const bytes = Buffer.alloc(20 + json.length);
  bytes.write('glTF');
  bytes.writeUInt32LE(2, 4);
  bytes.writeUInt32LE(bytes.length, 8);
  bytes.writeUInt32LE(json.length, 12);
  bytes.write('JSON', 16);
  bytes.set(json, 20);
  return bytes;
}
function fbx() {
  const bytes = Buffer.alloc(192 * 1024 + 109, 0x12);
  bytes.write('Kaydara FBX Binary  \x00\x1a\x00');
  bytes.writeUInt32LE(7400, 23);
  return bytes;
}
function modelZip() {
  return zipSync({ 'manifest.json': Buffer.from('{"paint":["#ffffff"]}'), 'model.glb': glb() });
}

test('export validates a model before staging it and keeps picker state small on every native platform', async t => {
  const methods = { LeapSettings: ['saveText', 'saveModelFile', 'saveTripFile'], Filesystem: ['writeFile', 'appendFile', 'deleteFile'] };
  const headers = Object.entries(methods).map(([name, entries]) => ({ name, methods: entries.map(name => ({ name, rtype: 'promise' })) }));
  const calls: string[] = [];
  let platform = 'ios', saved = true, failure = '', controller = new AbortController();
  let staged = Buffer.alloc(0), path = '';
  class Reader {
    onload!: () => void;
    result = '';
    async readAsDataURL(blob: Blob) {
      assert.ok(blob.size <= 192 * 1024);
      this.result = 'data:;base64,' + Buffer.from(await blob.arrayBuffer()).toString('base64');
      if (failure === 'read-abort') controller.abort();
      this.onload();
    }
  }
  Object.assign(globalThis, { FileReader: Reader, CapacitorCustomPlatform: { name: platform }, Capacitor: {
    PluginHeaders: headers,
    async nativePromise(plugin: string, method: string, opts: Record<string, string>) {
      calls.push(method);
      if (plugin === 'Filesystem') {
        assert.equal(opts.directory, 'CACHE');
        assert.match(opts.path, /^leapmore-export-[0-9a-f]{32}\.(fbx|glb|zip|txt|csv|png)$/);
        if (method === 'writeFile') { staged = Buffer.alloc(0); path = opts.path; }
        if (method === 'deleteFile') {
          if (failure !== 'read-abort') assert.equal(opts.path, path);
          path = '';
          return {};
        }
        assert.equal(opts.path, path);
        if (method === failure) throw Error('simulated cache failure');
        staged = Buffer.concat([staged, Buffer.from(opts.data, 'base64')]);
        if (failure === 'write-abort') controller.abort();
        return {};
      }
      assert.equal(plugin, 'LeapSettings');
      if (method === 'saveText') {
        assert.deepEqual(opts, { name: 'leapmore-archive-20261222-193600.txt', text: 'test' });
        return { saved };
      }
      assert.deepEqual(Object.keys(opts).sort(), ['bytes', 'name', 'token']);
      assert.equal('leapmore-export-' + opts.token + opts.name.slice(-4), path);
      assert.equal(opts.bytes, staged.length);
      if (method === failure) throw Error('simulated picker error');
      if (failure === 'picker-abort') controller.abort();
      return { saved };
    },
  } });
  const { Capacitor } = await import('@capacitor/core');
  t.mock.method(Capacitor, 'getPlatform', () => platform);
  const { saveModelFile, saveArchiveFile, saveRecordsCsv, saveTripImage } = await import('../src/platform/settings.ts');
  const save = (name: string, bytes: Uint8Array, type = bin) =>
    saveModelFile(name, new Blob([new Uint8Array(bytes)], { type }), controller.signal);
  const fb = fbx(), gl = glb(), zip = modelZip();
  for (const name of ['../' + filename + 'glb', filename + 'glb.exe', 'leapmore-track-20261222-193600.glb', filename + 'glb\n']) {
    await assert.rejects(save(name, gl), /模型文件名/);
  }
  await assert.rejects(save(filename + 'fbx', fb, 'model/gltf-binary'), /类型/);
  await assert.rejects(save(filename + 'zip', zip, bin), /类型/);
  await assert.rejects(save(filename + 'zip', gl, 'application/zip'), /模型包/);
  await assert.rejects(save(filename + 'zip', zip.subarray(0, 29), 'application/zip'), /大小/);
  await assert.rejects(save(filename + 'fbx', zip), /FBX/);
  await assert.rejects(save(filename + 'glb', gl, 'text/html'), /类型/);
  await assert.rejects(save(filename + 'fbx', gl), /FBX/);
  await assert.rejects(save(filename + 'glb', fb), /GLB/);
  await assert.rejects(save(filename + 'fbx', fb.subarray(0, 23)), /大小/);
  await assert.rejects(saveModelFile(filename + 'glb',
    { type: bin, size: 32 * 1024 * 1024 + 1 } as Blob, controller.signal), /大小/);
  await assert.rejects(saveModelFile(filename + 'zip',
    { type: 'application/zip', size: 65 * 1024 * 1024 + 1 } as Blob, controller.signal), /大小/);
  for (const [offset, value] of [[0, 2], [4, 1], [8, gl.length + 1], [12, 0], [12, 5], [12, gl.length], [16, 0]]) {
    const invalid = glb();
    invalid.writeUInt32LE(value, offset);
    await assert.rejects(save(filename + 'glb', invalid), /GLB/);
  }
  controller.abort();
  await assert.rejects(save(filename + 'fbx', fb), { name: 'AbortError' });
  assert.equal(calls.length, 0);
  controller = new AbortController();
  for (platform of ['android', 'ios', 'openharmony']) {
    assert.ok(await save(filename + 'fbx', fb));
    assert.deepEqual(staged, fb);
    assert.deepEqual(calls.splice(0), ['writeFile', 'appendFile', 'saveModelFile', 'deleteFile']);
    assert.ok(await save(filename + 'glb', gl, 'model/gltf-binary'));
    assert.deepEqual(staged, gl);
    assert.deepEqual(calls.splice(0), ['writeFile', 'saveModelFile', 'deleteFile']);
    assert.ok(await save(filename + 'zip', zip, 'application/zip'));
    assert.deepEqual(staged, Buffer.from(zip));
    assert.deepEqual(calls.splice(0), ['writeFile', 'saveModelFile', 'deleteFile']);
  }
  platform = 'ios';
  saved = false;
  assert.equal(await save(filename + 'glb', gl), false);
  assert.deepEqual(calls.splice(0), ['writeFile', 'saveModelFile', 'deleteFile']);
  saved = true;
  for (failure of ['read-abort', 'write-abort', 'writeFile', 'appendFile', 'saveModelFile']) {
    controller = new AbortController();
    await assert.rejects(save(filename + 'fbx', fb), failure.endsWith('abort') ? { name: 'AbortError' } : /simulated/);
    assert.equal(calls.at(-1), 'deleteFile');
    assert.equal(calls.includes('saveModelFile'), failure === 'saveModelFile');
    if (failure === 'read-abort') assert.deepEqual(calls, ['deleteFile']);
    assert.equal(path, '');
    calls.length = 0;
  }
  failure = '';
  const archive = new Blob(['test'], { type: 'text/plain;charset=utf-8' });
  await assert.rejects(saveArchiveFile(filename + 'fbx', archive, controller.signal));
  await assert.rejects(saveArchiveFile(filename + 'zip', archive, controller.signal));
  await assert.rejects(saveRecordsCsv(filename + 'glb', 'bad'));
  await saveArchiveFile('leapmore-archive-20261222-193600.txt', archive, controller.signal);
  await saveRecordsCsv('leapmore-track-20261222-193600.csv', 'csv');
  assert.deepEqual(calls.splice(0), ['writeFile', 'saveTripFile', 'deleteFile', 'writeFile', 'saveTripFile', 'deleteFile']);
  const track = 'leapmore-track-20261222-193600';
  const png = new Blob([new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82]), fb], { type: 'image/png' });
  for (platform of ['ios', 'android']) for (const exportFile of [
    () => saveRecordsCsv(track + '.csv', '1,2\r\n'.repeat(40000), controller.signal),
    () => saveTripImage(track + '.png', png, controller.signal),
    () => saveArchiveFile('leapmore-archive-20261222-193600.txt', archive, controller.signal),
  ]) {
    controller = new AbortController();
    failure = 'write-abort';
    await assert.rejects(exportFile(), { name: 'AbortError' });
    assert.deepEqual(calls.splice(0), ['writeFile', 'deleteFile'], 'revocation before the picker cleans private cache');
    await assert.rejects(exportFile(), { name: 'AbortError' });
    assert.deepEqual(calls, []);
    for (saved of [true, false]) {
      controller = new AbortController();
      failure = 'picker-abort';
      assert.equal(await exportFile(), saved, 'preserve system picker result once presented');
      assert.equal(calls.filter(m => m === 'saveTripFile').length, 1);
      assert.equal(calls.at(-1), 'deleteFile');
      calls.length = 0;
    }
  }
  saved = true;
  failure = '';
  controller = new AbortController();
  for (platform of ['ios', 'android', 'openharmony']) {
    const large = new Blob([fb], { type: 'text/plain;charset=utf-8' });
    t.mock.method(large, 'text', () => { throw Error('archive crossed bridge as one string'); });
    assert.ok(await saveArchiveFile('leapmore-archive-20261222-193600.txt', large, controller.signal));
    assert.deepEqual(staged, fb);
    assert.deepEqual(calls.splice(0), ['writeFile', 'appendFile', 'saveTripFile', 'deleteFile']);
  }

  platform = 'openharmony';
  const saveArchive = () => saveArchiveFile('leapmore-archive-20261222-193600.txt', archive, controller.signal);
  saved = false;
  assert.equal(await saveArchive(), false);
  assert.deepEqual(calls.splice(0), ['writeFile', 'saveTripFile', 'deleteFile']);
  saved = true;
  failure = 'saveTripFile';
  await assert.rejects(saveArchive(), /simulated picker error/);
  assert.deepEqual(calls.splice(0), ['writeFile', 'saveTripFile', 'deleteFile']);
  failure = 'writeFile';
  await assert.rejects(saveArchive(), /simulated cache failure/);
  assert.deepEqual(calls.splice(0), ['writeFile', 'deleteFile']);
  failure = '';
  const absent = headers[0].methods.pop()!;
  assert.equal(absent.name, 'saveTripFile');
  assert.equal(await saveArchive(), true);
  assert.deepEqual(calls.splice(0), ['saveText']);
  headers[0].methods.push(absent);
  const filesystem = headers.pop()!;
  assert.equal(filesystem.name, 'Filesystem');
  assert.equal(await saveArchive(), true);
  assert.deepEqual(calls.splice(0), ['saveText']);
  headers.push(filesystem);

  platform = 'web';
  let clicked = false, removed = false, revoked = false;
  const link = { download: '', href: '', click() { clicked = true; }, remove() { removed = true; } };
  Object.assign(globalThis, { document: { createElement: () => link, body: { append() {} } } });
  t.mock.method(URL, 'createObjectURL', () => 'blob:synthetic');
  t.mock.method(URL, 'revokeObjectURL', (url: string) => { revoked = url === 'blob:synthetic'; });
  t.mock.method(globalThis, 'setTimeout', (fn: () => void, ms: number) => { assert.equal(ms, 30_000); fn(); });
  assert.ok(await save(filename + 'glb', gl));
  assert.equal(link.download, filename + 'glb');
  const packed = new Blob([new Uint8Array(zip)], { type: 'application/zip' });
  const packageAtLimit = { size: 65 * 1024 * 1024, type: packed.type, slice: packed.slice.bind(packed) } as Blob;
  assert.ok(await saveModelFile(filename + 'zip', packageAtLimit, controller.signal));
  assert.equal(link.download, filename + 'zip');
  assert.equal(link.href, 'blob:synthetic');
  assert.ok(clicked && removed && revoked);
  assert.deepEqual(calls, []);
});

test('Harmony saves only a validated private cache file and closes descriptors on cancellation and I/O errors', async () => {
  const source = readFileSync(new URL('../native/harmony/LeapNative.ets', import.meta.url), 'utf8');
  const plugin: Record<string, any> = {};
  const token = 'f'.repeat(32);
  const open = new Set<number>();
  let name = '', failure = '', position = 0, copies = 0, prompts = 0;
  let bytes: Uint8Array = glb();
  const fs = {
    OpenMode: { READ_ONLY: 1, NOFOLLOW: 2, WRITE_ONLY: 4, TRUNC: 8 },
    async open(path: string, mode: number) {
      const input = path !== 'file://selected';
      if (input) assert.equal(path, '/cache/leapmore-export-' + token + name.slice(-4));
      assert.equal(mode, input ? 3 : 12);
      const fd = input ? 1 : 2;
      open.add(fd);
      return { fd };
    },
    async stat(fd: number) {
      assert.ok(open.has(fd));
      return { size: bytes.length - Number(fd === 2 && failure === 'short'), isFile: () => failure !== 'folder' };
    },
    async read(fd: number, dst: ArrayBuffer) {
      assert.equal(fd, 1);
      new Uint8Array(dst).set(bytes.subarray(0, dst.byteLength));
      position = dst.byteLength;
      return failure === 'short-header' ? 2 : position;
    },
    lseek(fd: number, offset: number) { assert.equal(fd, 1); position = offset; },
    async copyFile(from: number, to: number) {
      assert.deepEqual([from, to, position], [1, 2, 0]);
      if (failure === 'copy') throw Error('synthetic provider failure');
      copies++;
    },
    async close(file: { fd: number }) { assert.ok(open.delete(file.fd)); },
  };
  const picker = { DocumentSaveOptions: class {}, DocumentViewPicker: class {
    async save(opts: { newFileNames: string[] }) {
      assert.equal(opts.newFileNames[0], name);
      prompts++;
      if (failure === 'picker') throw Error('synthetic picker failure');
      return failure === 'cancel' ? [] : ['file://selected'];
    }
  } };
  const modules: Record<string, object> = {
    'harmony-capacitor': { CapacitorPlugin: class { registerMethod() {} } },
    '@kit.ArkTS': { util: { TextEncoder, TextDecoder: { create: () => new TextDecoder() } } },
    '@kit.CoreFileKit': { fileIo: fs, picker },
  };
  runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText,
    { exports: plugin, require: (name: string) => modules[name] ?? {} });
  const settings = new plugin.LeapSettings({ getApplicationContext: () => ({ cacheDir: '/cache' }) });
  async function invoke(file: string, size = bytes.length, id = token, method = 'saveModelFile') {
    name = file;
    let result: string | boolean | undefined;
    await settings[method]({
      getString: (key: string) => key === 'name' ? name : id, getNumber: () => size,
      resolve: (value: { saved: boolean }) => { result = value.saved; },
      rejectMessage: (_code: string, message: string) => { result = message; },
    });
    assert.equal(open.size, 0);
    return result;
  }
  const model = filename + 'glb';
  for (const invalid of ['../' + model, 'leapmore-archive-20261222-193600.glb', filename + 'csv']) {
    assert.equal(await invoke(invalid), '模型文件参数无效');
  }
  assert.equal(await invoke(model, bytes.length, '../escape'), '模型文件参数无效');
  assert.equal(await invoke(model, 32 * 1024 * 1024 + 1), '模型文件参数无效');
  assert.equal(await invoke(filename + 'zip', 65 * 1024 * 1024 + 1), '模型文件参数无效');
  assert.equal(await invoke(filename + 'zip', 65 * 1024 * 1024), '无法保存模型文件');
  assert.equal(await invoke(model, bytes.length + 4), '无法保存模型文件');
  assert.equal(await invoke(filename + 'fbx'), '无法保存模型文件');
  assert.equal(await invoke(filename + 'zip'), '无法保存模型文件');
  bytes[4] = 1;
  assert.equal(await invoke(model), '无法保存模型文件');
  bytes = glb();
  for (failure of ['folder', 'short-header']) assert.equal(await invoke(model), '无法保存模型文件');
  assert.equal(prompts, 0);
  failure = 'cancel';
  assert.equal(await invoke(model), false);
  for (failure of ['picker', 'copy']) assert.equal(await invoke(model), '无法保存模型文件');
  assert.equal(copies, 0);
  failure = 'short';
  assert.equal(await invoke(model), '无法保存模型文件');
  failure = '';
  assert.equal(await invoke(model), true);
  bytes = fbx();
  assert.equal(await invoke(filename + 'fbx'), true);
  bytes = modelZip();
  assert.equal(await invoke(filename + 'zip'), true);
  assert.equal(copies, 4);
  const txt = 'leapmore-archive-20261222-193600.txt';
  const archive = (name: string, length = bytes.length, id = token) => invoke(name, length, id, 'saveArchive');
  assert.equal(await archive(model), '档案文件参数无效');
  assert.equal(await archive('../' + txt), '档案文件参数无效');
  assert.equal(await archive(txt, 0), '档案文件参数无效');
  assert.equal(await archive(txt, 123, '../escape'), '档案文件参数无效');
  assert.equal(await archive(txt, bytes.length + 1), '无法保存档案文件');
  for (failure of ['folder', 'picker', 'copy', 'short']) assert.equal(await archive(txt), '无法保存档案文件');
  failure = 'cancel';
  assert.equal(await archive(txt), false);
  failure = '';
  assert.equal(await archive(txt), true);
  assert.equal(copies, 6);
});
