import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { clearCloud3DCache } from '../../data/cloud/modelCache';
import { marketFamily, modelYear } from '../../data/vehiclePicture';
import { useEffect, useState } from 'react';
import type { CSSProperties, Dispatch, RefObject, SetStateAction } from 'react';
import { useModelContext } from '../context';
import { paints, paintHSV } from './demoPaints';
import { MarketPicker, marketSnapshotQuery } from './MarketPicker';
import { WrapEditor } from './WrapEditor';
import { AppearanceFiles } from './AppearanceFiles';
import { DemoParts, PlateSetting } from './ModelSettings';
import { modelScaleRange, type Face, type ModelStatus, type useVehicleVisual } from './VehicleModel';
import { ParentPageLink } from '../../ui/pageNavigation';
import { Seg } from '../../ui/components';
import { Icon } from '../../ui/Icon';

const backgrounds = [['auto', '跟随主题'], ['day', '日间'], ['night', '夜间'], ['studio', '影棚'], ['aurora', '极光'],
  ['spring', '花海'], ['summer', '沙滩'], ['autumn', '稻田'], ['winter', '雪地']] as const;
function hsv(h: number, s: number, v: number) {
  const k = (n: number) => (n + h / 60) % 6;
  const component = (n: number) => Math.round(255 * (v - v * s * Math.max(0, Math.min(k(n), 4 - k(n), 1)))).toString(16).padStart(2, '0');
  return '#' + component(5) + component(3) + component(1);
}

export type AppearancePanel = 'settings' | 'paint' | 'wrap' | null;
export function AppearancePage({ active, show, setShow, visual, setPaused, modelStatus, modelSlot, focusFace }: {
  show: AppearancePanel; setShow: Dispatch<SetStateAction<AppearancePanel>>;
  active: boolean; visual: ReturnType<typeof useVehicleVisual>; setPaused: (paused: boolean) => void;
  modelStatus: ModelStatus; modelSlot: RefObject<HTMLDivElement>; focusFace: (face: Face) => void;
}) {
  const m = useModelContext();
  const qc = useQueryClient();
  useEffect(() => {
    if (!active) return;
    setShow('settings');
    // Warm the bundled years and colours before opening the selectors. The
    // online catalogue may return model names before this chunk is ready.
    void qc.prefetchQuery(marketSnapshotQuery);
  }, [active, qc, setShow]);
  const { mode, setMode, scale, setScale, background, setBackground, quality, setQuality, wrap, setWrap, market, cloud, paint: shownPaint } = visual;
  const cachedModel = new URLSearchParams(cloud.data?.params);
  const knownYear = modelYear(m.vehicle?.year, cachedModel.get('year'));
  const picking = active && show === 'settings' && mode === '2d' && visual.source === 'market';
  const metadata = useQuery({ queryKey: visual.manifestKey,
    enabled: picking && !visual.mediaDenied && !market && !!m.client && !!m.vehicle?.vin && !m.expired && (!knownYear || !m.vehicle.carType && !cachedModel.get('car')),
    staleTime: 600_000, retry: false, queryFn: () => m.client!.getPictureManifest(m.vehicleId) });
  const family = marketFamily(m.vehicle?.carType || cachedModel.get('car') || metadata.data?.carType, m.vehicle?.model);
  const [color, setColor] = useState(() => paintHSV(shownPaint.hex));
  const clearModel = useMutation({
    mutationFn: () => clearCloud3DCache(qc, { id: visual.cacheId, scope: m.cloudKey }),
    onMutate: () => setPaused(true),
    onError: () => setPaused(false),
  });
  function reloadModel() {
    clearModel.reset();
    setPaused(false);
  }
  const status = clearModel.isError ? '车模缓存未能完全清理，请重试。' : clearModel.isSuccess ?
    clearModel.data ? '已清理下载的车模缓存。' : '没有可清理的车模缓存。' : '';
  const rendering = modelStatus === 'full';
  const { files } = visual;
  const modelBadge = !files.usesModel && cloud.data ? '已缓存' : '本地车模';
  function setCustom(h: number, s: number, v: number) { setColor({ h, s, v }); visual.setPaint(hsv(h, s, v), '自定义'); }
  const viewName = files.usesModel ? files.model?.model ?? '导入车模' :
    mode === '2d' && visual.picture?.[0] === 'market' ? market?.model ?? visual.modelName : visual.modelName;
  const paintList = visual.colors.length ? visual.colors.map(row => [row.name, row.hex] as const) : files.usesModel ? [] : paints;
  const show3DSettings = mode === '3d' && !visual.autoPicture && !visual.noModel;
  const panelTitle = show === 'paint' ? '自定义车漆' : '车辆外观';
  const modelLabel = show3DSettings ? ' · 3D 车模' : modelStatus === '2d' ? ' · 2D 车图' : '';
  const previewTip = {
    full: files.usesModel ? '左右拖动旋转 · 双击复位' : '拖动旋转 · 双指缩放 · 双击复位',
    loading: visual.autoPicture ? '正在读取车辆外观图' : '正在加载 3D 车模',
    unavailable: '',
    missing: '',
    '2d': files.usesPhoto ? '本机图片' : visual.source === 'market' && !market?.image && visual.picture ? '当前外观 · 选择车漆后更新' :
      visual.picture?.[0] === 'vin' ? 'VIN 原车图' : visual.picture?.[0] === 'market' ?
      [market?.model, market?.trim, market?.color].filter(Boolean).join(' · ') : visual.demoC10 && mode === '3d' ?
      shownPaint.name === '自定义' ? '静态示意 · 已匹配相近车漆' : '静态预览 · ' + shownPaint.name :
      visual.picture?.[0] === 'local' ? visual.reviewC10 ? 'C10 · 本地静态图' : '本地示例 · 原车外观' : '2D 车辆外观',
  }[modelStatus];
  return <div className="stage3d appearance-layout" data-settings-open={!!show} data-wrap-editor={show === 'wrap' || undefined}
    data-static-settings={show === 'settings' && mode === '2d' || undefined}>
    <div className="appearance-preview" ref={modelSlot} data-scene={mode === '3d' ? visual.scene : undefined}>
    <div className="hud"><ParentPageLink className="iconbtn glass" to="/home" aria-label="返回" data-page-back><Icon name="back" size={21} /></ParentPageLink><div className="appearance-tools">
      <button className="iconbtn glass" onClick={() => setShow(active => active === 'settings' ? null : 'settings')} aria-label="外观设置"
        aria-expanded={!!show} aria-controls={show ? 'appearance-settings' : undefined}><Icon name="gear" size={18} /></button></div></div>
    {previewTip && !visual.fallback && <div className="c3d-tip">{previewTip}</div>}
    </div>
    <div className="appearance-controls" key={show ?? 'closed'}>
    {!show && <div className="card"><div className="between"><div><b>{viewName}{modelLabel}</b>
      <div className="tiny muted">{files.usesModel ? '本机导入' : visual.autoPicture ? '官方车辆外观' : rendering ? '官方查看器' : status || (visual.picture?.[0] === 'market' ? market?.trim : '车辆外观')}</div></div>{rendering && <span className="pill green">{modelBadge}</span>}</div>
      {(show3DSettings || mode === '2d') && <><div className="divider" /><div className="c3d-actions">
        {mode === '3d' ? <>
          <button className="c3d-chip" onClick={() => setShow('settings')}><i className="sw" style={{ background: shownPaint.hex }} />车漆 · {shownPaint.name}</button>
          <button className="c3d-chip" onClick={() => setShow('settings')}><Icon name="sun" size={14} />{backgrounds.find(b => b[0] === background)?.[1]}</button>
          {!files.usesModel && <button className="c3d-chip" onClick={() => setShow('wrap')}><Icon name="shield" size={14} />{Object.keys(wrap).length ? '自定义车衣' : '原厂车衣'}</button>}
        </> : <button className="c3d-chip" onClick={() => setShow('settings')}><Icon name="palette" size={14} />{files.usesPhoto ? '本机图片' : visual.source === 'auto' ? '自动获取' : market?.color || '商城选图'}</button>}
      </div></>}</div>}
    {show === 'wrap' && <WrapEditor key={m.vehicleId} vehicleId={m.vehicleId} visual={visual} ready={rendering}
      focusFace={focusFace} finish={() => setShow('settings')} />}
    {show && show !== 'wrap' && <section className="card appearance-sheet" id="appearance-settings" aria-label={panelTitle}>
      <header className="appearance-panel-heading">
        <div><h2>{panelTitle}</h2><span className="tiny muted">{viewName}{modelLabel}</span></div>
        {rendering ? <span className="pill green">{modelBadge}</span> :
          modelStatus === '2d' && visual.picture && <span className="pill green">静态预览</span>}
        <button className="iconbtn" aria-label={show === 'settings' ? '收起设置' : '返回设置'}
          onClick={() => setShow(show === 'settings' ? null : 'settings')}><Icon name={show === 'settings' ? 'x' : 'back'} size={17} /></button>
      </header>
    {show === 'settings' && <>
      <div className="c3d-sec appearance-choice"><div className="c3d-sec-h">显示模式</div>
        <Seg options={[[ '3d', '3D 车模'], ['2d', '2D 车图']]} current={mode}
          choose={next => { if (!clearModel.isPending) { reloadModel(); setMode(next); } }} label="显示模式" /></div>
      <div className="c3d-sec appearance-choice">
        <label className="c3d-sec-h" htmlFor="vehicle-scale">缩放比例</label>
        <div className="vehicle-scale">
          <input id="vehicle-scale" type="range" {...modelScaleRange} step={1} value={scale} aria-valuetext={scale + '%'}
            style={{ '--fill': (scale - modelScaleRange.min) * 100 / (modelScaleRange.max - modelScaleRange.min) + '%' } as CSSProperties}
            onChange={event => setScale(event.currentTarget.valueAsNumber)} />
          <button type="button" aria-label="恢复默认缩放" title="恢复到 100%" disabled={scale === 100} onClick={() => setScale(100)}>
            {scale}%<Icon name="refresh" size={15} />
          </button>
        </div>
      </div>
      {show3DSettings && <details className="model-option">
      <summary className="paint-heading">车漆<span role="status"><i style={{ backgroundColor: shownPaint.hex }} />{shownPaint.name}</span></summary>
      <div className="swatches" role="group" aria-label="原厂车漆">{paintList.map(([name, hex]) => <button key={name} className="swatch" title={name} aria-label={name}
        aria-pressed={shownPaint.name === name} onClick={() => visual.setPaint(hex, name)}><i style={{ background: hex }} /><span><Icon name="check" size={12} /></span></button>)}
        <button className="swatch swatch-custom" aria-label="自定义车漆" aria-pressed={shownPaint.name === '自定义'}
          onClick={() => { setColor(paintHSV(shownPaint.hex)); setShow('paint'); }}><i style={shownPaint.name === '自定义' ? { backgroundColor: shownPaint.hex } : undefined}><Icon name="plus" size={17} /></i></button></div></details>}
      {mode === '2d' && <div className="c3d-sec appearance-choice" data-has-photo={!!files.selection.photo || undefined}><div className="c3d-sec-h">2D 图片来源</div>
        <Seg options={files.selection.photo ? [['auto', '自动获取'], ['market', '商城选图'], ['imported', '本机图片']] : [['auto', '自动获取'], ['market', '商城选图']]}
          current={visual.source} choose={visual.setSource} label="2D 图片来源" />
        {visual.source === 'auto' && <p className="market-note">{visual.reviewC10 ? '使用本机 C10 日间和夜间车图，跟随应用主题。' :
          m.simulated ? '按当前演示车辆匹配本地原车图。' : '按当前车辆 VIN 读取官方原车图。'}</p>}</div>}
      {picking && <MarketPicker key={[m.profileScope, m.vehicleId, m.vehicle?.vin].join('/')} selection={market} select={visual.setMarket} car={family}
        year={knownYear || metadata.data?.year} energy={m.current.powertrain === 'reev' ? '增程' : '纯电'} />}
      {show3DSettings && <>
      <details className="model-option">
      <summary className="scene-heading">背景<span><i data-sky={background} style={backgrounds.slice(3).some(([id]) => id === background)
        ? { backgroundImage: 'url(' + import.meta.env.BASE_URL + 'viewer/thumb-' + background + '.webp)' } : undefined} />
        {backgrounds.find(([id]) => id === background)?.[1]}</span></summary>
      <div className="scene-picker" role="group" aria-label="背景">
        {backgrounds.map(([id, label], index) => <button type="button" key={id} aria-pressed={background === id}
          onClick={() => setBackground(id)}><span data-sky={id} style={index < 3 ? undefined : {
            backgroundImage: 'url(' + import.meta.env.BASE_URL + 'viewer/thumb-' + id + '.webp)',
          }} />{label}</button>)}
      </div></details>
      {!files.usesModel && rendering && <PlateSetting key={files.key} value={visual.plate} save={visual.setPlate} />}
      {!files.usesModel && rendering && m.simulated && <DemoParts />}
      {!files.usesModel && <div className="c3d-sec"><div className="c3d-sec-h">车衣</div><div className="seg"><button onClick={() => setWrap(() => ({}))} className={!Object.keys(wrap).length ? 'on' : ''}>原厂车漆</button><button onClick={() => setShow('wrap')}>自定义车衣</button></div></div>}
      <div className="c3d-sec"><div className="c3d-sec-h">渲染</div><Seg options={[[ 'high', '高清'], ['power', '省电']]} current={quality} choose={setQuality} label="渲染" /></div>
      </>}
      <div className="appearance-advanced">
        <div className="c3d-sec-h">高级设置</div>
        <AppearanceFiles key={files.key + mode} visual={visual} activate={reloadModel} />
        {show3DSettings && clearModel.isSuccess && !files.usesModel && !visual.mediaDenied &&
          <button className="link" onClick={reloadModel}>重新加载车模</button>}
        {show3DSettings && !files.usesModel && (cloud.data || clearModel.isPending || clearModel.isError) && <button className="link" disabled={clearModel.isPending}
          onClick={() => clearModel.mutate()}>{clearModel.isPending ? '正在清理…' : '清理模型缓存'}</button>}
      </div>
      {visual.demoC10 && modelStatus === '2d' && mode === '3d' && <p className="tiny muted">当前使用静态车漆预览。车衣与渲染效果需加载 3D 车模。</p>}
      {status && <p className="tiny muted" role="status">{status}</p>}
      <button className="btn ink-button" onClick={() => setShow(null)}>完成</button>
    </>}
    {show === 'paint' && <>
      <div className="paint-picker" style={{ backgroundColor: 'hsl(' + color.h + ' 100% 50%)' }} aria-label="明度与饱和度"
        onPointerDown={e => {
          e.currentTarget.setPointerCapture(e.pointerId);
          const rect = e.currentTarget.getBoundingClientRect();
          setCustom(color.h, (e.clientX - rect.left) / rect.width, 1 - (e.clientY - rect.top) / rect.height);
        }} onPointerMove={e => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
          const rect = e.currentTarget.getBoundingClientRect();
          setCustom(color.h, Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)), 1 - Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)));
        }}><i style={{ left: color.s * 100 + '%', top: (1 - color.v) * 100 + '%' }} /></div>
      <label className="paint-channel hue-channel">色相<input className="cc-hue" type="range" min="0" max="359"
        aria-label="色相" value={color.h} onChange={e => setCustom(e.target.valueAsNumber, color.s, color.v)} /><output>{color.h}°</output></label>
      <label className="paint-channel">饱和度<input type="range" min="0" max="100" aria-label="饱和度"
        value={Math.round(color.s * 100)} onChange={e => setCustom(color.h, e.target.valueAsNumber / 100, color.v)} /><output>{Math.round(color.s * 100)}%</output></label>
      <label className="paint-channel">明度<input type="range" min="0" max="100" aria-label="明度"
        value={Math.round(color.v * 100)} onChange={e => setCustom(color.h, color.s, e.target.valueAsNumber / 100)} /><output>{Math.round(color.v * 100)}%</output></label>
      <div className="c3d-actions"><output className="c3d-chip"><i className="sw" style={{ background: shownPaint.hex }} />{shownPaint.hex.toUpperCase()}</output></div>
      <button className="btn ink-button" onClick={() => setShow('settings')}>完成</button>
    </>}
    </section>}
    </div>
  </div>;
}
