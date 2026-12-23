import { ServiceFailure } from '../serviceFailure.ts';

const block = 512 * 1024;
const maxFile = 32 * 1024 * 1024;

export interface VehiclePackages {
  h5: ArrayBuffer;
  src: ArrayBuffer;
  modelParam: Record<string, unknown>;
}

type Cursor = { transfer_id: string; offset: number };
type Part = Cursor & {
  h5_size: number; src_size: number; chunk: string;
  modelParam: VehiclePackages['modelParam'];
};

export const packageProblems = {
  transfer: '素材下载编号或分片顺序不一致',
  size: '素材包大小无效或在下载中发生变化',
  model: '车型编号无效',
  year: '车型年款无效',
  changedModel: '下载过程中车型参数发生变化',
  chunk: '素材分片不完整或编码无效',
  viewer: '查看器压缩包格式无效',
  source: '车辆模型压缩包格式无效',
  expired: '素材下载已过期，请重新下载',
  conflict: '下载进度与后端不一致，请重新下载',
  forbidden: '未获车模素材权限，请检查后端授权',
  invalid_response: '后端响应不完整，请检查后端版本与连接',
  unsupported: '后端不支持此下载方式，请检查后端版本',
  unavailable: '未能从后端取得素材，请检查后端连接并重试',
} as const;

export class PackageFailure extends ServiceFailure {
  readonly problem: keyof typeof packageProblems;
  readonly part?: number;
  constructor(problem: keyof typeof packageProblems, part?: number) {
    super('response');
    this.problem = problem;
    this.part = part;
  }
}

// Older backends can send a numeric car identifier. Never coerce objects, rounded
// integers or booleans, and preserve significant leading zeros in text identifiers.
export function packageModel(model: VehiclePackages['modelParam'] | undefined, part?: number) {
  const car = model?.carType;
  const carType = typeof car === 'number' && Number.isSafeInteger(car) && car > 0 ? String(car) : car;
  if (typeof carType !== 'string' || !carType.trim()) throw new PackageFailure('model', part);
  // The legacy, unchunked response can omit the year.
  const year = model?.year;
  const validYear = typeof year === 'string' ? year.trim() : typeof year === 'number' && year > 0 && Number.isSafeInteger(year);
  if (part && !validYear) throw new PackageFailure('year', part);
  return { ...model, carType };
}

// The wire schema is a flat map of strings and numbers. Native JSON bridges
// can reorder fields independently on every page, so compare keys and values.
function sameModel(a: VehiclePackages['modelParam'], b: VehiclePackages['modelParam']) {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && a[key] === b[key]);
}

const size = (n: number) => Number.isSafeInteger(n) && n >= 2 && n <= maxFile;

function decode(value: string, length: number, part: number) {
  if (typeof value !== 'string' || value.length !== 4 * Math.ceil(length / 3)) throw new PackageFailure('chunk', part);
  let data: string;
  try { data = atob(value); } catch { throw new PackageFailure('chunk', part); }
  if (data.length !== length) throw new PackageFailure('chunk', part);
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = data.charCodeAt(i);
  return out;
}

function supported(buffer: ArrayBuffer) {
  const [a, b] = new Uint8Array(buffer, 0, 2);
  return a === 80 && b === 75 || a === 31 && b === 139;
}

// One cursor over two packages. Write directly to the destination buffers, including
// a page crossing the file boundary. A partial response never reaches the model cache.
export async function assemblePackages(read: (cursor?: Cursor) => Promise<unknown>, signal?: AbortSignal): Promise<VehiclePackages> {
  let offset = 0, id = '', result: VehiclePackages | undefined;
  for (;;) {
    signal?.throwIfAborted();
    const part = await read(offset === 0 ? undefined : { transfer_id: id, offset }) as Part;
    signal?.throwIfAborted();
    const page = offset / block + 1;
    if (!part || typeof part.transfer_id !== 'string' || !/^[0-9a-f]{32}$/.test(part.transfer_id)
        || part.offset !== offset || result && part.transfer_id !== id) throw new PackageFailure('transfer', page);
    if (!size(part.h5_size) || !size(part.src_size) || result &&
        (result.h5.byteLength !== part.h5_size || result.src.byteLength !== part.src_size)) throw new PackageFailure('size', page);
    const modelParam = packageModel(part.modelParam, page);
    if (result && !sameModel(modelParam, result.modelParam)) throw new PackageFailure('changedModel', page);
    const end = part.h5_size + part.src_size;
    if (end <= offset) throw new PackageFailure('size', page);
    const chunk = decode(part.chunk, Math.min(block, end - offset), page);
    if (!result) {
      id = part.transfer_id;
      result = { h5: new ArrayBuffer(part.h5_size), src: new ArrayBuffer(part.src_size), modelParam };
    }
    const head = Math.max(0, Math.min(chunk.length, part.h5_size - offset));
    if (head) new Uint8Array(result.h5, offset, head).set(chunk.subarray(0, head));
    if (head < chunk.length) new Uint8Array(result.src, offset + head - part.h5_size, chunk.length - head).set(chunk.subarray(head));
    offset += chunk.length;
    if (offset === end) {
      if (!supported(result.h5)) throw new PackageFailure('viewer');
      if (!supported(result.src)) throw new PackageFailure('source');
      return result;
    }
  }
}
