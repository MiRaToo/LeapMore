// Keep allocations bounded before handing a file to the renderer. No HTML,
// external URLs, extra files or extensions which require a network decoder.
const invalid = () => new Error('模型内容不完整、过大或包含不支持的资源。');
const maxBytes = 32 * 1024 * 1024;
const count = (n: number, limit: number) => Number.isSafeInteger(n) && n >= 0 && n <= limit;

type FBXNodeVisitor = (name: string, nameOffset: number) => void;

export function validateLocalGeometry(format: 'glb' | 'fbx', bytes: ArrayBuffer, onFBXNode?: FBXNodeVisitor) {
  if (bytes.byteLength < 32 || bytes.byteLength > maxBytes) throw invalid();
  const view = new DataView(bytes);
  if (format === 'glb') checkGLB(view);
  else checkFBX(view, onFBXNode);
}

function checkGLB(data: DataView) {
  const length = data.getUint32(12, true);
  if (data.getUint32(0, true) !== 0x46546c67 || data.getUint32(4, true) !== 2 ||
      data.getUint32(8, true) !== data.byteLength || data.getUint32(16, true) !== 0x4e4f534a ||
      length > 4 * 1024 * 1024 || length % 4 || 28 + length >= data.byteLength) throw invalid();
  const binary = data.getUint32(20 + length, true);
  if (data.getUint32(24 + length, true) !== 0x004e4942 || binary + 28 + length !== data.byteLength) throw invalid();
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(data.buffer, 20, length)), (key, value) => {
    if (['uri', 'url', '__proto__', 'prototype', 'constructor', 'KHR_draco_mesh_compression', 'EXT_meshopt_compression',
      'EXT_mesh_gpu_instancing', 'KHR_texture_basisu'].includes(key)) throw invalid();
    return value;
  });
  if (json?.asset?.version !== '2.0' || json.buffers?.length !== 1 || !count(json.buffers[0].byteLength, binary) ||
      !json.meshes?.length || !json.scenes?.length || !json.nodes?.length) throw invalid();
  for (const key of ['nodes', 'meshes', 'accessors', 'materials', 'images', 'bufferViews']) {
    const arr = json[key] ?? [];
    if (!Array.isArray(arr) || arr.length > (key === 'images' ? 64 : 16_384)) throw invalid();
  }
  for (const part of json.bufferViews ?? []) {
    if (part.buffer !== 0 || !count(part.byteOffset ?? 0, binary) ||
        !count(part.byteLength, binary - (part.byteOffset ?? 0))) throw invalid();
  }
  let total = 0;
  for (const accessor of json.accessors ?? []) {
    if (!count(accessor.count, 3_000_000) || !count(accessor.bufferView, json.bufferViews.length - 1) ||
        (total += accessor.count) > 12_000_000 || accessor.sparse) throw invalid();
  }
  for (const image of json.images ?? []) {
    if (!count(image.bufferView, json.bufferViews.length - 1) || !['image/png', 'image/jpeg', 'image/webp'].includes(image.mimeType))
      throw invalid();
  }
  const seen = new Set<number>();
  function visit(index: number, depth: number) {
    if (depth > 96 || !count(index, json.nodes.length - 1) || seen.has(index)) throw invalid();
    seen.add(index);
    for (const next of json.nodes[index].children ?? []) visit(next, depth + 1);
  }
  if (json.scenes.length > 32) throw invalid();
  for (const scene of json.scenes) {
    seen.clear();
    for (const index of scene.nodes ?? []) visit(index, 0);
  }
}

// FBX 7.5 widened record offsets to 64 bits. Bound each node and its
// uncompressed arrays, even if a tiny compressed file advertises a huge mesh.
function checkFBX(data: DataView, onNode?: FBXNodeVisitor) {
  const header = new TextDecoder().decode(new Uint8Array(data.buffer, 0, 23));
  const version = data.getUint32(23, true);
  if (header !== 'Kaydara FBX Binary  \0\x1a\0' || version < 6400 || version >= 8000) throw invalid();
  const wide = version >= 7500;
  const width = wide ? 25 : 13;
  let cursor = 27, nodes = 0, expanded = 0, properties = 0, geometry = false;
  const sizes: Record<string, number> = { Y: 2, C: 1, I: 4, F: 4, D: 8, L: 8 };
  const arrays: Record<string, number> = { b: 1, c: 1, i: 4, f: 4, d: 8, l: 8 };
  function uint(big = false) {
    if (cursor + (big ? 8 : 4) > data.byteLength) throw invalid();
    const n = data.getUint32(cursor, true);
    cursor += 4;
    if (big && uint() !== 0) throw invalid();
    return n;
  }
  function visit(limit: number, depth: number): boolean {
    if (cursor + width > limit || depth > 96 || ++nodes > 150_000) throw invalid();
    const end = uint(wide), entries = uint(wide), size = uint(wide);
    const length = data.getUint8(cursor++);
    if (!end) return false;
    if (end <= cursor - width || end > limit || cursor + length + size > end ||
        (properties += entries) > 500_000) throw invalid();
    const name = new TextDecoder().decode(new Uint8Array(data.buffer, cursor, length));
    if (['__proto__', 'constructor', 'prototype'].includes(name)) throw invalid();
    if (name === 'Geometry') geometry = true;
    onNode?.(name, cursor);
    cursor += length;
    const next = cursor + size;
    for (let i = 0; i < entries; i++) {
      if (cursor >= next) throw invalid();
      const type = String.fromCharCode(data.getUint8(cursor++));
      if (sizes[type]) cursor += sizes[type];
      else if (type === 'R' || type === 'S') {
        const bytes = uint();
        cursor += bytes;
      } else if (arrays[type]) {
        const n = uint(), encoding = uint(), compressed = uint(), bytes = n * arrays[type];
        if (encoding > 1 || n > 4_000_000 || (expanded += bytes) > 96 * 1024 * 1024) throw invalid();
        cursor += encoding === 0 ? bytes : compressed;
      } else throw invalid();
    }
    if (cursor !== next) throw invalid();
    while (cursor < end && visit(end, depth + 1)) { /* children */ }
    if (cursor !== end) throw invalid();
    return true;
  }
  while (cursor + width <= data.byteLength && visit(data.byteLength, 0)) { /* top-level records */ }
  if (!geometry) throw invalid();
}
