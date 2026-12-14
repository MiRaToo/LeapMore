import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Sheet } from '../../ui/components';
import { useModelContext } from '../context';
import garage from './garage.svg';

export function ParkingPhoto({ close }: { close: () => void }) {
  const m = useModelContext();
  const cache = useQueryClient();
  const allowed = m.canSee('location');
  const photo = useQuery({
    queryKey: ['cloud', 'parking-photo', m.profileScope, m.vehicleId],
    queryFn: () => m.client!.getParkingPhoto(m.vehicleId),
    enabled: !!m.client && allowed, retry: false, gcTime: 0,
  });
  // Keep the chosen photo in memory only, scoped to the current account and car.
  const localKey = ['parking-preview', m.profileScope, m.vehicleId];
  const { data: file } = useQuery({ queryKey: localKey, queryFn: (): File | null => null, enabled: false });
  const [preview, setPreview] = useState('');
  const [error, setError] = useState('');
  const [failed, setFailed] = useState('');
  const [zoom, setZoom] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const view = useRef<HTMLDivElement>(null);
  const remote = photo.data?.url?.startsWith('https://') ? photo.data.url : '';
  const source = allowed ? preview || remote || (m.simulated ? garage : '') : '';
  const visible = source && failed !== source;
  const title = preview ? '本机照片' : m.simulated ? 'B1 层 · C 区 036 号' : m.name;
  const zoomLabel = zoom ? '还原' : '放大';

  useEffect(() => {
    if (!file || !allowed) { setPreview(''); return; }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file, allowed]);
  useLayoutEffect(() => {
    const el = view.current;
    if (!el) return;
    el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2;
    el.scrollTop = (el.scrollHeight - el.clientHeight) / 2;
  }, [zoom]);

  function choose(next: File | null) {
    if (next && !/^image\/(jpeg|png|webp|avif)$/.test(next.type)) {
      setError('请选择 JPG、PNG、WebP 或 AVIF 图片。');
      return;
    }
    setError(''); setZoom(false); setFailed('');
    cache.setQueryData(localKey, next);
  }
  return <Sheet close={close} title="驻车照片" showClose className="parking-photo-sheet">
    {visible ? <>
      <div className="parking-view" ref={view} data-zoom={zoom || undefined}>
        <button type="button" aria-label={zoomLabel + '驻车照片'} aria-pressed={zoom} onClick={() => setZoom(!zoom)}>
          <img alt={preview ? '本机选择的驻车照片' : m.simulated ? '模拟停车场，B1 层 C 区 036 号' : '车辆驻车照片'}
            src={source} referrerPolicy="no-referrer" onError={() => {
              if (preview) { choose(null); setError('无法显示这张照片，请换一张。'); }
              else setFailed(source);
            }} />
        </button>
      </div>
      <div className="parking-heading"><h3>{title}</h3>
        <button type="button" className="link" onClick={() => setZoom(!zoom)}>{zoomLabel}</button></div>
      {m.simulated && !preview && <p className="parking-description">世纪公园 · 模拟停车场景</p>}
    </> : <p className="confirm-desc" role="status">{!allowed ? '车辆定位未授权。' : photo.isFetching ? '正在读取驻车照片…'
      : failed || photo.isError ? '驻车照片暂时无法加载。' : '当前数据源暂无驻车照片。'}</p>}
    {allowed && <>
      <p className="parking-note" role="status">{error || '本机照片仅供临时预览，不会上传。'}</p>
      <input type="file" hidden ref={input} accept="image/jpeg,image/png,image/webp,image/avif" onChange={event => {
        const next = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (next) choose(next);
      }} />
      <div className="confirm-btns">
        {preview && <button type="button" className="btn ghost" onClick={() => choose(null)}>{m.simulated ? '恢复示例' : '移除预览'}</button>}
        <button type="button" className="btn accent" onClick={() => input.current?.click()}>{preview ? '更换照片' : '选择本机照片'}</button>
      </div>
    </>}
  </Sheet>;
}
