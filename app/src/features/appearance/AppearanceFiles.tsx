import { Capacitor } from '@capacitor/core';
import { useEffect, useRef, useState } from 'react';
import { saveModelFile } from '../../platform/settings';
import { Seg, Sheet, SheetButtons } from '../../ui/components';
import { Icon } from '../../ui/Icon';
import { useModelContext } from '../context';
import type { useVehicleVisual } from './VehicleModel';
import type { ModelFile } from '../../data/cloud/modelBundle';
import './files.css';

async function photoData(file: File) {
  if (!file.size || file.size > 16 * 1024 * 1024) throw new Error('请选择不超过 16 MB 的图片。');
  const head = new Uint8Array(await file.slice(0, 32).arrayBuffer());
  const tag = (i: number, n: number) => String.fromCharCode(...head.slice(i, i + n));
  const type = head[0] === 255 && head[1] === 216 && head[2] === 255 ? 'image/jpeg' :
    head[0] === 137 && tag(1, 3) === 'PNG' ? 'image/png' : tag(0, 4) === 'RIFF' && tag(8, 4) === 'WEBP' ? 'image/webp' :
    tag(4, 4) === 'ftyp' && ['heic', 'heix', 'mif1', 'hevc'].includes(tag(8, 4)) ? 'image/heic' : '';
  if (!type) throw new Error('请选择 JPG、PNG、WebP 或系统支持的 HEIC 照片。');
  const url = URL.createObjectURL(file.slice(0, file.size, type));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const w = image.naturalWidth, h = image.naturalHeight;
    if (!w || !h || w * h > 48_000_000) throw new Error();
    const scale = Math.min(1, 1920 / Math.max(w, h));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error();
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    // Normalize orientation and remove metadata (including camera GPS).
    const normalized = canvas.toDataURL(type === 'image/jpeg' || type === 'image/heic' ? 'image/jpeg' : 'image/webp', .94);
    if (!normalized.startsWith('data:image/')) throw new Error();
    return normalized;
  } catch { throw new Error('无法解码这张图片，请换用尺寸较小的 JPG 或 PNG。'); }
  finally { URL.revokeObjectURL(url); }
}

function modelFileName(extension: string) {
  const now = new Date();
  const digits = (n: number) => String(n).padStart(2, '0');
  return 'leapmore-model-' + now.getFullYear() + digits(now.getMonth() + 1) + digits(now.getDate()) +
    '-' + digits(now.getHours()) + digits(now.getMinutes()) + digits(now.getSeconds()) + '.' + extension;
}

type Props = { visual: ReturnType<typeof useVehicleVisual>; activate: () => void };
export function AppearanceFiles({ visual, activate }: Props) {
  const m = useModelContext();
  const { files } = visual;
  const photo = visual.mode === '2d';
  const slot = photo ? 'photo' : 'model';
  const { selection, usesModel } = files;
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState('');
  const [remove, setRemove] = useState(false);
  const action = useRef<AbortController>();
  useEffect(() => () => { action.current?.abort(); }, []);
  const available = !!m.vehicleId && !m.expired && !files.pending;
  const cloudExport = !!m.client && !visual.mediaDenied && !m.simulated && !visual.noModel && !visual.autoPicture;
  async function run(message: string, work: (signal: AbortSignal) => Promise<string>) {
    if (action.current || !available) return;
    const job = action.current = new AbortController();
    setBusy(message);
    setNote('');
    try {
      const result = await work(job.signal);
      if (!job.signal.aborted) setNote(result);
    } catch (error) {
      if (!job.signal.aborted) {
        const detail = error instanceof Error && /^[\u3400-\u9fff]/.test(error.message) && error.message.length < 100 ? error.message : '';
        setNote(detail || (photo ? '图片导入失败，请检查文件及可用空间。' : '车模处理失败，请检查文件、授权或可用空间。'));
      }
    } finally {
      if (action.current === job) { action.current = undefined; setBusy(''); }
    }
  }
  async function load(file: File) {
    await run(photo ? '正在处理图片…' : '正在校验车模…', async signal => {
      if (photo) {
        const image = await photoData(file);
        await files.save('photo', image, undefined, signal);
        activate();
        return '已设为本车图片，保存在本机。';
      }
      const { prepareModelFile, selectedModelFile } = await import('../../data/cloud/modelBundle');
      const input = await selectedModelFile(file);
      const model = await prepareModelFile(input);
      signal.throwIfAborted();
      const { parseLocalScene, disposeLocalScene } = await import('./ImportedModel');
      // A bad replacement must not erase the previous model.
      const scene = await parseLocalScene(model.format, model.bytes, model.config);
      disposeLocalScene(scene);
      await files.save('model', input, model, signal);
      activate();
      return '已设为本车的 3D 外观。';
    });
  }
  async function exportModel(signal: AbortSignal) {
    let extension: ModelFile['format'] = 'zip';
    let file: Blob;
    if (usesModel) {
      const original = await files.originalFile();
      extension = original.format;
      if (extension === 'zip') {
        const { packVehicleModel, readVehicleModel } = await import('../../data/cloud/modelBundle');
        file = await packVehicleModel(await readVehicleModel(original.bytes));
      } else file = new Blob([original.bytes], { type: extension === 'fbx' ? 'application/octet-stream' : 'model/gltf-binary' });
    } else {
      if (!m.client || !cloudExport) throw new Error('当前没有可导出的官方车模。');
      const { packVehicleModel } = await import('../../data/cloud/modelBundle');
      const packages = await m.client.get3DPackages(m.vehicleId, undefined, signal);
      signal.throwIfAborted();
      file = await packVehicleModel(packages);
    }
    signal.throwIfAborted();
    const saved = await saveModelFile(modelFileName(extension), file, signal);
    return saved ? extension === 'zip' ? '已导出完整车模包，不含个人车衣。' : '已导出原始模型文件。' : '已取消保存。';
  }
  return <div className="c3d-sec vehicle-files">
    {!photo && selection.model && <Seg label="3D 模型来源" current={usesModel ? 'imported' : 'auto'}
      options={[[ 'auto', '自动获取' ], [ 'imported', '已导入车模' ]] as const}
      disabled={!!busy} choose={which => void run('正在切换…', async () => {
        await files.change('model', { active: which === 'imported' });
        activate();
        return '';
      })} />}
    <div className="file-actions">
      <label className="btn secondary sm" aria-disabled={!available || !!busy}>
        <Icon name="plus" size={16} />{photo ? '导入图片' : '导入车模'}
        <input type="file" aria-label={photo ? '导入 2D 图片' : '导入 3D 车模'}
          accept={photo ? 'image/*' : Capacitor.isNativePlatform() ? undefined : '.zip,.fbx,.glb'}
          disabled={!available || !!busy} onChange={event => {
            const selected = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (selected) void load(selected);
          }} />
      </label>
      {!photo && <button className="btn secondary sm" type="button" disabled={!available || !!busy || !usesModel && !cloudExport}
        onClick={() => void run(usesModel ? '正在准备文件…' : '正在提取完整车模包…', exportModel)}>
        <Icon name="download" size={16} />导出车模
      </button>}
      {selection[slot] && <button type="button" className="iconbtn" disabled={!!busy} aria-label={photo ? '删除导入的图片' : '删除导入的车模'}
        onClick={() => setRemove(true)}><Icon name="trash" size={17} /></button>}
    </div>
    <p className="market-note">{photo ? '图片仅用于这辆车的本机外观，支持透明 PNG。' :
      usesModel && files.model?.format === 'fbx' && files.model.model ?
        (files.model.year ?? '') + ' ' + files.model.model + ' · ' + files.model.colors.length + ' 款随包车漆，仅改变本机外观。' :
      usesModel ? '单独的模型文件不包含官方车漆表，可切回自动获取。' :
      '可导入车模包 ZIP、FBX 或 GLB。官方模型联网导出，包含原车型的资源和车漆表，不含个人车衣。'}</p>
    {!photo && !usesModel && !cloudExport && <p className="market-note">{visual.mediaDenied ? '后端未授权车图和媒体。' :
      m.simulated ? '演示车辆可导入本机车模。' : '当前车辆没有可导出的官方车模。'}</p>}
    {(busy || note) && <div className="file-note" role="status">{busy || note}
      {busy && <button type="button" className="link" onClick={() => action.current?.abort()}>取消</button>}</div>}
    {remove && <Sheet title={photo ? '删除本机导入图片？' : '删除本机导入车模？'} close={() => setRemove(false)}>
      <p className="confirm-desc">仅移除本车导入的文件。原有外观和个人车衣会保留。</p>
      <SheetButtons cancel={() => setRemove(false)} danger label="删除" action={() => {
        setRemove(false);
        void run('正在移除…', async () => { await files.remove(slot); activate(); return '已删除导入文件。'; });
      }} />
    </Sheet>}
  </div>;
}
