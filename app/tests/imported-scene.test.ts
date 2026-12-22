import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BoxGeometry, type BufferGeometry, Group, Mesh, MeshStandardMaterial, Vector3 } from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { validateLocalGeometry } from '../src/data/cloud/modelGeometry.ts';
import { applyLocalPaint, disposeLocalScene, parseLocalScene, sceneBounds } from '../src/features/appearance/importedScene.ts';

function glb(extra: Record<string, unknown> = {}, image?: Uint8Array) {
  const vertices = new Float32Array([-2, 0, -.5, 2, 0, .5, 0, 1, 0]);
  const binary = vertices.byteLength + Math.ceil((image?.byteLength ?? 0) / 4) * 4;
  const data = {
    asset: { version: '2.0' },
    scene: 0, scenes: [{ nodes: [0, 1, 2, 3] }],
    nodes: [{ name: 'Hood', mesh: 0 }, { name: 'Window', mesh: 0 }, { name: 'Wheel', mesh: 1 },
      { name: 'Optional', mesh: 1, translation: [20, 0, 0] }],
    meshes: [0, 1].map(material => ({ primitives: [{ attributes: { POSITION: 0 }, material }] })),
    materials: [{ name: 'CarPaint', pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 1] } }, { name: 'Rubber' }],
    buffers: [{ byteLength: binary }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: vertices.byteLength }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [-2, 0, -.5], max: [2, 1, .5] }],
    ...extra,
  };
  if (image) data.bufferViews.push({ buffer: 0, byteOffset: vertices.byteLength, byteLength: image.byteLength });
  const json = new TextEncoder().encode(JSON.stringify(data));
  const length = Math.ceil(json.byteLength / 4) * 4;
  const bytes = new ArrayBuffer(28 + length + binary);
  new Uint32Array(bytes, 0, 5).set([0x46546c67, 2, bytes.byteLength, length, 0x4e4f534a]);
  new Uint8Array(bytes, 20, length).fill(32).set(json);
  new Uint32Array(bytes, 20 + length, 2).set([binary, 0x004e4942]);
  new Float32Array(bytes, 28 + length).set(vertices);
  if (image) new Uint8Array(bytes, 28 + length + vertices.byteLength).set(image);
  return bytes;
}

test('A static local GLB honors trim and never shares a paint override with the window or tire', async () => {
  // An invalid animation would throw if the loader attempted to play or even parse its channel.
  const bytes = glb({ animations: [{ channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }], samplers: [] }] });
  const original = bytes.slice(0);
  const scene = await parseLocalScene('glb', bytes, '\uFEFFid,name,path,active\r\n1,Optional,Vehicle/Optional,false\r\n');
  assert.deepEqual(new Uint8Array(bytes), new Uint8Array(original));
  const mesh = (name: string) => scene.getObjectByName(name) as Mesh<BufferGeometry, MeshStandardMaterial>;
  assert.equal(mesh('Optional').visible, false);
  assert.equal(sceneBounds(scene).getSize(new Vector3()).x, 4.8);
  const body = mesh('Hood').material;
  const window = mesh('Window').material;
  const wheel = mesh('Wheel').material;
  assert.notEqual(body, window);
  assert.equal(body.color.getHexString(), 'ff0000');
  for (const hex of ['c4c4bc', '2a1130', '072217']) {
    applyLocalPaint(scene, '#' + hex);
    assert.equal(body.color.getHexString(), hex);
    assert.equal(window.color.getHexString(), 'ff0000');
    assert.equal(wheel.color.getHexString(), 'ffffff');
  }
  applyLocalPaint(scene, '');
  assert.equal(body.color.getHexString(), 'ff0000');
  let disposed = 0;
  for (const material of [body, window, wheel]) material.addEventListener('dispose', () => disposed++);
  disposeLocalScene(scene);
  assert.equal(scene.children.length, 0);
  assert.equal(disposed, 3);
});

test('Local GLB refuses any file-supplied image or geometry URL before the loader requests it', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw Error('unexpected fetch'); });
  for (const uri of ['https://invalid.test/not-allowed', 'file:///not-allowed', 'blob:untrusted', 'data:text/html,xyz']) {
    await assert.rejects(parseLocalScene('glb', glb({ images: [{ uri }] })));
    await assert.rejects(parseLocalScene('glb', glb({ buffers: [{ byteLength: 36, uri }] })));
  }
  await assert.rejects(parseLocalScene('glb', glb({ images: [{ bufferView: 0, mimeType: 'image/svg+xml' }] })));
  assert.equal(fetch.mock.callCount(), 0);
});

test('Rejects invalid headers, empty scenes and entirely hidden configurations', async () => {
  await assert.rejects(parseLocalScene('fbx', glb()));
  await assert.rejects(parseLocalScene('glb', new ArrayBuffer(40)));
  await assert.rejects(parseLocalScene('glb', glb({ scenes: [{ nodes: [] }] })));
  const hidden = ['Hood', 'Window', 'Wheel', 'Optional'].map(name => '1,' + name + ',Car/' + name + ',0');
  await assert.rejects(parseLocalScene('glb', glb(), ['id,name,path,active', ...hidden].join('\n')));
});

// Minimal binary records exercise both FBX offset widths without shipping a vehicle.
function fbx(version: number) {
  const width = version < 7500 ? 13 : 25;
  const labels = ['Geometry', 'AnimationStack', 'Content'];
  const bytes = new ArrayBuffer(27 + width + labels.reduce((n, label) => n + width + label.length, 0));
  const view = new DataView(bytes);
  const array = new Uint8Array(bytes);
  array.set(new TextEncoder().encode('Kaydara FBX Binary  \0\x1a\0'));
  view.setUint32(23, version, true);
  let offset = 27;
  for (const label of labels) {
    const end = offset + width + label.length;
    view.setUint32(offset, end, true);
    array[offset + width - 1] = label.length;
    array.set(new TextEncoder().encode(label), offset + width);
    offset = end;
  }
  return bytes;
}

test('FBX strips animation and embedded media only on the in-memory loader copy', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw Error('unexpected network'); });
  const names = (bytes: ArrayBuffer) => {
    const seen: string[] = [];
    validateLocalGeometry('fbx', bytes, (name, start) => {
      assert.equal(new TextDecoder().decode(new Uint8Array(bytes, start, name.length)), name);
      seen.push(name);
    });
    return seen;
  };
  t.mock.method(FBXLoader.prototype, 'parse', function (this: FBXLoader, bytes: ArrayBuffer) {
    assert.deepEqual(names(bytes), ['Geometry', '_nimationStack', '_ontent']);
    assert.throws(() => this.manager.resolveURL('https://invalid.test/fbx'));
    assert.ok(this.manager.getHandler('.png')?.load('https://invalid.test/fbx.png', () => {}));
    const mesh = new Mesh(new BoxGeometry(4, 1, 2), new MeshStandardMaterial({ color: 0 }));
    mesh.material.name = 'CarPaint';
    return new Group().add(mesh);
  });
  for (const version of [7400, 7500]) {
    const bytes = fbx(version);
    const before = bytes.slice(0);
    const scene = await parseLocalScene('fbx', bytes);
    disposeLocalScene(scene);
    assert.deepEqual(new Uint8Array(bytes), new Uint8Array(before));
    assert.deepEqual(names(bytes), ['Geometry', 'AnimationStack', 'Content']);
    new DataView(bytes).setUint32(27, bytes.byteLength + 1, true);
    await assert.rejects(parseLocalScene('fbx', bytes));
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('An embedded GLB texture survives paint selection and releases its local bitmap', async t => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
  const bytes = glb({
    images: [{ bufferView: 1, mimeType: 'image/png' }],
    textures: [{ source: 0 }],
    materials: [{ name: 'CarPaint', pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }, { name: 'Rubber' }],
  }, png);
  let closed = 0;
  class Bitmap { close() { closed++; } }
  const nativeFetch = globalThis.fetch;
  const fetch = t.mock.method(globalThis, 'fetch', (url: string) => {
    assert.match(url, /^blob:/);
    return nativeFetch(url);
  });
  const mocks = {
    self: globalThis, ImageBitmap: Bitmap,
    createImageBitmap: async (blob: Blob) => {
      assert.equal(blob.type, 'image/png');
      assert.deepEqual(Buffer.from(await blob.arrayBuffer()), png);
      return new Bitmap();
    },
  };
  for (const [key, value] of Object.entries(mocks)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  const scene = await parseLocalScene('glb', bytes);
  const part = scene.getObjectByName('Hood') as Mesh<BufferGeometry, MeshStandardMaterial>;
  assert.ok(part.material.map?.image instanceof Bitmap);
  const original = part.material.map;
  applyLocalPaint(scene, '#aabbcc');
  assert.equal(part.material.map, original);
  assert.equal(fetch.mock.callCount(), 1);
  disposeLocalScene(scene);
  assert.equal(closed, 1);
});
