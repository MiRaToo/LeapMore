import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { unproject } from './amapProjection';

type Viewport = { zoom: number; x: number; y: number; width: number; height: number };
const padding = 192;
const grid = 64;
const imageLimit = 1024;
// At the service's maximum zoom, scale=2 no longer doubles the rendering zoom.
const maxRequestZoom = 16;

function imagePlacement(image: Viewport, view: Viewport) {
  const scale = 2 ** (view.zoom - image.zoom);
  return { left: image.x * scale - view.x, top: image.y * scale - view.y,
    width: image.width * scale, height: image.height * scale };
}

function covers(image: ReturnType<typeof imagePlacement>, view: Viewport) {
  return image.left <= 0 && image.top <= 0 && image.left + image.width >= view.width && image.top + image.height >= view.height;
}

function staticMapUrl(image: Viewport, apiKey: string) {
  const [lat, lon] = unproject(image.x + image.width / 2, image.y + image.height / 2, image.zoom);
  const params = new URLSearchParams({ key: apiKey, location: `${lon.toFixed(6)},${lat.toFixed(6)}`,
    zoom: String(image.zoom), size: `${image.width}*${image.height}`, scale: '2' });
  return 'https://restapi.amap.com/v3/staticmap?' + params;
}

export function AmapWebMap({ apiKey, view, dragging, fallback }: {
  apiKey: string; view: Viewport; dragging: boolean; fallback: ReactNode;
}) {
  const [loaded, setLoaded] = useState<Viewport>();
  const [pending, setPending] = useState<Viewport>();
  const [retryAt, setRetryAt] = useState(0);
  const zoom = Math.min(maxRequestZoom, Math.ceil(view.zoom));
  const scale = 2 ** (zoom - view.zoom);
  const w = view.width * scale, h = view.height * scale;
  const width = Math.min(imageLimit, Math.ceil((w + padding) / grid) * grid);
  const height = Math.min(imageLimit, Math.ceil((h + padding) / grid) * grid);
  const centerX = view.x * scale + w / 2, centerY = view.y * scale + h / 2;
  const x = (width - w >= grid ? Math.round(centerX / grid) * grid : centerX) - width / 2;
  const y = (height - h >= grid ? Math.round(centerY / grid) * grid : centerY) - height / 2;
  const visible = !!loaded && Math.abs(loaded.zoom - view.zoom) <= 1 && covers(imagePlacement(loaded, view), view);
  const awaitingViewport = !visible || loaded?.zoom !== zoom;
  const canRequest = view.width > 0 && view.height > 0 && view.zoom <= maxRequestZoom + 1 && w <= imageLimit && h <= imageLimit;

  useEffect(() => {
    if (dragging || !canRequest || !awaitingViewport || pending) return;
    const timer = window.setTimeout(() => setPending({ zoom, x, y, width, height }), Math.max(300, retryAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [dragging, canRequest, awaitingViewport, pending, retryAt, zoom, x, y, width, height]);

  useEffect(() => {
    if (!pending) return;
    const timer = window.setTimeout(retryLater, 12_000);
    return () => window.clearTimeout(timer);
  }, [pending]);

  function retryLater() {
    setPending(undefined);
    setRetryAt(Date.now() + 60_000);
  }

  return <>
    {!visible && fallback}
    {[loaded, pending].map(image => image && <img key={`${image.zoom}/${image.x}/${image.y}/${image.width}/${image.height}`}
      className="amap-key-image" src={staticMapUrl(image, apiKey)} alt="" draggable={false} referrerPolicy="no-referrer"
      style={{ ...imagePlacement(image, view), visibility: image === loaded && visible ? 'visible' : 'hidden' }}
      onLoad={event => {
        if (image !== pending) return;
        const { naturalWidth, naturalHeight } = event.currentTarget;
        if (naturalWidth !== image.width * 2 || naturalHeight !== image.height * 2) { retryLater(); return; }
        setLoaded(image);
        setPending(undefined);
      }} onError={() => { if (image === pending) retryLater(); }} />)}
  </>;
}
