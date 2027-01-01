import { Capacitor } from '@capacitor/core';
import { marketFamily, vehiclePicture } from '../../data/vehiclePicture';
import type { PictureSource } from '../../data/vehiclePicture';
import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useVehicleFiles } from './useVehicleFiles';
import type { CSSProperties, ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { readDataset, readSetting, saveDataset, saveSetting, updateDataset } from '../../data/localDatabase';
import { useSetting } from '../../data/preferences';
import { failureFacts } from '../../data/serviceFailure';
import { CarModelNotProvided, CarPictureOnly } from '../../data/cloud/LiveClient';
import { demoPaintPreview } from './demoPaints';
import { isReviewC10 } from './c10Review';
import { modelPose } from './modelParts';
import { usePlateTexture } from './usePlateTexture';
import { legacyPlate, type Plate } from './plate';
import { useVehicleControls } from '../vehicle/controls';
import { tireProjection, type TireProjection, type TireView } from './tireView';
import { cloud3DQueryKey, dropCloud3D } from '../../data/cloud/modelCache';
import { startModelTrace } from '../../data/modelDiagnostics';
import { asset, hasLocalCarAssets } from '../../ui/components';
import { Icon } from '../../ui/Icon';
import { saveModelPreview } from '../../ui/modelPreview';
import { useModelContext, useNavigationModel } from '../context';
import type { MarketSelection } from './MarketPicker';
import { canUseBackendPreview, fallbackSource, mayReadPicture, viewerEvent, viewerWait, type ViewerPhase } from './modelFallback';

export type Face = 'front' | 'rear' | 'left' | 'right' | 'top';
const ImportedModel = lazy(() => import('./ImportedModel').then(module => ({ default: module.ImportedModel })));
type Pattern = 'solid' | 'stripe' | 'gradient' | 'carbon' | 'image';
export type Decoration = { kind: Pattern; color: string; endColor?: string; image?: string; x: number; y: number; scale: number; rotation: number; opacity: number };
export const slotCount = 4;
export const defaultGradientEnd = '#0d1218';
export type Wrap = Partial<Record<Face, Decoration | (Decoration | null)[]>>;
export function slotsOf(face: Wrap[Face]): (Decoration | null)[] {
  return Array.isArray(face) ? face : face ? [face] : [];
}
const emptyWrap: Wrap = {};
const sampleTextures = new Map<string, string>();
export const modelScaleRange = { min: 70, max: 120 };
type ModelScales = Record<string, Partial<Record<'2d' | '3d', number>>>;
function scalePercent(value = 100) {
  return Number.isFinite(value) ? Math.max(modelScaleRange.min, Math.min(modelScaleRange.max, Math.round(value))) : 100;
}

export function texture(face: Decoration) {
  if (face.image && face.kind === 'image') return face.image;
  const key = face.kind === 'carbon' ? 'carbon' : face.kind + face.color + (face.kind === 'gradient' ? face.endColor ?? defaultGradientEnd : '');
  const existing = sampleTextures.get(key);
  if (existing) return existing;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = face.color;
  if (face.kind === 'gradient') {
    const gradient = ctx.createLinearGradient(0, 0, 256, 256);
    gradient.addColorStop(0, face.color); gradient.addColorStop(1, face.endColor ?? defaultGradientEnd);
    ctx.fillStyle = gradient;
  }
  ctx.fillRect(0, 0, 256, 256);
  if (face.kind === 'carbon') {
    for (let y = 0; y < 256; y += 8) for (let x = 0; x < 256; x += 8) {
      ctx.fillStyle = ((x + y) / 8) % 2 ? '#2a3037' : '#14181d';
      ctx.fillRect(x, y, 8, 8);
    }
  }
  if (face.kind === 'stripe') {
    ctx.strokeStyle = 'rgba(255,255,255,.72)'; ctx.lineWidth = 5;
    for (let x = -256; x < 256; x += 27) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x + 256, 256); ctx.stroke();
    }
  }
  const result = canvas.toDataURL('image/png');
  if (sampleTextures.size >= 32) sampleTextures.delete(sampleTextures.keys().next().value!);
  sampleTextures.set(key, result);
  return result;
}

function useVisualPreferences() {
  const [mode, setMode] = useSetting<'3d' | '2d'>('visualMode', '3d');
  const [background, setBackground] = useSetting('visualBackground', 'day');
  const [iconsOnly, setIconsOnly] = useSetting('homeTileIconsOnly', true);
  const [quality, setQuality] = useSetting('visualQuality', 'high');
  const { vehicleId: id, cloudKey, mode: accountMode, setToast, colorScheme } = useNavigationModel();
  const vehicleId = accountMode === 'backend' ? cloudKey : id;
  const scene = background === 'auto' ? colorScheme === 'dark' ? 'night' : 'day' : background;
  const queryClient = useQueryClient();
  const key = 'vehicle-wrap:' + vehicleId;
  const legacy = () => accountMode === 'backend' ? emptyWrap : readSetting<Record<string, Wrap>>('wrap', {})[vehicleId] ?? emptyWrap;
  const savedWrap = useQuery({ queryKey: [key], enabled: !!vehicleId, staleTime: Infinity,
    queryFn: async () => (await readDataset<Wrap>(key)) ?? legacy() });
  function setWrap(change: (previous: Wrap) => Wrap) {
    if (!savedWrap.isSuccess) { setToast('车衣尚未读取，请稍后重试'); void savedWrap.refetch(); return; }
    queryClient.setQueryData<Wrap>([key], previous => change(previous ?? emptyWrap));
    void updateDataset<Wrap>(key, previous => change(previous ?? legacy())).catch(() => {
      setToast('车衣未能保存到本机，请检查可用空间');
      void queryClient.invalidateQueries({ queryKey: [key] });
    });
  }
  const [marketByVehicle, setMarketByVehicle] = useSetting<Record<string, MarketSelection>>('visualMarket', {});
  const [sources, setSources] = useSetting<Record<string, PictureSource>>('visualPictureSource', {});
  return { mode, setMode, iconsOnly, setIconsOnly, background, scene, setBackground, quality, setQuality, wrap: savedWrap.data ?? emptyWrap, setWrap, marketByVehicle, setMarketByVehicle, sources, setSources };
}

const Preferences = createContext<ReturnType<typeof useVisualPreferences> | null>(null);
export function VehicleVisualProvider({ children }: { children: ReactNode }) {
  return <Preferences.Provider value={useVisualPreferences()}>{children}</Preferences.Provider>;
}

export function useHomeTileButtons() {
  const { iconsOnly, setIconsOnly } = useContext(Preferences)!;
  return { iconsOnly, setIconsOnly };
}

export function useVehicleScene() {
  const { mode, scene } = useContext(Preferences)!;
  return mode === '3d' ? scene : '2d';
}

export function useVehicleVisual(paused = false, visible = true, diagnostic = false) {
  const m = useModelContext();
  const qc = useQueryClient();
  const { mode: preferredMode, setMode, background, scene, setBackground, quality, setQuality, wrap, setWrap, marketByVehicle, setMarketByVehicle, sources, setSources } = useContext(Preferences)!;
  const mode = diagnostic ? '3d' : preferredMode;
  const pictureKey = JSON.stringify([m.profileScope, m.vehicleId, m.vehicle?.vin]);
  const [scales, setScales] = useSetting<ModelScales>('visualScale', {});
  const scale = diagnostic ? 100 : scalePercent(scales[pictureKey]?.[mode]);
  function setScale(value: number) {
    setScales(previous => ({ ...previous, [pictureKey]: { ...previous[pictureKey], [mode]: scalePercent(value) } }));
  }
  const plateKey = 'model-plate:' + pictureKey;
  const canReadPlate = !!m.vehicleId && !m.expired && !diagnostic && mode === '3d';
  const savedPlate = useQuery({ queryKey: [plateKey], enabled: canReadPlate, staleTime: Infinity,
    queryFn: async () => {
      const saved = await readDataset<Plate | null>(plateKey);
      return saved === undefined ? legacyPlate(readSetting<Record<string, string>>('modelPlates', {})[pictureKey]) : saved;
    } });
  const plate = canReadPlate ? savedPlate.data ?? null : null;
  async function setPlate(value: Plate | null) {
    await saveDataset(plateKey, value);
    qc.setQueryData([plateKey], value);
    const legacy = readSetting<Record<string, string>>('modelPlates', {});
    if (Object.hasOwn(legacy, pictureKey)) {
      delete legacy[pictureKey];
      saveSetting('modelPlates', legacy);
    }
  }
  const files = useVehicleFiles(!diagnostic && m.vehicleId && !m.expired ? pictureKey : '', mode);
  const { usesModel, usesPhoto } = files;
  const cacheId = m.mode === 'backend' ? m.cloudKey : m.vehicleId;
  const saved = marketByVehicle[pictureKey] ?? (m.mode === 'backend' ? undefined : marketByVehicle[m.vehicleId]);
  // Earlier demo selections sometimes stored a C10 illustration for another model.
  const market = saved?.image?.endsWith('/c10.png') && saved.model !== 'C10' ? undefined : saved;
  const preferredSource = sources[pictureKey] ?? (market?.image ? 'market' : 'auto');
  const requestedSource = mode === '2d' ? preferredSource : 'auto';
  function setSource(next: PictureSource | 'imported') {
    if (next !== 'imported') setSources(previous => ({ ...previous, [pictureKey]: next }));
    if (usesPhoto || next === 'imported')
      void files.change('photo', { active: next === 'imported' }).catch(() => m.setToast('未能切换图片来源'));
  }
  const manifestKey = ['cloud', 'picture-manifest', m.cloudKey, m.vehicle?.vin] as const;
  const modelName = m.vehicle?.model ?? '零跑';
  const queryKey = cloud3DQueryKey(m.cloudKey);
  const mediaDenied = m.mode === 'backend' && m.vehicle?.backendAccess?.media === false;
  const allowPreview = !!m.cloudKey && !m.expired && !diagnostic && (
    m.mode === 'backend' ? canUseBackendPreview(m.vehicle, m.vehicleId) :
    m.mode === 'cloud' && Capacitor.getPlatform() === 'openharmony' &&
      m.vehicle?.id === m.vehicleId && !!m.vehicle?.vin);
  const reviewC10 = m.mode === 'backend' && allowPreview && isReviewC10(__LEAPMORE_C10_REVIEW__, m.backendInfo, m.vehicle);
  const controls = useVehicleControls();
  const { speedKmh, driving } = m.current;
  const current = !diagnostic && !m.expired && m.scenario === 'normal' && !mediaDenied &&
    (m.simulated ? controls.demoControlsReady : !!m.modelReport);
  const moving = driving === true && current &&
    (m.current.charging === 'unplugged' || m.current.charging === 'unknown');
  const demo = m.simulated && current ? controls.settings : undefined;
  const report = current && !m.simulated ? m.modelReport : undefined;
  const pose = useMemo(() => modelPose(report, demo, m.current.charging), [report, demo, m.current.charging]);
  useEffect(() => {
    if (!mediaDenied || !m.cloudKey) return;
    for (const part of ['3d', 'picture-manifest', 'car-picture-urls']) {
      void qc.cancelQueries({ queryKey: ['cloud', part, m.cloudKey] });
    }
  }, [mediaDenied, m.cloudKey, qc]);
  const read3D = !usesModel && !files.pending && !mediaDenied && visible && mode === '3d' && !!m.client && !!m.vehicleId && !paused && !m.expired;
  // A diagnostic read can cache "no model" for the simulator. Keep that result separate.
  const cloud = useQuery({ queryKey: reviewC10 ? ['local', 'prototype-c10', m.cloudKey] : queryKey, enabled: read3D && !reviewC10,
    queryFn: async ({ signal }) => {
      const trace = startModelTrace(m.cloudKey);
      try {
        const { prepareCloud3D } = await import('../../data/cloud/cloud3d');
        const result = await prepareCloud3D(m.client!, m.vehicleId, undefined, signal, (step, facts) => {
          if (!signal.aborted) trace(step, facts);
        }, diagnostic, cacheId);
        signal.throwIfAborted();
        trace('prepared');
        return { ...result, trace };
      } catch (error) {
        if (signal.aborted) trace('cancelled');
        else if (error instanceof CarPictureOnly) qc.setQueryData(manifestKey, error.picture);
        else if (!(error instanceof CarModelNotProvided)) trace('failed', failureFacts(error));
        throw error;
      }
    }, retry: false, staleTime: Infinity });
  const autoPicture = !usesModel && !mediaDenied && !paused && !diagnostic && mode === '3d' && !cloud.data && cloud.error instanceof CarPictureOnly;
  const noModel = !usesModel && mode === '3d' && !cloud.data && cloud.error instanceof CarModelNotProvided;
  const modelRetry = useMutation({ mutationFn: async (retry: { key: typeof queryKey; vehicleId: string; discardCache: boolean }) => {
    if (retry.discardCache) {
      await qc.cancelQueries({ queryKey: retry.key, exact: true });
      await dropCloud3D(retry.vehicleId);
    }
    await qc.resetQueries({ queryKey: retry.key, exact: true });
  } });
  const matchingRetry = modelRetry.variables?.key[2] === m.cloudKey;
  const retryingModel = matchingRetry && modelRetry.isPending;
  const viewerId = usesModel ? 'local-' + files.selection.model?.revision : cloud.data?.trace.id;
  const [viewerState, setViewerState] = useState<{ id?: string; phase: ViewerPhase }>();
  const phase = viewerState && viewerState.id === viewerId ? viewerState.phase : 'loading';
  const setPhase = useCallback((next: ViewerPhase) => setViewerState({ id: viewerId, phase: next }), [viewerId]);
  const failureKey = JSON.stringify([pictureKey, requestedSource]);
  const [failure, setFailure] = useState<{ key: string; urls: string[] }>({ key: '', urls: [] });
  const failed = failure.key === failureKey ? failure.urls : [];
  const fallback = allowPreview && read3D && !retryingModel && !cloud.isFetching && !autoPicture && !noModel
    ? fallbackSource(cloud.error, phase, preferredSource, market?.image, failed) : undefined;
  const source = fallback ?? requestedSource;
  const readOfficial = !reviewC10 && !usesPhoto && !files.pending && !mediaDenied && visible && (mode === '2d' || autoPicture || !!fallback) && source === 'auto' && !!m.client && !!m.vehicle?.vin && !m.expired;
  const manifest = useQuery({ queryKey: manifestKey, enabled: readOfficial,
    queryFn: ctx => m.backendClient ? m.backendClient.getPictureManifest(m.vehicleId, ctx.signal) : m.client!.getPictureManifest(m.vehicleId),
    retry: false, staleTime: 600_000 });
  const blocked = mediaDenied || !!fallback && !mayReadPicture(manifest.error);
  const urls = blocked ? [] : manifest.data?.urls ?? [];
  const useLegacy = !blocked && (manifest.isSuccess ? !urls.some(url => !failed.includes(url)) :
    manifest.isError && (!!fallback || failureFacts(manifest.error).kind === 'service'));
  const photoKey = ['cloud', 'car-picture-urls', m.cloudKey, m.vehicle?.vin] as const;
  const photo = useQuery({ queryKey: photoKey, enabled: readOfficial && useLegacy,
    queryFn: ctx => m.backendClient ? m.backendClient.getCarPictures(m.vehicleId, ctx.signal) : m.client!.getCarPictures(m.vehicleId),
    retry: false, staleTime: 600_000 });
  const localModel: Record<string, string> | undefined = reviewC10 || m.simulated && modelName === 'C10'
    ? { car: 'C10', year: '2026', trim: '605激光雷达版', color: '2' }
    : __LEAPMORE_DRIVE_REVIEW__ && m.simulated && modelName === 'B10'
      ? { car: 'B10', year: '2025', trim: '510悦享版', color: '5' }
      : __LEAPMORE_LOCAL_LAFA5__ && m.simulated && modelName === 'Lafa5'
        ? { car: 'B05', alias: 'Lafa5', year: '2026', trim: '515Max', color: '33' } : undefined;
  const localViewer = __LEAPMORE_LOCAL_3D__ && localModel
    ? import.meta.env.BASE_URL + 'car3d-demo/view.html?' + new URLSearchParams({ ...localModel, seat: '5', radius: '19', offset: '.44' }) : '';
  const colors = usesModel ? files.model?.colors ?? [] : mediaDenied ? [] : cloud.data?.colors ?? [];
  const factoryPaint = usesModel ? colors.find(row => row.hex === files.model?.defaultColor) :
    colors.find(row => row.tsp === new URLSearchParams(cloud.data?.params).get('color'));
  const paint = usesModel ? files.selection.model?.paint ?? factoryPaint ?? { name: '模型原色', hex: '#A9ADB3' } :
    !m.hasCustomPaint && factoryPaint ? factoryPaint : m.paint;
  function setPaint(hex: string, name: string) {
    if (!usesModel) m.setPaint(hex, name);
    else void files.change('model', { paint: { hex, name } }).catch(() => m.setToast('未能保存本地车模配色'));
  }
  const family = marketFamily(m.vehicle?.carType, modelName);
  // Send a bounded visual hint to the sandbox, never the live speed or vehicle payload.
  const motionLevel = moving && speedKmh != null &&
    Number.isFinite(speedKmh) && speedKmh > 0 ? Math.max(1, Math.round(20 * speedKmh / (speedKmh + 42))) : 0;
  const demoC10 = m.simulated && family === 'C10';
  const night = mode === '2d' ? m.colorScheme === 'dark' : scene === 'night' || scene === 'aurora';
  const sample = reviewC10 ? asset(night ? 'hero-night.png' : 'hero-day.png') :
    demoC10 ? demoPaintPreview(mode === '3d' ? paint : undefined) :
    m.simulated && family === 'B10' && hasLocalCarAssets ? asset('b10.png') : undefined;
  // Selecting the catalog opens a picker. Keep any cached original or demo
  // image until a paint is actually selected, without starting a VIN request.
  const legacyUrls = useLegacy && (!fallback || mayReadPicture(photo.error)) ? photo.data ?? [] : [];
  const picture = usesPhoto ? files.photo && !failed.includes(files.photo) ? ['imported', files.photo] as const : undefined :
    usesModel ? undefined : vehiclePicture(source === 'market' && !market?.image ? 'auto' : source, reviewC10 ? [] : [...urls, ...legacyUrls], market?.image, sample, failed);
  const fetchingPhoto = readOfficial && (manifest.isFetching || useLegacy && photo.isFetching);
  const pictureNote = usesPhoto ? files.failed || files.photo ? '本机图片读取失败，请重新导入' : '正在读取本机图片' :
    source === 'market' ? market?.image ? '商城图片加载失败' : '请选择商城车型和车漆' :
    mediaDenied ? '后端未授权车图和媒体' : fetchingPhoto ? '正在读取 VIN 原车图' : !m.client || !m.vehicle?.vin ? '当前车辆暂无 VIN 原车图' :
    m.expired ? '请重新登录后读取原车图' : failed.length ? '原车图加载失败' :
    (manifest.isError && !useLegacy || useLegacy && photo.isError) ? '原车图查询失败' : '零跑云暂未提供本车原图';
  const retryPicture = () => {
    setFailure({ key: failureKey, urls: [] });
    if (readOfficial) {
      void qc.invalidateQueries({ queryKey: manifestKey });
      void qc.invalidateQueries({ queryKey: photoKey });
    }
  };
  const retryModel = () => {
    if (reviewC10) { setPhase('loading'); return; }
    if (fallback && !picture) {
      setFailure({ key: failureKey, urls: [] });
      // Retry a missing/broken picture only if this model attempt also fails.
      void qc.invalidateQueries({ queryKey: manifestKey, exact: true, refetchType: 'none' });
      void qc.invalidateQueries({ queryKey: photoKey, exact: true, refetchType: 'none' });
    }
    modelRetry.mutate({ key: queryKey, vehicleId: cacheId, discardCache: !!cloud.data && !(allowPreview && phase === 'timeout') });
  };
  const failPicture = (url: string) => setFailure(previous => ({ key: failureKey,
    urls: [...new Set([...(previous.key === failureKey ? previous.urls : []), url])] }));
  useEffect(() => {
    const reset = () => setFailure({ key: failureKey, urls: [] });
    window.addEventListener('online', reset);
    return () => window.removeEventListener('online', reset);
  }, [failureKey]);
  return { mode, setMode, scale, setScale, demoC10: demoC10 && picture?.[0] === 'local', background, scene, setBackground, quality, setQuality, wrap, setWrap, market, modelName, queryKey,
    source: usesPhoto ? 'imported' as const : source, setSource, manifestKey, files, setPaint,
    setMarket: (next: MarketSelection) => setMarketByVehicle(previous => ({ ...previous, [pictureKey]: next })),
    paint, colors, picture, failPicture, retryPicture, pictureNote, canRetryPicture: !fetchingPhoto && (readOfficial || source === 'market' && !!market?.image), cloud, visible, autoPicture, fetchingPhoto,
    cacheId, paused, mediaDenied, noModel, retryingModel, allowPreview, phase, setPhase, fallback, canRetryModel: read3D && !diagnostic,
    retryModel,
    modelRetryFailed: matchingRetry && modelRetry.isError,
    reviewC10, pose, motionLevel, plate, setPlate,
    paintOverride: m.hasCustomPaint || m.simulated || reviewC10 ? m.paint.hex : '',
    viewer: !usesModel && !files.pending && !mediaDenied && mode === '3d' && !paused ? cloud.data?.url ?? localViewer : '' };
}

export type ModelStatus = 'loading' | 'full' | 'missing' | 'unavailable' | '2d';

type OrbitMessage = { t: 'orbit'; azimuth: number; pitch: number; zoom: number } |
  { t: 'orbit-release'; azimuth: number; pitch: number } | { t: 'orbit-stop' } | { t: 'orbit-reset'; animate: boolean };
type PointerSample = { x: number; y: number; at: number };

function OrbitSurface({ home, send }: { home: boolean; send: (message: OrbitMessage) => void }) {
  const surface = useRef<HTMLDivElement>(null);
  const pointers = useRef(new Map<number, PointerSample>());
  const gesture = useRef({ start: 0, dragged: false, pinched: false });
  const velocity = useRef<{ azimuth: number; pitch: number; at: number } | null>(null);
  const lastTap = useRef<PointerSample | null>(null);
  const orbit = (azimuth: number, pitch: number, zoom = 1) => send({ t: 'orbit', azimuth, pitch, zoom });
  useEffect(() => {
    const node = surface.current;
    if (home || !node) return;
    function wheel(event: WheelEvent) {
      event.preventDefault();
      const distance = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? node!.clientHeight : 1);
      send({ t: 'orbit', azimuth: 0, pitch: 0, zoom: Math.exp(Math.max(-.25, Math.min(.25, distance * .002))) });
    }
    node.addEventListener('wheel', wheel, { passive: false });
    return () => node.removeEventListener('wheel', wheel);
  }, [home, send]);

  function cancelPointer(id: number) {
    if (!pointers.current.delete(id)) return;
    gesture.current.pinched = true;
    velocity.current = null;
    lastTap.current = null;
    send({ t: 'orbit-stop' });
  }

  return <div ref={surface} className={'model-orbit' + (home ? ' home-model-orbit' : '')} role="group"
    aria-label={home ? '旋转首页车模' : '旋转 3D 车模'} aria-description="拖动旋转，双击复位。键盘使用方向键，Home 键复位。" tabIndex={0}
    onPointerDown={event => {
      if (event.button !== 0 || pointers.current.size >= 2) return;
      if (!pointers.current.size) gesture.current = { start: event.timeStamp, dragged: false, pinched: false };
      else { gesture.current.pinched = true; lastTap.current = null; }
      velocity.current = null;
      send({ t: 'orbit-stop' });
      pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY, at: event.timeStamp });
      event.currentTarget.setPointerCapture(event.pointerId);
    }}
    onPointerMove={event => {
      const point = pointers.current.get(event.pointerId);
      if (!point) return;
      const next = { x: event.clientX, y: event.clientY, at: event.timeStamp };
      const other = [...pointers.current.entries()].find(([id]) => id !== event.pointerId)?.[1];
      const dx = point.x - next.x, dy = point.y - next.y;
      if (!other && !gesture.current.dragged && Math.hypot(dx, dy) < 5) return;
      pointers.current.set(event.pointerId, next);
      gesture.current.dragged = true;
      lastTap.current = null;
      if (other) {
        const before = Math.hypot(point.x - other.x, point.y - other.y);
        const after = Math.hypot(next.x - other.x, next.y - other.y);
        if (before > 5 && after > 5) orbit(0, 0, before / after);
      } else if (dx || dy) {
        const { clientWidth, clientHeight } = event.currentTarget;
        const azimuth = dx * 2 * Math.PI / clientWidth, pitch = dy * Math.PI / clientHeight;
        const seconds = Math.max(8, next.at - point.at) / 1000;
        velocity.current = { azimuth: azimuth / seconds, pitch: pitch / seconds, at: next.at };
        orbit(azimuth, pitch);
      }
    }}
    onPointerUp={event => {
      const point = pointers.current.get(event.pointerId);
      if (!point) return;
      pointers.current.delete(event.pointerId);
      const { start, dragged, pinched } = gesture.current;
      if (pinched || pointers.current.size) return;
      const speed = velocity.current;
      const tap = { x: event.clientX, y: event.clientY, at: event.timeStamp };
      if (dragged) {
        if (speed && tap.at - speed.at < 75) send({ t: 'orbit-release', azimuth: speed.azimuth, pitch: speed.pitch });
      } else if (tap.at - start < 280 && Math.hypot(tap.x - point.x, tap.y - point.y) < 5) {
        const previous = lastTap.current;
        if (previous && tap.at - previous.at < 300 && Math.hypot(tap.x - previous.x, tap.y - previous.y) < 24) {
          lastTap.current = null;
          send({ t: 'orbit-reset', animate: true });
        } else lastTap.current = tap;
      } else lastTap.current = null;
    }}
    onPointerCancel={event => cancelPointer(event.pointerId)}
    onLostPointerCapture={event => cancelPointer(event.pointerId)}
    onKeyDown={event => {
      switch (event.key) {
        case 'ArrowLeft': orbit(.25, 0); break;
        case 'ArrowRight': orbit(-.25, 0); break;
        case 'ArrowUp': orbit(0, -.2); break;
        case 'ArrowDown': orbit(0, .2); break;
        case '+': orbit(0, 0, .9); break;
        case '-': orbit(0, 0, 1.1); break;
        case 'Home': send({ t: 'orbit-reset', animate: false }); break;
        default: return;
      }
      event.preventDefault();
    }} />;
}

export function VehicleModel({ visual, home = false, editingWrap = false, onStatus, tireView, onTireProjection }: {
  visual: ReturnType<typeof useVehicleVisual>; home?: boolean; editingWrap?: boolean; onStatus?: (status: ModelStatus) => void;
  tireView?: TireView; onTireProjection?: (position: TireProjection | null) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const tireRequest = useRef(0);
  const wait = useRef<ReturnType<typeof viewerWait>>();
  const { scene: background, paintOverride, quality, wrap, cloud, visible, phase, setPhase, allowPreview } = visual;
  const viewer = visual.retryingModel ? '' : visual.viewer;
  const cloudAsset = cloud.data;
  const trace = cloudAsset?.trace;
  const isolated = !!cloudAsset?.webId;
  const image = visual.picture?.[1];
  const prototypePhoto = visual.reviewC10 && visual.picture?.[0] === 'local';
  const { files } = visual;
  const loaded = useCallback(() => setPhase('full'), [setPhase]);
  const failed = useCallback(() => setPhase('unavailable'), [setPhase]);
  let status: ModelStatus = 'unavailable';
  if (visual.mode === '2d') status = '2d';
  else if (files.usesModel) status = files.failed ? 'unavailable' : !files.model || phase === 'loading' ? 'loading' :
    phase === 'full' ? 'full' : 'unavailable';
  else if (files.pending) status = 'loading';
  else if (visual.retryingModel || cloud.isFetching && !viewer) status = 'loading';
  else if (visual.autoPicture) status = '2d';
  else if (visual.noModel) status = 'missing';
  else if (viewer) status = phase === 'timeout' ? 'unavailable' : phase;
  if (status === 'unavailable' && (visual.picture?.[0] === 'local' || visual.fallback && image)) status = '2d';
  const wrapPayload = useMemo(() => {
    if (!viewer || !visible) return 'null';
    const faces = Object.fromEntries(Object.entries(wrap).map(([side, items]) => [side,
      slotsOf(items).filter((item): item is Decoration => !!item).map(item => ({ ...item, image: texture(item) }))]));
    return Object.keys(faces).length ? JSON.stringify({ version: 3, faces }) : 'null';
  }, [viewer, visible, wrap]);
  const plate = usePlateTexture(viewer ? visual.plate : null);
  const appearance = useMemo(() => ({ t: 'appearance', background, paint: paintOverride, quality, wrap: wrapPayload, plate }),
    [background, paintOverride, quality, wrapPayload, plate]);
  const latestAppearance = useRef(appearance);
  latestAppearance.current = appearance;
  const latestVisibility = useRef(visible);
  latestVisibility.current = visible;
  const latestPose = useRef(visual.pose);
  latestPose.current = visual.pose;
  const latestMotion = useRef(visual.motionLevel);
  latestMotion.current = visual.motionLevel;
  const surface = home ? 'home' : editingWrap ? 'wrap' : 'appearance';
  const latestSurface = useRef(surface);
  latestSurface.current = surface;
  const latestScale = useRef(visual.scale);
  latestScale.current = visual.scale;
  const sendPresentation = useCallback(() => {
    const target = frame.current?.contentWindow;
    const origin = isolated ? '*' : location.origin;
    if (target && latestVisibility.current) {
      // The night panorama can also be chosen while the rest of the app is light.
      const floor = getComputedStyle(document.documentElement).getPropertyValue('--night-floor').trim();
      target.postMessage({ t: 'surface', view: latestSurface.current }, origin);
      target.postMessage({ t: 'model-scale', percent: latestScale.current }, origin);
      target.postMessage({ ...latestAppearance.current, floor }, origin);
      target.postMessage({ t: 'motion', level: latestSurface.current === 'home' ? latestMotion.current : 0 }, origin);
      target.postMessage(latestPose.current, origin);
    }
    target?.postMessage({ t: 'visibility', visible: latestVisibility.current }, origin);
  }, [isolated]);
  const sendOrbit = useCallback((message: OrbitMessage) => {
    frame.current?.contentWindow?.postMessage(message, isolated ? '*' : location.origin);
  }, [isolated]);
  useEffect(() => { onStatus?.(status); }, [onStatus, status]);
  useEffect(() => {
    if (!viewer) return;
    setPhase('loading');
    trace?.('viewer');
    const recorded = new Set<string>();
    function message(event: MessageEvent) {
      if (event.source !== frame.current?.contentWindow || event.origin !== (isolated ? 'null' : location.origin)) return;
      const data = event.data;
      if (!data || typeof data !== 'object') return;
      if (data.t === 'model-preview' && frame.current && data.frame instanceof ImageBitmap) {
        saveModelPreview(frame.current, data.frame);
        return;
      }
      const { step, phase } = viewerEvent(data, allowPreview);
      if (trace && step && !recorded.has(step)) {
        recorded.add(step);
        trace(step, typeof data.ms === 'number' && data.ms >= 0 && data.ms < 3_600_000 ? { elapsedMs: Math.round(data.ms) } : undefined);
      }
      if (data.t === 'appearance-request') sendPresentation();
      if (step === 'first' || step === 'full') wait.current?.progress();
      if (phase) setPhase(phase);
    }
    window.addEventListener('message', message);
    return () => window.removeEventListener('message', message);
  }, [viewer, isolated, sendPresentation, trace, setPhase, allowPreview]);
  useEffect(() => {
    const node = frame.current;
    if (Capacitor.getPlatform() !== 'ios' || !visible || !node || status !== 'full') return;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const request = () => node.contentWindow?.postMessage({ t: 'model-preview', enabled: !reduced.matches }, isolated ? '*' : location.origin);
    request();
    reduced.addEventListener('change', request);
    return () => reduced.removeEventListener('change', request);
  }, [viewer, isolated, visible, status, surface, appearance, tireView, visual.pose]);
  useEffect(() => {
    if (!allowPreview || !viewer || phase !== 'loading') return;
    const pending = viewerWait(() => { trace?.('timeout'); setPhase('timeout'); });
    wait.current = pending;
    const update = () => latestVisibility.current && !document.hidden ? pending.resume() : pending.pause();
    document.addEventListener('visibilitychange', update);
    update();
    return () => {
      document.removeEventListener('visibilitychange', update);
      pending.pause();
      wait.current = undefined;
    };
  }, [viewer, phase, trace, allowPreview, setPhase]);
  useEffect(() => {
    if (allowPreview) {
      if (visible && !document.hidden) wait.current?.resume();
      else wait.current?.pause();
      return;
    }
    if (!viewer || !visible || phase !== 'loading') return;
    const timeout = setTimeout(() => { trace?.('timeout'); setPhase('unavailable'); }, 40_000);
    return () => clearTimeout(timeout);
  }, [viewer, visible, phase, trace, allowPreview, setPhase]);
  useEffect(() => {
    if (viewer) sendPresentation();
  }, [viewer, appearance, visible, surface, sendPresentation]);
  // Dragging the slider must not transfer the wrap textures or rebuild the viewer.
  useEffect(() => {
    if (viewer && visible)
      frame.current?.contentWindow?.postMessage({ t: 'model-scale', percent: visual.scale }, isolated ? '*' : location.origin);
  }, [viewer, visible, isolated, visual.scale]);
  useEffect(() => {
    if (viewer && visible && home && phase === 'full')
      frame.current?.contentWindow?.postMessage({ t: 'motion', level: visual.motionLevel }, isolated ? '*' : location.origin);
  }, [viewer, visible, home, phase, isolated, visual.motionLevel]);
  useEffect(() => {
    if (viewer && visible && phase === 'full')
      frame.current?.contentWindow?.postMessage(visual.pose, isolated ? '*' : location.origin);
  }, [viewer, visible, isolated, phase, visual.pose]);
  useEffect(() => {
    const target = frame.current?.contentWindow;
    if (!viewer || !target || !onTireProjection) return;
    const origin = isolated ? '*' : location.origin;
    if (!tireView && !tireRequest.current) return;
    const id = ++tireRequest.current;
    if (!tireView) {
      target.postMessage({ t: 'tire-view', id, open: false }, origin);
      return;
    }
    // Geometry only. A sandboxed model never receives tire readings or vehicle identifiers.
    const timer = window.setTimeout(() => onTireProjection(null), 1800);
    function receive(event: MessageEvent) {
      if (event.source !== target || event.origin !== (isolated ? 'null' : location.origin)) return;
      if (event.data?.t !== 'tire-projection' || event.data.id !== id) return;
      window.clearTimeout(timer);
      onTireProjection?.(tireProjection(event.data.wheels));
    }
    window.addEventListener('message', receive);
    target.postMessage({ t: 'tire-view', id, open: true, ...tireView }, origin);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('message', receive);
    };
  }, [viewer, isolated, tireView, onTireProjection]);
  let nativeUrl = viewer;
  if (!isolated && viewer) {
    const url = new URL(viewer, location.href);
    url.searchParams.set('app', '1');
    url.searchParams.set('shared', '1');
    nativeUrl = url.href;
  }
  const landscape = visual.demoC10 || prototypePhoto;
  const scaleStyle = { '--model-scale': visual.scale / 100 } as CSSProperties;
  const carImage = image && <img className="static3d contain" data-landscape={landscape || undefined}
    style={landscape ? undefined : scaleStyle} src={image} referrerPolicy="no-referrer"
    alt={status === 'loading' ? '车辆外观，正在加载 3D 车模' : '车辆外观'} onError={() => visual.failPicture(image)} />;
  const photo = landscape && image ? <div className="model-landscape">
    <picture data-prototype={prototypePhoto || undefined} style={{ ...scaleStyle, borderImageSource: 'url("' + image + '")' }}>
      {carImage}
    </picture>
  </div> : carImage;
  return <div className={(home ? 'home-model' : 'c3d-stage') + ' bg-' + background} data-model-status={status}
    data-model-fallback={status === '2d' && visual.fallback || undefined}>
    {files.model && status !== 'unavailable' && <Suspense fallback={null}>
      <ImportedModel key={files.selection.model?.revision} format={files.model.format} bytes={files.model.bytes}
        config={files.model.config} paint={files.selection.model?.paint?.hex ?? files.model.defaultColor} home={home}
        visible={visible} quality={quality} scale={visual.scale / 100} background={background} motionLevel={visual.motionLevel} onReady={loaded} onError={failed}
        tireView={tireView} onTireProjection={onTireProjection} />
    </Suspense>}
    {viewer && (status === 'loading' || status === 'full') &&
      <iframe key={trace?.id ?? viewer} ref={frame} title={home ? '首页 3D 车模' : '3D 车模'} tabIndex={-1} src={isolated ? undefined : nativeUrl} srcDoc={cloudAsset?.document}
        data-revealed={status === 'full'}
        sandbox={isolated ? 'allow-scripts' : undefined} referrerPolicy="no-referrer" onLoad={event => {
          const target = event.currentTarget.contentWindow;
          if (!cloudAsset?.webId || !target) return;
          const params = new URLSearchParams(cloudAsset.params);
          params.set('app', '1');
          params.set('shared', '1');
          params.set('bg', background);
          const id = cloudAsset.webId;
          void import('../../data/cloud/cloud3d').then(({ sendViewerAssets }) => sendViewerAssets(target, id, params.toString())).catch(() => {
            if (frame.current?.contentWindow === target) { trace?.('transferError'); setPhase('unavailable'); }
          });
        }} />}
    {status === 'loading' && (home && landscape && photo ? photo :
      <div className="c3d-loader" role="status" aria-label="加载 3D 车模" />)}
    {(status === 'missing' || status === 'unavailable') && <div className="car-image-missing">
      <Icon name="car" size={48} />
      <span className="tiny" role="status">{files.usesModel ? '本机车模无法显示，请重新导入或切回自动获取' :
        visual.mediaDenied ? '后端未授权车图和媒体' : visual.paused ? '车模加载已暂停，可在高级设置中重新加载' :
        visual.modelRetryFailed ? '无法重新加载车模' :
        status === 'missing' ? '零跑云暂未提供车模素材' : '3D 车模暂不可用'}</span>
      {visual.canRetryModel && <button className="link" onClick={visual.retryModel}>重新加载车模</button>}
    </div>}
    {viewer && visible && status === 'full' && !tireView && <OrbitSurface key={String(home)} home={home} send={sendOrbit} />}
    {status === '2d' && <>
      {photo || <div className="car-image-missing"><Icon name="car" size={72} />{!home && <><span role="status">{visual.pictureNote}</span>
          {visual.canRetryPicture && <button className="link" onClick={visual.retryPicture}>重新加载外观图</button>}</>}</div>}
      {visual.fallback ? <div className="model-fallback">
        <span role="status">{visual.modelRetryFailed ? '无法重新加载车模' : '3D 车模暂不可用'}</span>
        <button className="link" onClick={visual.retryModel}>重新加载车模</button>
      </div> : !home && visual.picture?.[0] !== 'local' && <div className="c3d-badge">{visual.picture?.[0] === 'vin' ? 'VIN 原车图' : visual.picture?.[0] === 'market' && visual.market ? visual.market.model + ' · ' + visual.market.year + ' · 2D 商城' : '2D 外观'}</div>}
    </>}
  </div>;
}
