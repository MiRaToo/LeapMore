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
const invalid = () => new ServiceFailure('response');
const size = (n: number) => Number.isSafeInteger(n) && n >= 2 && n <= maxFile;

function decode(value: string, length: number) {
  if (typeof value !== 'string' || value.length !== 4 * Math.ceil(length / 3)) throw invalid();
  let data: string;
  try { data = atob(value); } catch { throw invalid(); }
  if (data.length !== length) throw invalid();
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
    if (!part || typeof part.transfer_id !== 'string' || !/^[0-9a-f]{32}$/.test(part.transfer_id)
        || part.offset !== offset || !size(part.h5_size) || !size(part.src_size)
        || typeof part.modelParam?.carType !== 'string' || !part.modelParam.carType.trim()
        || !part.modelParam.year) throw invalid();
    const end = part.h5_size + part.src_size;
    if (end <= offset) throw invalid();
    const chunk = decode(part.chunk, Math.min(block, end - offset));
    if (!result) {
      id = part.transfer_id;
      result = { h5: new ArrayBuffer(part.h5_size), src: new ArrayBuffer(part.src_size), modelParam: part.modelParam };
    } else if (part.transfer_id !== id || result.h5.byteLength !== part.h5_size || result.src.byteLength !== part.src_size
        || JSON.stringify(part.modelParam) !== JSON.stringify(result.modelParam)) throw invalid();
    const head = Math.max(0, Math.min(chunk.length, part.h5_size - offset));
    if (head) new Uint8Array(result.h5, offset, head).set(chunk.subarray(0, head));
    if (head < chunk.length) new Uint8Array(result.src, offset + head - part.h5_size, chunk.length - head).set(chunk.subarray(head));
    offset += chunk.length;
    if (offset === end) {
      if (!supported(result.h5) || !supported(result.src)) throw invalid();
      return result;
    }
  }
}
