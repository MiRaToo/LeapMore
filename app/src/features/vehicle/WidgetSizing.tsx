import { useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { Seg } from '../../ui/components';
import { widgetLayout, type WidgetSize } from './widgetLayout';

export const canPreviewSizes = import.meta.env.DEV || !!__LEAPMORE_C10_REVIEW__;
const tiers = ['紧凑', '标准', '宽松'];
type Theme = 'light' | 'dark';
type Options = { map?: 'side' | 'full'; width: number; height: number; zoom: number; font: number; theme: Theme; power: 'bev' | 'reev' };

export function useWidgetSizing(size: WidgetSize, columns: number, android: boolean, guide: boolean) {
  const container = useRef<HTMLDivElement>(null);
  const [space, setSpace] = useState(320);
  const [lab, setLab] = useState<Options>();
  useLayoutEffect(() => {
    const el = container.current;
    if (!el) return;
    const measure = () => { if (el.clientWidth) setSpace(el.clientWidth); };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    measure();
    return () => observer.disconnect();
  }, [guide]);

  const small = size === 'small', large = size === 'large';
  const naturalWidth = small ? 158 : !android ? 332 : columns === 5 ? 323 : 267;
  const naturalHeight = large ? android ? 304 : 332 : 158;
  const zoom = lab ? lab.zoom / 100 : 1;
  const font = lab ? lab.font / 100 : 1;
  const width = lab ? Math.max(small ? 116 : 192, Math.round(lab.width / zoom)) : Math.min(space, naturalWidth);
  const height = lab ? Math.max(large ? 230 : small ? 118 : 105, Math.round(lab.height / zoom)) : naturalHeight;
  const layout = widgetLayout(size, width, height, font);
  // Fit a wide simulated desktop into the phone only after computing its logical layout.
  const scale = lab ? Math.min(zoom, space / width) : 1;
  const frame = { width: width * scale, height: height * scale };
  // Desktop hosts clip the outer corners. Keep the action row at its original width.
  const radius = android ? 23 : large ? 29 : 26;
  const labelWidth = small ? (width / 2 - layout.side - layout.badge - 2) / 2 : 12;
  const style = {
    width, height, transform: scale === 1 ? undefined : 'scale(' + scale + ')',
    '--widget-inset': layout.side + 'px', '--widget-range': layout.range + 'px',
    '--widget-pad': layout.top + 'px', '--widget-content-side': layout.contentSide + 'px',
    '--widget-radius': Math.min(radius, height * .2) + 'px',
    '--widget-badge': layout.badge + 'px', '--widget-hit': layout.actionHeight + 'px',
    '--widget-label': Math.min(12, labelWidth, layout.label * font) + 'px',
  } as CSSProperties;
  return { container, lab, setLab, width, height, layout, frame, style, small, large, space };
}

export function WidgetSizingPanel({ sizing, theme, reev, showMap }: {
  showMap: boolean;
  sizing: ReturnType<typeof useWidgetSizing>; theme: Theme; reev: boolean;
}) {
  const { lab, setLab, width, height, small, large } = sizing;
  const slider = (key: 'width' | 'height' | 'zoom' | 'font', text: string, min: number, max: number) =>
    lab && <label>{text}<input type="range" min={min} max={max} value={lab[key]}
      onChange={e => setLab({ ...lab, [key]: Number(e.currentTarget.value) })} />
      <output>{lab[key]}{key === 'zoom' || key === 'font' ? '%' : ''}</output></label>;
  return <div className="widget-sizing">
    <button type="button" className="link" aria-expanded={!!lab}
      onClick={() => setLab(lab ? undefined : { width, height, zoom: 100, font: 100, theme, power: reev ? 'reev' : 'bev' })}>
      {lab ? '退出尺寸预览' : '尺寸预览'}</button>
    {lab && <>
      {slider('width', '宽度', small ? 116 : 192, small ? 240 : 460)}
      {slider('height', '高度', large ? 230 : small ? 118 : 105, large ? 460 : 230)}
      {slider('zoom', '桌面缩放', 80, 135)}
      {slider('font', '字体缩放', 85, 160)}
      <div className="widget-columns">
        <Seg current={lab.theme} options={[[ 'light', '浅色' ], [ 'dark', '深色' ]]} choose={theme => setLab({ ...lab, theme })} label="预览外观" />
        <Seg current={lab.power} options={[[ 'bev', '纯电' ], [ 'reev', '增程' ]]} choose={power => setLab({ ...lab, power })} label="预览车型" />
      </div>
      {showMap && <div className="widget-columns">地图布局
        <Seg current={lab.map ?? 'full'} options={[[ 'side', '右侧' ], [ 'full', '全幅' ]]}
          choose={map => setLab({ ...lab, map })} label="预览地图布局" />
      </div>}
    </>}
  </div>;
}

export function sizeCaption({ width, height, layout }: ReturnType<typeof useWidgetSizing>) {
  return width + ' × ' + height + ' · ' + tiers[layout.tier] + ' · 仅预览，控车已停用';
}
