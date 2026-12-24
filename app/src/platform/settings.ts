import { Capacitor, registerPlugin } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';

export type AppIcon = 'simple' | 'original';
export type BluetoothAvailability = 'ready' | 'off' | 'unauthorized' | 'unsupported' | 'unavailable';
export interface BluetoothCheck {
  state: BluetoothAvailability;
  permission?: 'granted' | 'requestable' | 'settings';
  permissionKind?: 'nearby' | 'location';
  locationEnabled?: boolean;
}

export interface AndroidBackgroundCheck {
  manufacturer: string;
  brand: string;
  sdk: number;
  release: string;
  notifications: boolean;
  timeoutNotifications: boolean;
  batteryUnrestricted: boolean;
  backgroundRestricted: boolean | null;
  powerSave: boolean;
  recording: boolean;
  recordingType?: 'specialUse' | 'dataSync';
}

type CachedExport = { name: string; token: string; bytes: number };
export const nativeSettings = registerPlugin<{
  getAppIcon(): Promise<{ icon: AppIcon; canChange: boolean }>;
  setAppIcon(options: { icon: AppIcon }): Promise<void>;
  setEdgeBackEnabled(options: { enabled: boolean }): Promise<void>;
  setSystemBarAppearance(options: { dark: boolean; darkStatus: boolean; top: string; bottom: string }): Promise<void>;
  open(options: { target: string }): Promise<void>;
  openRelease(options: { url: string }): Promise<void>;
  downloadPackage(options: { url: string }): Promise<{ saved: boolean }>;
  diagnosticEnvironment(): Promise<{
    os: string; sdk: number; webViewVersion?: string; internetPermission?: boolean; activeNetwork?: boolean; networkInfoError?: number;
    wifi?: boolean; cellular?: boolean; ethernet?: boolean; vpn?: boolean; validated?: boolean; captivePortal?: boolean;
  }>;
  checkBluetooth(options?: { request: boolean }): Promise<BluetoothCheck>;
  checkBackground(): Promise<AndroidBackgroundCheck>;
  openLeapmotorApp(): Promise<void>;
  openAmap(options: { app: string; web: string }): Promise<void>;
  saveRewardImage(): Promise<{ saved: boolean }>;
  saveText(options: { name: string; text: string }): Promise<{ saved: boolean }>;
  saveCsv(options: { name: string; text: string }): Promise<{ saved: boolean }>;
  saveTripFile(options: CachedExport): Promise<{ saved: boolean }>;
  saveModelFile(options: CachedExport): Promise<{ saved: boolean }>;
}>('LeapSettings');

const trackFileName = /^leapmore-track-[0-9]{8}-[0-9]{6}\.(?:csv|png)$/;
const pngHeader = [137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82];

export async function saveRecordsCsv(name: string, text: string, signal?: AbortSignal): Promise<boolean> {
  if (!name.endsWith('.csv')) throw new Error('CSV 文件名无效');
  return saveTextFile(name, text, signal);
}

export async function saveTripImage(name: string, png: Blob, signal?: AbortSignal): Promise<boolean> {
  signal?.throwIfAborted();
  if (!trackFileName.test(name) || !name.endsWith('.png') || png.type !== 'image/png' || png.size < 45) {
    throw new Error('行程图片名称或格式无效');
  }
  const header = new Uint8Array(await png.slice(0, pngHeader.length).arrayBuffer());
  signal?.throwIfAborted();
  if (!pngHeader.every((v, i) => header[i] === v)) throw new Error('行程图片格式无效');
  if (nativeTripExport()) return saveCachedFile('saveTripFile', name, png, signal);
  return download(name, png);
}

function nativeTripExport() {
  return Capacitor.getPlatform() === 'ios' || Capacitor.getPlatform() === 'android';
}

// Android persists picker calls across activity destruction. Only send metadata,
// with the bytes staged in bounded chunks in the application's private cache.
async function saveCachedFile(method: 'saveTripFile' | 'saveModelFile', name: string, blob: Blob, signal?: AbortSignal): Promise<boolean> {
  const token = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
  const file = { directory: Directory.Cache, path: 'leapmore-export-' + token + name.slice(-4) };
  const chunkSize = 192 * 1024;
  try {
    for (let offset = 0; offset < blob.size; offset += chunkSize) {
      signal?.throwIfAborted();
      const part = blob.slice(offset, offset + chunkSize);
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const url = String(reader.result);
          resolve(url.slice(url.indexOf(',') + 1));
        };
        reader.onerror = reader.onabort = () => reject(reader.error ?? new Error('无法读取导出文件'));
        reader.readAsDataURL(part);
      });
      signal?.throwIfAborted();
      if (offset === 0) await Filesystem.writeFile({ ...file, data });
      else await Filesystem.appendFile({ ...file, data });
    }
    signal?.throwIfAborted();
    // Once the picker opens, only the user's system-level choice determines the result.
    return (await nativeSettings[method]({ name, token, bytes: blob.size })).saved;
  } finally {
    await Filesystem.deleteFile(file).catch(() => {});
  }
}

const binaryFbx = new TextEncoder().encode('Kaydara FBX Binary  \x00\x1a\x00');

export async function saveModelFile(name: string, file: Blob, signal: AbortSignal): Promise<boolean> {
  signal.throwIfAborted();
  const glb = name.endsWith('.glb');
  const zip = name.endsWith('.zip');
  const validType = zip ? file.type === 'application/zip'
    : file.type === 'application/octet-stream' || glb && file.type === 'model/gltf-binary';
  if (!/^leapmore-model-[0-9]{8}-[0-9]{6}\.(?:fbx|glb|zip)$/.test(name) ||
      file.size > (zip ? 65 : 32) * 1024 * 1024 || file.size < (zip ? 30 : glb ? 24 : 28) || !validType) {
    throw new Error('模型文件名、类型或大小无效');
  }
  const header = new Uint8Array(await file.slice(0, binaryFbx.length).arrayBuffer());
  signal.throwIfAborted();
  const view = new DataView(header.buffer);
  if (zip) {
    if (view.getUint32(0, true) !== 0x04034b50) throw new Error('模型包格式无效');
  } else if (glb) {
    const jsonLength = view.getUint32(12, true);
    if (view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2 ||
        view.getUint32(8, true) !== file.size || file.size % 4 || view.getUint32(16, true) !== 0x4e4f534a ||
        !jsonLength || jsonLength % 4 || jsonLength > file.size - 20) throw new Error('GLB 模型格式无效');
  } else if (!binaryFbx.every((byte, i) => header[i] === byte)) throw new Error('FBX 模型格式无效');
  if (nativeTripExport() || Capacitor.getPlatform() === 'openharmony') return saveCachedFile('saveModelFile', name, file, signal);
  return download(name, file);
}

export async function saveArchiveFile(name: string, file: Blob, signal: AbortSignal) {
  if (!/^leapmore-archive-[0-9]{8}-[0-9]{6}\.txt$/.test(name) || !file.size || file.type !== 'text/plain;charset=utf-8') {
    throw new Error('档案文件无效');
  }
  signal.throwIfAborted();
  if (nativeTripExport() || Capacitor.getPlatform() === 'openharmony' && harmonyArchiveCache()) {
    return saveCachedFile('saveTripFile', name, file, signal);
  }
  // Old Harmony bridges expose saveText and may already have Filesystem.
  if (Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('LeapSettings')) {
    const text = await file.text();
    signal.throwIfAborted();
    return saveTextFile(name, text, signal);
  }
  return download(name, file);
}

function harmonyArchiveCache() {
  // Capacitor's JS proxy exposes a callable for every property, even missing
  // methods. Check the native registration before opening any picker. A user
  // cancellation or a failed copy must never result in a second prompt.
  type Header = { name: string; methods: { name: string }[] };
  const headers = (Capacitor as typeof Capacitor & { PluginHeaders?: Header[] }).PluginHeaders;
  const has = (plugin: string, method: string) =>
    headers?.find(h => h.name === plugin)?.methods.some(m => m.name === method);
  return has('LeapSettings', 'saveTripFile') &&
    ['writeFile', 'appendFile', 'deleteFile'].every(method => has('Filesystem', method));
}

export async function saveTextFile(name: string, text: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const track = name.startsWith('leapmore-track-');
  if (!/^[a-zA-Z0-9_-]+\.(?:csv|txt)$/.test(name) || typeof text !== 'string' || track && (!trackFileName.test(name) || !text)) {
    throw new Error('文件名或文本无效');
  }
  const plain = name.endsWith('.txt');
  if (track && nativeTripExport()) return saveCachedFile('saveTripFile', name, new Blob([text], { type: 'text/csv;charset=utf-8' }), signal);
  if (Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('LeapSettings')) {
    return (await (plain ? nativeSettings.saveText({ name, text }) : nativeSettings.saveCsv({ name, text }))).saved;
  }
  return download(name, new Blob([text], { type: plain ? 'text/plain;charset=utf-8' : 'text/csv;charset=utf-8' }));
}

function download(name: string, file: Blob): boolean {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  try {
    document.body.append(link);
    link.click();
    return true;
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
}
