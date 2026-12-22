import { strToU8, unzipSync, zipSync } from 'fflate';
import type { VehiclePackages } from '../backend/packages.ts';
import { parsePaintColors, viewerParameters, zipName, type PaintColor } from './modelCatalog.ts';
import { validateLocalGeometry } from './modelGeometry.ts';

export const maxGeometry = 32 * 1024 * 1024;
export const maxBundle = 65 * 1024 * 1024;
const maxExpanded = 180_000_000;
const bundleKind = 'LeapMore.vehicle-model';
export type ModelFormat = 'glb' | 'fbx' | 'zip';
export type ModelFile = { bytes: ArrayBuffer; format: ModelFormat };
export type PreparedModel = {
  bytes: ArrayBuffer; format: 'glb' | 'fbx'; colors: PaintColor[]; defaultColor: string;
  model?: string; year?: string; config?: string;
};

const invalid = () => new Error('不是完整的 LeapMore 车模包，请重新导出后再试。');
const text = (a: Uint8Array) => new TextDecoder('utf-8', { fatal: true }).decode(a);
const filename = (value: string) => /^[\p{L}\p{N} ()（）+._-]{1,96}$/u.test(value) && value !== '.' && value !== '..';
const buffer = (bytes: Uint8Array) => bytes.buffer instanceof ArrayBuffer &&
  bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : Uint8Array.from(bytes).buffer;

// Keep the two original archives byte-for-byte. Keep only display parameters,
// never manifest URLs, request headers, identifiers or the local wrap/paint.
function displayParams(model: VehiclePackages['modelParam']) {
  const out: Record<string, string | number> = {};
  if (!model || typeof model !== 'object' || Array.isArray(model)) throw invalid();
  for (const key of ['carType', 'year', 'carTypeCode', 'alias', 'seat', 'roofColor', 'colorCode', 'theme', 'sdkVersion', 'radius', 'offset']) {
    const value = model[key];
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
    else if (typeof value === 'string' && filename(value)) out[key] = value;
  }
  if (typeof out.carType !== 'string' || !out.carType.trim() || !out.year) throw invalid();
  return out;
}

function archiveBytes(buffer: ArrayBuffer) {
  const bytes = new Uint8Array(buffer);
  if (bytes.length > maxGeometry || bytes.length < 4 ||
      !(bytes[0] === 80 && bytes[1] === 75 || bytes[0] === 31 && bytes[1] === 139)) throw invalid();
  return bytes;
}

async function digest(bytes: Uint8Array) {
  const hash = await crypto.subtle.digest('SHA-256', buffer(bytes));
  return Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, '0')).join('');
}

export async function packVehicleModel(packages: VehiclePackages): Promise<Blob> {
  const viewer = archiveBytes(packages.h5), assets = archiveBytes(packages.src);
  const manifest = { kind: bundleKind, version: 1, modelParam: displayParams(packages.modelParam),
    h5: await digest(viewer), src: await digest(assets) };
  const zip = zipSync({ 'manifest.json': strToU8(JSON.stringify(manifest)), 'h5.zip': viewer, 'src.zip': assets }, { level: 0 });
  if (zip.byteLength > maxBundle) throw invalid();
  return new Blob([buffer(zip)], { type: 'application/zip' });
}

// Only allow the three stored (uncompressed) members we write. The inner
// archives may be zip files with or without a transport gzip wrapper.
export async function readVehicleModel(file: ArrayBuffer): Promise<VehiclePackages> {
  if (file.byteLength > maxBundle || file.byteLength < 30) throw invalid();
  const allowed = new Set(['manifest.json', 'h5.zip', 'src.zip']);
  const entries = unzipSync(new Uint8Array(file), { filter(entry) {
    if (!allowed.delete(entry.name) || entry.compression !== 0 || entry.size !== entry.originalSize ||
        entry.size > (entry.name === 'manifest.json' ? 8192 : maxGeometry)) throw invalid();
    return true;
  } });
  if (allowed.size || Object.keys(entries).length !== 3) throw invalid();
  const meta = JSON.parse(text(entries['manifest.json']!));
  if (meta?.kind !== bundleKind || meta.version !== 1 || meta.h5 !== await digest(entries['h5.zip']!) ||
      meta.src !== await digest(entries['src.zip']!)) throw invalid();
  return { h5: buffer(entries['h5.zip']!), src: buffer(entries['src.zip']!), modelParam: displayParams(meta.modelParam) };
}

async function transportData(data: ArrayBuffer) {
  const bytes = archiveBytes(data);
  if (bytes[0] !== 31) return bytes;
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await stream.read();
      if (done) break;
      if ((size += value.length) > maxExpanded) throw invalid();
      parts.push(value);
    }
  } finally { await stream.cancel(); }
  return new Uint8Array(await new Blob(parts).arrayBuffer());
}

// No file is written to a path named by a sender, loaded as HTML/JS or
// passed to the live viewer. Keep this parsing separate from the cloud cache.
async function modelContents(packages: VehiclePackages): Promise<PreparedModel> {
  const params = viewerParameters(packages.modelParam);
  const model = params.get('car')!, year = params.get('year')!;
  const base = (params.get('alias') || model) + '_' + year;
  const dir = base + '/';
  const candidates = new Map<string, Uint8Array>();
  let count = 0, size = 0;
  for (const archive of [packages.h5, packages.src]) {
    const bytes = await transportData(archive);
    if (bytes[0] !== 80 || bytes[1] !== 75) throw invalid();
    const files = unzipSync(bytes, { filter(entry) {
      if (++count > 4096 || (size += entry.originalSize) > maxExpanded) throw invalid();
      const path = zipName(entry.name);
      if (!path.startsWith(dir)) return false;
      const name = path.slice(dir.length);
      if (!name.endsWith('_car.fbx') && !name.endsWith('.csv')) return false;
      if (name.includes('/') || name.includes('..') || !name.startsWith(base + '_') ||
          entry.originalSize > (name.endsWith('.csv') ? 512 * 1024 : maxGeometry) ||
          ![0, 8].includes(entry.compression)) throw invalid();
      return true;
    } });
    for (const [key, data] of Object.entries(files)) candidates.set(zipName(key).slice(dir.length), data);
  }
  const bytes = candidates.get(base + '_full_car.fbx') ?? candidates.get(base + '_starter_car.fbx') ??
    [...candidates].find(([name]) => name.endsWith('_car.fbx'))?.[1];
  if (!bytes) throw new Error('资源中找不到此车型的 3D 模型。');
  const geometry = buffer(bytes);
  validateLocalGeometry('fbx', geometry);
  const paint = candidates.get(base + '_CarPaintConfig.csv');
  const colors = paint ? parsePaintColors(text(paint)).filter(c => c.name.length <= 48 && c.tsp.length <= 32).slice(0, 128) : [];
  const defaultColor = colors.find(c => c.tsp === params.get('color'))?.hex ?? colors[0]?.hex ?? '';
  const configs = [...candidates.keys()].filter(name => /^\d+_\d+_\d+_.+\.csv$/i.test(name.slice(base.length + 1)));
  const trim = params.get('trim');
  const matching = trim ? configs.filter(name => name.endsWith('_' + trim + '.csv')) : [];
  const selected = matching.find(name => name.startsWith(base + '_0_0_')) ??
    (matching.length === 1 ? matching[0] : configs.length === 1 ? configs[0] : undefined);
  const config = selected ? text(candidates.get(selected)!) : undefined;
  return { model, year, colors, defaultColor, format: 'fbx', bytes: geometry,
    config: config && /^id,name,path,active(?:,|\r?\n)/i.test(config) ? config : undefined };
}

export async function prepareModelFile(file: ModelFile): Promise<PreparedModel> {
  if (file.format === 'zip') return modelContents(await readVehicleModel(file.bytes));
  if (file.format !== 'fbx' && file.format !== 'glb') throw invalid();
  validateLocalGeometry(file.format, file.bytes);
  return { ...file, format: file.format, colors: [], defaultColor: '' };
}

export async function selectedModelFile(file: File): Promise<ModelFile> {
  const format = file.name.split('.').at(-1)?.toLowerCase();
  if (format !== 'zip' && format !== 'fbx' && format !== 'glb') throw new Error('请选择完整车模包 ZIP、二进制 FBX 或 GLB 文件。');
  if (!file.size || file.size > (format === 'zip' ? maxBundle : maxGeometry))
    throw new Error('文件为空或过大。完整车模包最大 65 MB，单模型最大 32 MB。');
  return { format, bytes: await file.arrayBuffer() };
}
