import { createPortal } from 'react-dom';
import { MotionValue } from './MotionValue';
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { TrackSample, Trip } from '../../data/ha/measurements';
import { tripSampleMetrics } from '../../data/tripSampleMetrics';
import { value } from '../../ui/components';
import { useSavedPageView } from '../../ui/pageNavigation';
import { Icon, type IconName } from '../../ui/Icon';

export type DetailMetric = { label: string; icon: IconName; reading: string; unit?: string; action?: ReactNode };

export function DetailMetrics({ items }: { items: DetailMetric[] }) {
  return <dl className="trip-metrics">{items.map(({ label, icon, reading, unit, action }, i) =>
    <div className="tm" key={label}>
      <dt className="metric-label"><Icon name={icon} size={13} />{label}{action}</dt>
      <dd><b className="num"><MotionValue text={reading} index={i} /></b>{unit && <> <small>{unit}</small></>}</dd>
    </div>)}</dl>;
}

export function useRecordFace() {
  const saved = useSavedPageView();
  // Defer sorting samples and building SVG paths until a chart is requested.
  // Keep it mounted afterwards so a switch back restores the chosen series.
  const [view, setView] = useState<'initial' | 'data' | 'chart'>(saved?.folds['record-data'] === false ? 'chart' : 'initial');
  return { view, showChart: () => setView('chart'), showData: () => setView(current => current === 'initial' ? current : 'data') };
}

export function RecordFaces({ title, chart, children, face }: {
  title: string; chart?: ReactNode; children: ReactNode; face: ReturnType<typeof useRecordFace>;
}) {
  const data = face.view !== 'chart' || !chart;
  const id = useId();
  const stack = useRef<HTMLDivElement>(null);
  const previousData = useRef(data);
  // The same DOM moves from the swipe preview to the active tab. Only a
  // face change should animate, never the attachment of a retained card.
  useLayoutEffect(() => {
    if (previousData.current === data) return;
    previousData.current = data;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const panel = stack.current?.querySelector<HTMLElement>('.record-face:not([hidden])');
    const animation = panel?.animate?.([
      { opacity: .55, transform: 'translateY(5px) scale(.985)' },
      { opacity: 1, transform: 'none' },
    ], { duration: 220, easing: 'cubic-bezier(.23, 1, .32, 1)' });
    return () => animation?.cancel();
  }, [data]);
  return <div ref={stack} className="record-stack" data-active={data ? 'data' : 'chart'}>
    {chart && face.view !== 'initial' && <div className="record-face" hidden={data}>{chart}</div>}
    <div className="record-face" hidden={!data} id={id}
      onFocusCapture={face.showData} onClickCapture={face.showData}>
      <h2 className="record-face-title">{title}</h2>
      {children}
    </div>
    {chart && <button type="button" className="record-face-switch" data-page-fold="record-data"
      aria-label={'显示' + (data ? '采样曲线' : title)} aria-expanded={data} aria-controls={id}
      onClick={data ? face.showChart : face.showData}>
      <Icon name={data ? 'lineChart' : 'listView'} size={19} />
    </button>}
  </div>;
}

export function MoreTripMetrics({ trip, samples, points, footer, topHandle }: {
  trip: Trip; samples: TrackSample[]; points?: number | null; footer: ReactNode; topHandle?: HTMLDivElement | null;
}) {
  const { highestSpeed, stoppedMs, rangeStart, rangeEnd, achievement } = useMemo(() => tripSampleMetrics(trip, samples), [trip, samples]);
  const groups: DetailMetric[][] = [
    [
      { label: '起始表显续航', icon: 'route', reading: value(rangeStart), unit: 'km' },
      { label: '结束表显续航', icon: 'route', reading: value(rangeEnd), unit: 'km' },
      { label: '续航达成率', icon: 'batterybar', reading: value(achievement, 1), unit: '%' },
    ],
    [
      { label: '最高速度', icon: 'gauge', reading: value(highestSpeed), unit: 'km/h' },
      { label: '零速时长', icon: 'pause', reading: value(stoppedMs == null ? null : stoppedMs / 60_000, 1), unit: '分钟' },
    ],
    [
      { label: '起始电量', icon: 'batterybar', reading: value(trip.socStart, 1), unit: '%' },
      { label: '结束电量', icon: 'battery', reading: value(trip.socEnd, 1), unit: '%' },
      { label: '轨迹点', icon: 'locate', reading: value(points), unit: '个' },
    ],
  ];
  return <MetricBlocks topHandle={topHandle} blocks={groups.map((items, i) => <DetailMetrics key={i} items={items} />)} footer={footer} />;
}

type MetricBlocksProps = {
  blocks: ReactNode[]; footer?: ReactNode; topHandle?: HTMLDivElement | null; defaultExpanded?: boolean;
};

export function MetricBlocks(props: MetricBlocksProps) {
  // Only standalone details have a handle slot (null until the ref attaches).
  if (props.topHandle !== undefined) return <ExpandableMetrics {...props} />;
  return <>
    <div>{props.blocks.map((block, index) => <div className="trip-metrics-row" key={index}>{block}</div>)}</div>
    {props.footer}
  </>;
}

function ExpandableMetrics({ blocks, footer, topHandle, defaultExpanded = false }: MetricBlocksProps) {
  const saved = useSavedPageView();
  const count = blocks.length;
  const [rows, setRows] = useState(() => (saved?.folds['more-metrics'] ?? defaultExpanded)
    ? Math.min(count, saved?.levels?.['more-metrics'] ?? count) : 0);
  const id = useId();
  const content = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [heights, setHeights] = useState<number[]>([0]);
  const [dragHeight, setDragHeight] = useState<number | null>(null);
  const drag = useRef<{ id: number; y: number; height: number }>();
  const moved = useRef(false);
  useLayoutEffect(() => {
    const elements = Array.from(content.current!.children);
    const measure = () => {
      const measured = [0];
      // Measure the layout box, independent of the scale used during page transitions.
      for (const element of elements) measured.push(measured.at(-1)! + parseFloat(getComputedStyle(element).height));
      setHeights(old => measured.every((v, i) => old[i] === v) && old.length === measured.length ? old : measured);
    };
    const observer = new ResizeObserver(measure);
    elements.forEach(element => observer.observe(element));
    measure();
    return () => observer.disconnect();
  }, [count]);
  function endDrag() { drag.current = undefined; setDragHeight(null); }
  const handle = <button type="button" className="trip-metrics-handle" data-page-fold="more-metrics" data-page-level={rows} aria-controls={id} aria-expanded={rows > 0}
      aria-label={`详细数据，已展开 ${rows} 行，共 ${count} 行。${rows === count ? '点击收起' : '点击展开下一行'}`}
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0) return;
        moved.current = false;
        drag.current = { id: event.pointerId, y: event.clientY, height: panel.current!.getBoundingClientRect().height };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={event => {
        const start = drag.current;
        if (start?.id !== event.pointerId) return;
        const delta = start.y - event.clientY;
        if (Math.abs(delta) < 4 && !moved.current) return;
        moved.current = true;
        setDragHeight(Math.min(heights[count] ?? 0, Math.max(0, start.height + delta)));
      }}
      onPointerUp={event => {
        const start = drag.current;
        if (start?.id !== event.pointerId) return;
        const delta = start.y - event.clientY;
        if (Math.abs(delta) >= 8) {
          moved.current = true;
          const stop = start.height + delta;
          const nearest = heights.reduce((best, height, i) => Math.abs(height - stop) < Math.abs(heights[best] - stop) ? i : best, 0);
          setRows(nearest === rows && Math.abs(delta) > 18 ? Math.min(count, Math.max(0, rows + Math.sign(delta))) : nearest);
        }
        endDrag();
      }}
      onLostPointerCapture={endDrag} onPointerCancel={endDrag}
      onKeyDown={event => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        setRows(Math.min(count, Math.max(0, rows + (event.key === 'ArrowUp' ? 1 : -1))));
      }}
      onClick={event => { if (!moved.current || event.detail === 0) setRows((rows + 1) % (count + 1)); }}>
      <span className="trip-metrics-grip" aria-hidden="true" />
    </button>;
  return <>
    <div className="trip-metrics-extra" id={id} data-rows={rows} data-dragging={dragHeight !== null || undefined}
      ref={panel} style={{ height: dragHeight ?? heights[rows] ?? 0 }}>
      <div ref={content}>{blocks.map((block, index) =>
        <div className="trip-metrics-row" key={index} aria-hidden={index >= rows}
          style={{ visibility: index >= rows && dragHeight === null ? 'hidden' : undefined }}>{block}</div>)}</div>
    </div>
    {footer}
    {topHandle && createPortal(handle, topHandle)}
  </>;
}
