import { TimePicker } from '../../ui/Picker';
import { EndTripButton, ManualTripCard } from './ManualTripCard';
import { supportsManualTrips } from '../../platform/iosTrip';
import { harmonyPhoneRecordingIssue } from '../../platform/recorder';
import { Capacitor } from '@capacitor/core';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { MouseEvent, ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ChildPageLink, useOpenChildPage, useSavedPageView } from '../../ui/pageNavigation';
import { useModelContext } from '../context';
import { AppBar, Hint, Row, Section, Seg, Sheet, SheetButtons, clock, stamp, value } from '../../ui/components';
import { SlidingSelector } from '../../ui/SlidingSelector';
import { Icon } from '../../ui/Icon';
import { MileageNotice } from './Energy';
import { localDay } from '../../data/ha/measurements';
import { haTripTrack } from '../../data/ha/ledger';
import { defaultRecordSource, sourceUsesPhone } from '../../data/preferences';
import { demoActiveCharge } from '../../data/demo';
import type { Charge, TrackSample, Trip } from '../../data/ha/measurements';
import { recordPeriods, periodStart, periodTitles, type RecordPeriod } from '../../data/recordPeriod';
import { displayedChargeFee } from '../../data/tariff';
import { ChargePlace } from './ChargePlace';
import { EditChargeFee } from './EditChargeFee';
import { ExportTrack } from './ExportTrack';
import { MotionValue, SummaryReadings } from './MotionValue';
import { MotionRefresh } from './useChartReveal';
import { RecordSummary, DayTotals, chargeMinutes } from './RecordSummary';
import { AmapView, useMapStyle } from '../vehicle/AmapView';
import { mapPoint } from '../vehicle/Location';
import { useAmapAddress, useCachedAddressLookup } from '../vehicle/amapServices';
import { Timeline, chargeTimeline, tripTimeline } from './Timeline';
import { DetailMetrics, MoreTripMetrics, ExpandableMetrics, RecordFaces, useRecordFace } from './DetailMetrics';
import { useRecordTemperatures } from './useRecordTemperature';
import { VirtualRecordRows } from './VirtualRecordRows';
import { RecordRow, recordViews, type RecordView, demoPlace } from './RecordRow';
import { ExportRecords } from './ExportRecords';

const types = { ac: '交流 · 慢充', dc: '直流 · 快充', mixed: '多种类型', unknown: '类型未知' };
const socText = (soc: number | null | undefined) => soc == null ? '—' : value(soc, 1) + '%';
const recordMapHeight = 'var(--record-map-height)';

function Badge({ source }: { source: string }) {
  return <span className={'src-badge src-' + (source === 'ha' ? 'ha' : 'phone')}>{source === 'ha' ? 'HA' : source === 'live' ? '零跑云' : '手机'}</span>;
}
function RecordRange({ period, select, kind }: { period: RecordPeriod; select: (p: RecordPeriod) => void; kind: string }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', dismiss, true);
    return () => document.removeEventListener('pointerdown', dismiss, true);
  }, [open]);
  return <div ref={root} className="record-range" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  }} onKeyDown={event => {
    if (open && event.key === 'Escape') { setOpen(false); trigger.current?.focus(); }
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    if (!open) { flushSync(() => setOpen(true)); root.current?.querySelector<HTMLButtonElement>('[aria-pressed=true]')?.focus(); return; }
    const options = Array.from(root.current?.querySelectorAll<HTMLButtonElement>('[aria-pressed]') ?? []);
    const current = options.indexOf(document.activeElement as HTMLButtonElement);
    options[(current + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length]?.focus();
  }}>
    <button ref={trigger} type="button" className="record-range-toggle" aria-label={kind + '时间范围，' + periodTitles[period]}
      onClick={() => setOpen(!open)} aria-expanded={open} aria-controls={id}>
      <Icon name="periodFilter" size={21} />
    </button>
    {open && <div className="range-menu" id={id} role="group" aria-label={kind + '时间范围'}>
      {recordPeriods.map(key => <button type="button" key={key} aria-pressed={period === key} onClick={() => {
        select(key); setOpen(false); trigger.current?.focus();
      }}>{periodTitles[key]}{period === key && <Icon name="check" size={15} />}</button>)}
    </div>}
  </div>;
}

function liveReading(reading: number | null | undefined, unit: string, digits = 1) {
  return reading == null ? '—' : `${value(reading, digits)} ${unit}`;
}

function RecordingCard({ title, metrics, tripId }: { title: string; metrics: [label: string, reading: string][]; tripId?: string }) {
  return <section className="card recording" aria-label={title}>
    <div className="rec-left"><span className="rec-dot" aria-hidden="true" /><b>{title}</b>{tripId && <EndTripButton key={tripId} id={tripId} />}</div>
    <dl className="recording-metrics">
      {metrics.map(([label, reading]) => <div key={label}>
        <dt className="tiny muted">{label}</dt><dd className="num"><MotionValue text={reading} /></dd>
      </div>)}
    </dl>
  </section>;
}

function tripTrackKey(m: ReturnType<typeof useModelContext>, id: string, active: boolean) {
  return ['ha', 'trip-track', m.ha.config?.localScope, m.ha.config?.url, m.ha.vin, id, active, m.usesHA] as const;
}

export function RecordsPage({ tab, active, view, changeView, readings }: {
  readings: Map<number, string>;
  tab: 0 | 1; active: boolean; view: RecordView; changeView: (view: RecordView) => void;
}) {
  const m = useModelContext();
  const [, update] = useSearchParams();
  const savedView = useSavedPageView();
  const folds = active ? savedView?.folds : undefined;
  const { style: mapStyle } = useMapStyle();
  const [pendingDelete, setPendingDelete] = useState<{ scope: string; row: Trip | Charge }>();
  const [deleteIssue, setDeleteIssue] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [exportId, setExportId] = useState<string>();
  useEffect(() => {
    if (!active) { setExportId(undefined); setPendingDelete(undefined); }
  }, [active]);
  const kind = tab ? 'charges' : 'trips';
  const tripView = recordViews.some(([key]) => key === view) ? view : 'simple';
  const client = useQueryClient();
  const cachedAddress = useCachedAddressLookup(!m.simulated && m.canSee('location') && !tab &&
    tripView !== 'simple' && m.recordPeriod !== 'recent');
  function tripPlaces(row: Trip) {
    if (tripView === 'simple' || !m.canSee('location') || !row.endedAt) return;
    if (m.simulated && row.route.length) return [demoPlace(row), demoPlace(row, true)] as const;
    if (!cachedAddress || m.simulated) return;
    const track = row.id.startsWith('ha-trip-')
      ? client.getQueryData<TrackSample[]>(tripTrackKey(m, row.id.slice(8), false)) : undefined;
    const first = track?.[0]?.position ?? row.route[0];
    const last = track?.at(-1)?.position ?? row.route.at(-1);
    if (!first || !last || first.coordinate === 'unknown' || last.coordinate === 'unknown') return;
    const from = cachedAddress(mapPoint(first)), to = cachedAddress(mapPoint(last));
    if (from && to) return [from, to] as const;
  }
  const [motionRefresh, setMotionRefresh] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const listHeader = useRef<HTMLDivElement>(null);
  function selectView(view: RecordView) {
    if (view === tripView) return;
    const toolbar = listHeader.current;
    const viewport = toolbar?.closest('.app-view');
    const top = toolbar?.getBoundingClientRect().bottom ?? 0;
    const anchor = Array.from(viewport?.querySelectorAll<HTMLElement>('.record-fold-toggle, .trip-row') ?? [])
      .find(element => element.getBoundingClientRect().bottom > top);
    const previous = anchor?.getBoundingClientRect().top ?? 0;
    flushSync(() => changeView(view));
    if (viewport && anchor?.isConnected) viewport.scrollTop += anchor.getBoundingClientRect().top - previous;
  }
  const selectTab = (i: number) => update({ tab: i === 1 ? 'charges' : 'trips' }, { replace: true });
  const demoCharging = m.simulated && m.current.charging === 'charging';
  const { soc, power } = m.current;
  const { demoTrip } = m;
  const capacity = m.energySettings.capacityKwh;
  const demoCharge = useMemo(() => demoCharging ? demoActiveCharge(soc, power, Date.now(), capacity ?? undefined) : null, [demoCharging, soc, power, capacity]);
  const phoneTrip = m.cloudRecords.activeTrip;
  const phoneCharge = demoCharge ? { id: demoCharge.id, soc, kwh: demoCharge.kwh, powerKw: power } : m.cloudRecords.activeCharge;
  const activeTrip = m.simulated ? demoTrip && { record: demoTrip, speedKmh: m.current.speedKmh, distanceKm: demoTrip.distanceKm }
    : (m.usesPhone && phoneTrip) || (m.usesHA && m.ha.activeTrip);
  const showTripInRecorder = !!phoneTrip && m.usesPhone && !m.simulated && m.manualTrip.active && m.manualTrip.state?.vehicleId === m.vehicleId;
  const activeCharge = (m.usesPhone && phoneCharge) || (m.usesHA && !phoneTrip && m.ha.activeCharge);
  const chargeMetrics: [string, string][] = activeCharge ? [
    ['实时电量', socText(activeCharge.soc)], ['已充入电量', liveReading(activeCharge.kwh, 'kWh')],
    ['充电功率', liveReading(activeCharge.powerKw, 'kW')],
  ] : [];
  const showChargeInRecorder = !!phoneCharge && m.manualTrip.state?.ownsSampling;
  const period = m.recordPeriod, from = periodStart(period);
  const recent = period === 'recent';
  const tomorrow = new Date().setHours(24, 0, 0, 0);
  const trips = useMemo(() => m.records.trips.filter(row => row.startedAt >= from && row.startedAt < tomorrow), [m.records.trips, from, tomorrow]);
  const charges = useMemo(() => m.records.charges.filter(row => row.startedAt >= from && row.startedAt < tomorrow), [m.records.charges, from, tomorrow]);
  const currentTrip = activeTrip || undefined;
  const liveTripRecord = currentTrip?.record, liveTripDistance = currentTrip?.distanceKm;
  const activeTripRecord = useMemo(() => liveTripRecord ? { ...liveTripRecord, distanceKm: liveTripDistance ?? null } : undefined,
    [liveTripRecord, liveTripDistance]);
  const latestTrip = recent && (activeTripRecord ?? trips[0]);
  const currentCharge = recent && activeCharge ? demoCharge ?? m.findCharge(activeCharge.id) : undefined;
  const latestCharge = recent && (currentCharge?.active ? currentCharge : charges[0]);
  const cloudRecords = m.mode === 'cloud' && m.usesPhone;
  const permitted = m.canSee('mileage');
  const canExport = active && permitted && m.canSee('location') && !tab;
  const exporting = canExport && exportId ? m.findTrip(exportId) : undefined;
  const exportingCharge = active && permitted && tab && exportId ? charges.find(row => row.id === exportId) : undefined;
  const selected = active && permitted && !recent && pendingDelete?.scope === m.tripScope &&
    ('kwh' in pendingDelete.row) === !!tab ? pendingDelete.row : undefined;
  const label = tab ? '充电' : '行程';
  function requestDelete(row: Trip | Charge) {
    setDeleteIssue('');
    setPendingDelete({ scope: m.tripScope, row });
  }
  async function confirmDelete() {
    if (!selected || deleting) return;
    setDeleting(true);
    setDeleteIssue('');
    try {
      if ('kwh' in selected) await m.deleteCharge(selected.id);
      else await m.deleteTrip(selected.id);
      setPendingDelete(undefined);
    } catch (error) {
      setDeleteIssue(error instanceof Error ? error.message : '暂时无法删除，请重试。');
    } finally {
      setDeleting(false);
    }
  }
  async function refresh() {
    if (refreshing) return;
    setRefreshing(true);
    setMotionRefresh(n => n + 1);
    try {
      const ha = m.usesHA && m.ha.connected;
      const [results, cloud] = await Promise.all([
        ha ? m.ha.refresh() : undefined,
        cloudRecords && tab ? m.cloudRecords.refreshCharges({ cancelRefetch: false }) : undefined,
        cloudRecords && !tab ? m.refresh(true) : undefined,
      ]);
      if (cloud?.isError || results?.some(r => r && 'isError' in r && r.isError)) m.setToast('部分记录暂时无法刷新');
      else if (m.simulated) m.setToast('当前为本机演示记录');
      else if (ha || cloud) m.setToast('已刷新' + label + '记录');
      else if (!cloudRecords) m.setToast('当前仅显示本机记录');
    } catch { m.setToast('刷新失败，请稍后重试'); }
    finally { setRefreshing(false); }
  }
  return <><AppBar title={permitted ?
    <SlidingSelector label="记录类型" options={['行程', '充电']} selected={tab} change={selectTab} /> : '记录'}
    className="records-appbar"
    action={<div className="records-actions" role="group" aria-label="记录视图与设置">
      {permitted && <>
        <button type="button" className="appbar-action icon-action" aria-label="刷新记录" disabled={refreshing} aria-busy={refreshing}
          onClick={() => void refresh()}><Icon name="refresh" size={21} /></button>
        <RecordRange kind={label} period={period} select={m.setRecordPeriod} />
      </>}
      <ChildPageLink className="appbar-action icon-action" to="/records-source" aria-label="记录设置" title="记录设置"><Icon name="gear" size={21} /></ChildPageLink>
    </div>} />
    {exporting && <ExportTrack key={exporting.id} trip={exporting} close={() => setExportId(undefined)} />}
    {exportingCharge && <ExportRecords key={exportingCharge.id} trips={[]} charges={[exportingCharge]} singleCharge
      close={() => setExportId(undefined)} saved={() => { setExportId(undefined); m.setToast('已导出充电记录'); }} />}
    {selected && <Sheet title={'删除' + label} dismissOnBackdrop={false} swipeToClose={!deleting} close={() => { if (!deleting) setPendingDelete(undefined); }}>
      <p>{stamp(selected.startedAt)} · {'kwh' in selected ? liveReading(selected.kwh, 'kWh') : liveReading(selected.distanceKm, 'km')}</p>
      <p className="muted">仅从本机的{label}列表和导出中移除。云端和 Home Assistant 上的记录会保留。</p>
      {deleteIssue && <Hint kind="err">{deleteIssue}</Hint>}
      <SheetButtons cancel={() => { if (!deleting) setPendingDelete(undefined); }} action={() => void confirmDelete()}
        label={deleting ? '正在删除…' : '确认删除'} disabled={deleting} danger />
    </Sheet>}
    <div className="page records-page" data-platform={Capacitor.getPlatform()}>
    {!permitted ? <MileageNotice /> : <>
      {m.source === 'ha' && m.ha.error && <Hint kind="warn">{m.ha.error} <Link to="/ha" className="link">查看连接</Link></Hint>}
      {m.source === 'ha' && !m.ha.vin && <Hint>{m.ha.identifying ? '正在识别 HA 车辆…' : '需要连接 HA 并识别到车辆。'} <Link className="link" to="/ha">设置 HA</Link></Hint>}
      {cloudRecords && m.background.supported && !m.background.active && !m.background.busy &&
        <Hint kind="warn">{m.background.notice || '手机后台记录未运行，锁屏后可能漏记。'} <button className="link" onClick={() => void m.background.setActive(true)}>开启后台记录</button></Hint>}
      {/* In list mode the summary button is the first tab stop. Focusing both
          it and the entire list would leave a ring around all rows on iOS. */}
      <div className="record-panel" id="record-panel" role="tabpanel" aria-labelledby={'record-tab-' + tab} tabIndex={recent ? 0 : undefined}>
        {!recent && <>
          <MotionRefresh.Provider value={motionRefresh}>
            <SummaryReadings.Provider value={active ? readings : undefined}>
              <RecordSummary tab={tab} trips={trips} charges={charges} period={period} />
            </SummaryReadings.Provider>
          </MotionRefresh.Provider>
          <div className="record-list-heading" ref={listHeader}>
            <h2>{label}记录</h2>
            <div role="group" aria-label={label + '显示'}>
              {recordViews.map(([key, name, icon]) => <button key={key} type="button" aria-pressed={tripView === key}
                aria-label={name} title={name} onClick={() => selectView(key)}><Icon name={icon} size={19} /></button>)}
            </div>
          </div>
        </>}
        {m.mode === 'cloud' && tab === 0 && m.cloudRecords.issue && <Hint>{m.cloudRecords.issue}</Hint>}
        {recent ? <>
            <ManualTripCard charging={tab === 1} />
            {tab === 0 ? latestTrip ? <>
              <RecordMeta status={activeTrip ? '正在记录行程' : undefined} tripId={activeTrip && !showTripInRecorder ? latestTrip.id : undefined} row={latestTrip}
                onExport={canExport && !activeTrip ? () => setExportId(latestTrip.id) : undefined} />
              <TripDetailContent key={latestTrip.id} trip={latestTrip} active={!!activeTrip} speed={activeTrip ? activeTrip.speedKmh : undefined} />
            </> : m.tripsLoading || m.ha.rangeLoading ? <p className="muted" role="status">正在读取行程…</p> : <EmptyRecords kind="行程" /> :
              latestCharge ? <>
                <RecordMeta status={currentCharge?.active ? '正在记录充电' : undefined} row={latestCharge} />
                <ChargeDetailContent key={latestCharge.id} charge={latestCharge} />
              </> : m.chargesLoading || m.ha.rangeLoading ? <p className="muted" role="status">正在读取充电记录…</p> : <EmptyRecords kind="充电" />}
          </> :
          tab === 0 ? <>
            <ManualTripCard />
            {activeTrip && !showTripInRecorder && <RecordingCard title="正在记录行程" tripId={activeTrip.record.id} metrics={[
              ['实时车速', liveReading(activeTrip.speedKmh, 'km/h', 0)],
              ['已行驶里程', liveReading(activeTrip.distanceKm, 'km')],
            ]} />}
            {m.ha.rangePartial && <p className="tiny muted record-summary-note">部分行程历史暂不可用。</p>}
            {m.ha.rangeLoading && <p className="tiny muted record-summary-note" role="status">正在读取行程历史…</p>}
            {!trips.length && !!m.records.trips.length && <p className="muted record-period-empty">该时段暂无行程记录。</p>}
            {!m.records.trips.length && <EmptyRecords kind="行程" />}
            <RecordDays active={active} key={JSON.stringify([m.tripScope, kind, period])} rows={trips} unit="段" byMonth={period === 'all'} view={tripView} folds={folds}
              render={row => <RecordRow key={row.id} row={row} view={tripView} mapStyle={mapStyle} places={tripPlaces(row)}
                onExport={canExport ? () => setExportId(row.id) : undefined}
                onDelete={m.canDeleteTrip(row.id) ? () => requestDelete(row) : undefined} />} />
          </> : <>
            <ManualTripCard charging metrics={showChargeInRecorder ? chargeMetrics : undefined} />
            {activeCharge && !showChargeInRecorder && <RecordingCard title="正在记录充电" metrics={chargeMetrics} />}
            {m.ha.rangePartial && <p className="tiny muted record-summary-note">部分充电记录暂不可用。</p>}
            {m.ha.rangeLoading && <p className="tiny muted record-summary-note" role="status">正在读取充电历史…</p>}
            {!charges.length && !!m.records.charges.length && <p className="muted record-period-empty">该时段暂无充电记录。</p>}
            {!m.records.charges.length && (!cloudRecords ? <EmptyRecords kind="充电" /> : <div className="card empty"><div className="confirm-ic"><Icon name="plug" /></div>
              <b>{m.cloudRecords.loading ? '正在读取充电记录…' : m.cloudRecords.error && cloudRecords ? '无法读取充电记录' : '暂无充电记录'}</b>
              {cloudRecords && m.cloudRecords.error && <button className="btn secondary sm" onClick={() => void m.cloudRecords.refreshCharges()}>重试</button>}</div>)}
            <RecordDays active={active} key={JSON.stringify([m.tripScope, kind, period])} rows={charges} unit="次" byMonth={period === 'all'} view={tripView} folds={folds}
              render={row => <RecordRow key={row.id} row={row} view={tripView} mapStyle={mapStyle}
                onExport={active && !row.active ? () => setExportId(row.id) : undefined}
                onDelete={m.canDeleteCharge(row) ? () => requestDelete(row) : undefined} />} />
          </>}
      </div>
    </>}
  </div></>;
}

function RecordDate({ row, date, showSoc = false }: { row: Trip | Charge; date: string; showSoc?: boolean }) {
  return <span className="record-date"><time dateTime={new Date(row.startedAt).toISOString()}>{date}</time>
    {showSoc && (row.socStart != null || row.socEnd != null) && <span className="record-date-soc">电量 {socText(row.socStart)} → {socText(row.socEnd)}</span>}</span>;
}

function ExportButton({ open }: { open: () => void }) {
  return <button type="button" className="iconbtn" aria-label="导出轨迹" onClick={open}><Icon name="download" size={20} /></button>;
}

function RecordMeta({ status, row, tripId, onExport }: { status?: string; row: Trip | Charge; tripId?: string; onExport?: () => void }) {
  return <div className="record-meta"><RecordDate row={row} date={stamp(row.startedAt)} showSoc={'speeds' in row} />
    {status && <span className="record-meta-status">{status}</span>}<Badge source={row.source} />
    {tripId && <EndTripButton key={tripId} id={tripId} />}{onExport && <ExportButton open={onExport} />}</div>;
}

function RecordMonth({ month, count, unit, fold, initiallyOpen, children }: {
  month: string; count: number; unit: string; fold: string; initiallyOpen: boolean; children: () => ReactNode;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const id = useId();
  return <section className="record-month record-fold">
    <button type="button" className="trip-day record-fold-toggle" data-page-fold={fold} aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
      <Icon name="calendar" size={16} /><b className="month-title">{month.slice(0, 4)} 年 {Number(month.slice(5))} 月</b>
      <span>{count} {unit}</span><Icon name="chevron" size={14} />
    </button>
    <div id={id} className="record-month-items" hidden={!open}>{open && children()}</div>
  </section>;
}

function RecordDay({ summary, renderItems, lazy, fold, initiallyOpen }: {
  summary: ReactNode; renderItems: () => ReactNode; lazy: boolean; fold: string; initiallyOpen: boolean;
}) {
  const details = useRef<HTMLDetailsElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const motion = useRef<Animation | null>(null);
  const [visited, setVisited] = useState(initiallyOpen);
  function toggle(event: MouseEvent<HTMLElement>) {
    const el = details.current, content = body.current;
    if (!el || !content) return;
    event.preventDefault();
    const open = el.open && el.dataset.closing !== 'true';
    if (!open && lazy && !visited) flushSync(() => setVisited(true));
    const from = el.open ? content.getBoundingClientRect().height : 0;
    motion.current?.cancel();
    delete content.dataset.folding;
    delete el.dataset.closing;
    if (!event.detail || matchMedia('(prefers-reduced-motion: reduce)').matches || !content.animate) {
      el.open = !open;
      return;
    }
    el.open = true;
    if (open) el.dataset.closing = 'true';
    const to = open ? 0 : content.scrollHeight;
    content.dataset.folding = 'true';
    const animation = content.animate([{ height: `${from}px`, opacity: open ? 1 : .55 },
      { height: `${to}px`, opacity: open ? .55 : 1 }], { duration: open ? 170 : 210, easing: 'cubic-bezier(.23,1,.32,1)' });
    motion.current = animation;
    animation.onfinish = () => {
      el.open = !open;
      delete el.dataset.closing;
      delete content.dataset.folding;
      motion.current = null;
    };
  }
  return <details className="record-fold record-day" data-page-fold={fold} ref={details} open={initiallyOpen} onToggle={event => { if (event.currentTarget.open) setVisited(true); }}>
    <summary className="trip-day record-fold-toggle" onClick={toggle}>{summary}</summary>
    <div className="record-day-items" ref={body}>{(!lazy || visited) && renderItems()}</div>
  </details>;
}

const shortDate = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric' });
const longDate = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' });

function RecordDays<T extends Trip | Charge>({ rows, unit, render, byMonth, view, folds, active }: {
  active: boolean;
  rows: T[]; unit: string; render: (row: T) => ReactNode; byMonth: boolean; view: RecordView; folds?: Record<string, boolean>;
}) {
  const orderedDays = useMemo(() => {
    const days = new Map<string, T[]>();
    for (const row of rows) {
      const day = localDay(row.startedAt);
      const group = days.get(day);
      if (group) group.push(row);
      else days.set(day, [row]);
    }
    return [...days].sort(([a], [b]) => b.localeCompare(a));
  }, [rows]);
  const now = new Date();
  const today = localDay(+now);
  const yesterday = localDay(now.setDate(now.getDate() - 1));
  function renderDay([day, group]: [string, T[]], index: number) {
    const relative = day === today ? '今天' : day === yesterday ? '昨天' : '';
    const dateLabel = (day.slice(0, 4) === today.slice(0, 4) ? shortDate : longDate).format(group[0].startedAt);
    const fold = 'record-' + unit + '-' + day;
    return <RecordDay key={day} fold={fold} lazy={byMonth || index >= 7}
      initiallyOpen={folds?.[fold] ?? (!byMonth && index < 7)} summary={<>
        <time dateTime={day}><b>{relative || dateLabel}</b>{relative && <span>{dateLabel}</span>}</time>
        <span className="day-count">{group.length} {unit}</span><DayTotals rows={group} />
        <Icon name="chevron" size={14} />
      </>} renderItems={() => <div className="record-rows" data-view={view}>
        {rows.length < 24 ? group.map(render) : <VirtualRecordRows rows={group} render={render} view={view} active={active} />}
      </div>} />;
  }
  if (!byMonth) return orderedDays.map(renderDay);
  const months = new Map<string, [string, T[]][]>();
  for (const entry of orderedDays) {
    const month = entry[0].slice(0, 7);
    const monthDays = months.get(month);
    if (monthDays) monthDays.push(entry);
    else months.set(month, [entry]);
  }
  return [...months].map(([month, monthDays]) => {
    const fold = 'record-' + unit + '-' + month;
    return <RecordMonth key={month} month={month} unit={unit} fold={fold} initiallyOpen={folds?.[fold] ?? false}
      count={monthDays.reduce((sum, [, group]) => sum + group.length, 0)}>{() => monthDays.map(renderDay)}</RecordMonth>;
  });
}

function EmptyRecords({ kind }: { kind: string }) {
  const m = useModelContext();
  const cloud = m.mode === 'cloud' && m.usesPhone;
  const ha = m.source === 'ha';
  const loading = ha && (m.ha.identifying || m.ha.recordSyncing);
  const unavailable = ha && (kind === '行程' ? m.ha.tripUnavailable : m.ha.chargeUnavailable);
  const title = loading ? `正在同步${kind}记录…` : unavailable ? `${kind}记录暂不可用` : `暂无${kind}记录`;
  if (m.source === 'off' && (kind === '行程' ? m.tripsLoading : m.chargesLoading)) return <p className="muted" role="status">正在读取{kind}记录…</p>;
  if (m.source === 'off') return <div className="card empty"><b>{title}</b><p className="tiny muted">当前已关闭采样，可选择数据源开始记录。</p>
    <ChildPageLink className="btn secondary sm" to="/records-source">选择数据来源</ChildPageLink></div>;
  return <div className="card empty"><div className="confirm-ic"><Icon name={kind === '行程' ? 'route' : 'plug'} /></div><b>{title}</b>
    {!loading && <p className="tiny muted">{ha ? unavailable ? '可在 HA 同步设置中重试并查看同步状态。' : '当前同步范围内没有可用记录。' :
      cloud ? '行程来自零跑云车况采样，车辆行驶后会生成记录。' : '手机记录需要登录零跑账号。'}</p>}
    <ChildPageLink className="btn secondary sm" to={m.source === 'ha' ? '/ha' : cloud ? '/records-source' : '/background-guide'}>{m.source === 'ha' ? '同步设置' : cloud ? '记录设置' : '手机记录设置'}</ChildPageLink></div>;
}

export function TariffSheet({ close }: { close: () => void }) {
  const m = useModelContext();
  const [draft, setDraft] = useState(m.baseTariff);
  const editEfficiency = m.mode === 'ha';
  const [issue, setIssue] = useState('');
  const mins = (time: string) => { const [h, m] = time.split(':').map(Number); return h * 60 + m; };
  function save() {
    const prices = [draft.ac.peak, draft.ac.valley, ...draft.dc.periods.map(p => p.price)];
    if (prices.some(p => !Number.isFinite(p) || p < 0)) {
      setIssue('请填写有效价格。'); return;
    }
    if (editEfficiency && [draft.ac.efficiency, draft.dc.efficiency].some(v => !(v >= 50 && v <= 100))) {
      setIssue('充电效率须为 50%–100%。'); return;
    }
    const count = new Uint8Array(1440);
    for (const p of draft.dc.periods) {
      const start = mins(p.start), end = mins(p.end);
      if (!Number.isFinite(start) || !Number.isFinite(end) || start === end) { setIssue('请填写完整的直流分时。'); return; }
      for (let t = start; t !== end; t = (t + 1) % 1440) count[t]++;
    }
    if (count.some(v => v !== 1)) { setIssue('直流时段须覆盖全天且互不重叠。'); return; }
    m.setTariff(draft); close();
  }
  function updatePeriod(index: number, fields: Partial<typeof draft.dc.periods[number]>) {
    setDraft({ ...draft, dc: { ...draft.dc, periods: draft.dc.periods.map((row, i) => i === index ? { ...row, ...fields } : row) } });
  }
  return <Sheet title="电价设置" sub="交流峰谷 · 直流分时" close={close} showClose className="tariff-sheet">
    <div className="tariff-section"><b>交流慢充</b><div className="tariff-grid">
      {([['peak', '峰电价 · 元/kWh'], ['valley', '谷电价 · 元/kWh'], ['efficiency', '交流效率 %']] as const)
        .filter(([key]) => key !== 'efficiency' || editEfficiency).map(([key, label]) => <label key={key}>{label}
        <input type="number" step="0.01" min={key === 'efficiency' ? 50 : 0} value={Number.isFinite(draft.ac[key]) ? draft.ac[key] : ''}
          onChange={e => setDraft({ ...draft, ac: { ...draft.ac, [key]: e.target.valueAsNumber } })} /></label>)}
      {([['valleyStart', '谷电开始'], ['valleyEnd', '谷电结束']] as const).map(([key, label]) => <label key={key}>{label}
        <TimePicker aria-label={label} value={draft.ac[key]} onValue={v => setDraft({ ...draft, ac: { ...draft.ac, [key]: v } })} /></label>)}
    </div></div>
    <div className="tariff-section"><b>直流快充</b><p className="tiny muted">时段须覆盖全天且互不重叠。</p>
      {draft.dc.periods.map((row, i) => <div className="period-row" key={i}>
        {(['start', 'end'] as const).map(key => <TimePicker key={key} aria-label={'时段 ' + (i + 1) + (key === 'start' ? ' 开始' : ' 结束')}
          value={row[key]} onValue={value => updatePeriod(i, { [key]: value })} />)}
        <input type="number" min="0" step="0.01" aria-label={'时段 ' + (i + 1) + ' 单价'}
          value={Number.isFinite(row.price) ? row.price : ''} onChange={e => updatePeriod(i, { price: e.target.valueAsNumber })} />
        <button className="del-period" aria-label="删除时段" onClick={() => setDraft({ ...draft, dc: { ...draft.dc, periods: draft.dc.periods.filter((_, ix) => ix !== i) } })}>×</button>
      </div>)}
      <button className="link" onClick={() => setDraft({ ...draft, dc: { ...draft.dc, periods: [...draft.dc.periods, { start: '00:00', end: '01:00', price: 0 }] } })}>+ 添加时段</button>
      {editEfficiency && <label className="tariff-row">直流效率 <input type="number" min="50" max="100" value={Number.isFinite(draft.dc.efficiency) ? draft.dc.efficiency : ''}
        onChange={e => setDraft({ ...draft, dc: { ...draft.dc, efficiency: e.target.valueAsNumber } })} />%</label>}
    </div>
    {issue && <p role="alert">{issue}</p>}
    <SheetButtons cancel={close} action={save} label="保存电价" />
  </Sheet>;
}

function DetailHeader({ row, charging = false, loading, active, onExport }: {
  row?: Trip | Charge; charging?: boolean; loading: boolean; active?: boolean; onExport?: () => void;
}) {
  const back = charging ? '/records?tab=charges' : '/records';
  const title = charging ? '充电详情' : '行程详情';
  if (!row) return <AppBar title={title} back={back} returnToOrigin sub={loading ? '正在读取日期…' : undefined} />;
  const trip = 'distanceKm' in row;
  const calendar = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' });
  const nextDay = row.endedAt != null && localDay(row.endedAt) !== localDay(row.startedAt);
  return <AppBar className="record-detail-header" back={back} returnToOrigin action={onExport && <ExportButton open={onExport} />} title={<span className="record-detail-title">
    <span className="sr-only">{title}，</span>
    <b>{value(trip ? row.distanceKm : row.kwh, 1)}</b> {trip ? 'km' : 'kWh'} <span>·</span>
    <b>{value(trip ? row.durationMin : chargeMinutes(row))}</b> 分钟
  </span>} sub={<span className="record-detail-date">{calendar.format(row.startedAt)} · {clock(row.startedAt)} – {active ? '现在' :
    <>{nextDay && calendar.format(row.endedAt!) + ' '}{clock(row.endedAt)}</>}</span>} />;
}

export function TripDetail({ restoringSession = false }: { restoringSession?: boolean }) {
  const m = useModelContext();
  const { id } = useParams();
  const saved = m.findTrip(id);
  const live = [m.usesHA && m.ha.activeTrip, m.usesPhone && m.cloudRecords.activeTrip]
    .find(row => row && (row.record.id === id || row.record.id === saved?.id));
  const liveRecord = live ? live.record : undefined;
  const liveDistance = live ? live.distanceKm : null;
  const trip = useMemo(() => liveRecord ? { ...liveRecord, distanceKm: liveDistance } : saved, [liveRecord, liveDistance, saved]);
  const loading = restoringSession || (!trip && m.tripsLoading);
  const [exporting, setExporting] = useState<string>();
  const swipe = useRef<{ x: number; y: number }>();
  const key = JSON.stringify([m.profileScope, m.tripScope, id]);
  const open = !loading && !live && trip && m.canSee('mileage') && m.canSee('location') ? () => setExporting(key) : undefined;
  return <><DetailHeader row={trip} loading={loading} active={!!live} onExport={open} />
    {open && exporting === key && trip && <ExportTrack key={key} trip={trip} close={() => setExporting(undefined)} />}
    <div className="page no-nav record-detail" onTouchStart={event => {
      const t = event.touches[0];
      swipe.current = open && event.touches.length === 1 &&
        !(event.target as Element).closest('button, a, input, dialog, .amap-view, .sample-timeline, [data-no-tab-swipe]')
        ? { x: t.clientX, y: t.clientY } : undefined;
    }} onTouchCancel={() => { swipe.current = undefined; }} onTouchEnd={event => {
      const from = swipe.current, t = event.changedTouches[0];
      swipe.current = undefined;
      if (from && t && from.x - t.clientX > Math.max(65, Math.abs(t.clientY - from.y) * 2)) open?.();
    }}>{!restoringSession && !m.canSee('mileage') ? <MileageNotice /> :
      !trip && !loading ? <Hint>未找到这段行程。</Hint> : <TripDetailContent key={id} trip={trip} loading={loading} restoringSession={restoringSession} active={!!live} speed={live ? live.speedKmh : undefined} animateRoute />}
    </div></>;
}

function TripDetailContent({ trip, loading = false, restoringSession = false, active = false, speed, animateRoute = false }: {
  trip?: Trip; loading?: boolean; restoringSession?: boolean; active?: boolean; speed?: number | null; animateRoute?: boolean;
}) {
  const m = useModelContext();
  const [selectedAt, selectSample] = useState<number | null>(null);
  const face = useRecordFace();
  const showRoute = m.canSee('location');
  const haId = trip?.id.startsWith('ha-trip-') ? trip.id.slice(8) : '';
  const track = useQuery({ queryKey: tripTrackKey(m, haId, active),
    queryFn: ({ signal }) => haTripTrack(m.ha.config!, m.ha.vin, haId, signal, 20_000, m.usesHA ? 'refresh' : 'saved-first'),
    networkMode: 'offlineFirst',
    enabled: !active && trip?.endedAt != null && m.canSee('mileage') && showRoute && !!haId && m.ha.connected && !!m.ha.vin, staleTime: 5 * 60_000 });
  const temperatures = useRecordTemperatures(trip, active);
  const samples = useMemo(() => tripTimeline(trip, showRoute ? track.data : undefined), [trip, showRoute, track.data]);
  const speedSamples = showRoute && track.data?.length ? track.data : trip?.speeds;
  const route = useMemo(() => showRoute ? samples.flatMap(sample => sample.position && sample.position.coordinate !== 'unknown'
    ? [{ ...mapPoint(sample.position), speed: sample.value }]
    : []) : [], [showRoute, samples]);
  const selected = selectedAt === null ? undefined : samples.find(sample => sample.at === selectedAt);
  const selectedPosition = selected?.position;
  const positionDetails = showRoute && selectedAt !== null ? selectedPosition && selectedPosition.coordinate !== 'unknown' ? [
    { label: '距起点', value: value(selected?.distanceKm, 2) + ' km' },
    { label: '定位', value: selectedPosition.lat.toFixed(5) + ', ' + selectedPosition.lon.toFixed(5) },
  ] : [{ label: '定位', value: '暂无定位' }] : undefined;
  const first = route[0], last = route.at(-1);
  const resolveEndpoints = showRoute && !m.simulated && !active && trip?.endedAt != null;
  const firstAddress = useAmapAddress(resolveEndpoints ? first : null).data;
  const lastAddress = useAmapAddress(resolveEndpoints ? last : null).data;
  const routePending = !first && (loading || track.isFetching || !!haId && m.ha.identifying);
  const displayMap = restoringSession || showRoute;
  const liveTrip = trip?.source === 'live';
  const showSamples = samples.some(row => row.value != null || row.soc != null) || temperatures.some(row => row.value != null);
  const routeDetails = displayMap && <div className="trip-legs" aria-busy={routePending}>
    {([['起点', first, 'start', firstAddress], [active ? '最新定位' : '终点', last, 'end', lastAddress]] as const).map(([label, point, pointClass, address]) => {
      const place = address || (m.simulated && point && trip ? demoPlace(trip, pointClass === 'end') : undefined);
      const coords = point ? point.lat.toFixed(5) + ', ' + point.lon.toFixed(5) : routePending ? '正在读取位置…' : '暂无定位';
      return <div key={label} className="trip-leg"><i aria-hidden="true" className={'leg-dot ' + pointClass} />
        <div className="trip-leg-body"><b>{label}</b><strong>{place || coords}</strong>{place && <small>{coords}</small>}</div>
        <time>{clock(point?.at)}</time></div>;
    })}
  </div>;
  return <div className="record-detail-content">
      {trip?.reconstructed && <Hint>{trip.mileageRemainder ? '本段为手机记录中尚未被 HA 行程覆盖的里程。' : '本段里程来自两次总里程表读数之差。'}起止时间为观测范围，实际驾驶时间未知。</Hint>}
      {displayMap && (first ? <AmapView lat={active && last ? last.lat : first.lat} lon={active && last ? last.lon : first.lon} height={recordMapHeight} route={route} live={active} illustrated={m.simulated}
        animateRoute={animateRoute && !active} selectedAt={selectedAt} onRouteSelect={at => {
          selectSample(at);
          if (at !== null && showSamples) face.showChart();
        }} /> :
        <div className="amap-view trip-map-placeholder" style={{ height: recordMapHeight }} role="status"><Icon name="map" size={22} />
          {loading ? '正在读取行程…' : routePending ? '正在读取 HA 轨迹…' : '暂无可用轨迹'}
        </div>)}
      {!displayMap && <Hint icon="shield">车辆定位未授权。</Hint>}
      {routeDetails}
      <RecordFaces face={face} title="行程数据" chart={trip && showSamples && <Timeline title="行程采样" unit="km/h" temperatures={temperatures}
        samples={samples} primarySamples={speedSamples} selectedAt={selectedAt} onSelect={selectSample} details={positionDetails} />}>
      <div className="trip-info trip-info-expandable" aria-busy={loading}><DetailMetrics items={[
        { icon: 'route', label: '里程', reading: value(trip?.distanceKm, 1), unit: 'km' },
        { icon: 'clock', label: '耗时', reading: value(trip?.durationMin), unit: '分钟' },
        { icon: 'battery', label: liveTrip ? '估算耗电' : '耗电', reading: value(trip?.energyKwh, 1), unit: 'kWh' },
        { icon: 'bolt', label: '百公里电耗', reading: value(trip?.efficiency, 1), unit: 'kWh/100km' },
        { icon: 'gauge', label: active ? '实时车速' : '平均速度', reading: value(active ? speed : trip?.avgSpeedKmh), unit: 'km/h' },
        { icon: 'locate', label: '轨迹点', reading: value(showRoute ? trip?.pointCount : null), unit: '个' },
      ]} />
      {trip && <MoreTripMetrics trip={trip} samples={samples} footer={<div className="detail-source"><Badge source={trip.source} />
        {trip.socStart != null || trip.socEnd != null ? <span>电量 {socText(trip.socStart)} → {socText(trip.socEnd)}</span> : null}
        {trip.gap && <span>采样存在缺口</span>}</div>} />}
      </div>
      </RecordFaces>
      {trip?.source === 'live' && trip.energyKwh === null && (m.energySettings.capacityKwh === null ?
        <Hint>设置电池可用容量后，可按行程起止电量估算耗电。 <ChildPageLink className="link" to="/vehicle-manage/energy">设置容量</ChildPageLink></Hint> :
        <Hint>需要记录到行程起止电量下降才能估算耗电。</Hint>)}
    </div>;
}

export function ChargeDetail({ restoringSession = false }: { restoringSession?: boolean }) {
  const m = useModelContext();
  const { id } = useParams();
  const charge = m.findCharge(id);
  const loadingCharge = restoringSession || (!charge && m.chargesLoading);
  return <><DetailHeader row={charge} charging loading={loadingCharge} active={charge?.active} />
    <div className="page no-nav record-detail">{!restoringSession && !m.canSee('mileage') ? <MileageNotice /> : !charge && !loadingCharge ?
      <Hint>未找到这次充电记录。</Hint> : <ChargeDetailContent key={id} charge={restoringSession ? undefined : charge} loading={loadingCharge} />}</div></>;
}

function ChargeDetailContent({ charge, loading = false }: { charge?: Charge; loading?: boolean }) {
  const m = useModelContext();
  const [selectedAt, selectSample] = useState<number | null>(null);
  const face = useRecordFace();
  const temperatures = useRecordTemperatures(charge, charge?.active);
  const temperature = useMemo(() => temperatures.reduce<number | null>((lowest, sample) =>
    sample.value === null ? lowest : Math.min(lowest ?? sample.value, sample.value), charge?.minRecordedBatteryTempC ?? null),
    [temperatures, charge?.minRecordedBatteryTempC]);
  const powerSamples = charge?.powerTimeline?.length ? charge.powerTimeline : charge?.powers;
  const samples = useMemo(() => chargeTimeline(charge), [charge]);
  const hasPowerSamples = !!powerSamples?.length;
  const showSamples = hasPowerSamples || !!charge?.socSamples?.length || temperatures.some(sample => sample.value !== null);
  const manual = charge && m.chargeFees.get(charge);
  const fee = charge && displayedChargeFee(charge, m.tariff, manual, m.chargeFees.rate.get(charge));
  const average = charge?.powers.length ? charge.powers.reduce((s, p) => s + p.value, 0) / charge.powers.length : null;
  const peak = charge?.powers.length ? charge.powers.reduce((n, p) => Math.max(n, p.value), 0) : null;
  const point = m.canSee('location') && charge?.position;
  const pin = point && point.coordinate !== 'unknown' ? mapPoint(point) : null;
  const rate = charge && m.chargeFees.rate.get(charge);
  const editorKey = JSON.stringify([m.chargeFees.scope, charge?.id]);
  const editable = charge && !charge.active;
  const breakdown = <div className="charge-breakdown">
    <div className="charge-cost-actions"><h3>费用明细</h3>
      {charge?.source === 'live' && <ChildPageLink className="link" to="/vehicle-manage/energy">修改充电效率<Icon name="chevron" size={14} /></ChildPageLink>}
    </div>
    <DetailMetrics items={[
      { icon: 'plug', label: '估算取电', reading: value(fee?.gridKwh, 1), unit: 'kWh' },
      { icon: 'battery', label: '设定充电效率', reading: value(fee?.estimate && m.tariff[fee.estimate.type].efficiency), unit: '%' },
      { icon: 'wallet', label: rate !== undefined ? '本次电价' : '平均电价', reading: value(fee?.estimate?.averagePrice, 3), unit: '元/kWh',
        action: editable && <EditChargeFee key={editorKey} charge={charge} rate /> },
    ]} />
    {charge && fee?.amount === null && <p className="tiny muted">估算电费需要充电量、充电类型和完整时段。</p>}
    {manual !== undefined && fee?.unitPrice != null && <p className="tiny muted">实付折合电价 {value(fee.unitPrice, 3)} 元/kWh</p>}
    {charge && (hasPowerSamples || charge.active || temperature != null) && <><h3>充电采样</h3>
      <DetailMetrics items={[
        { icon: 'bolt', label: '平均采样功率', reading: value(average, 1), unit: 'kW' },
        { icon: 'gauge', label: '最大功率', reading: value(peak, 1), unit: 'kW' },
        { icon: 'thermometer', label: '电池最低温', reading: value(temperature, 1), unit: '°C' },
        ...(charge.active ? [{ icon: 'bolt' as const, label: '充电功率', reading: value(powerSamples?.at(-1)?.value, 1), unit: 'kW' }] : []),
      ]} />
    </>}
    {charge && m.canSee('location') && <ChargePlace detail point={charge.position} />}
  </div>;
  return <div className="record-detail-content">
    {pin && <AmapView lat={pin.lat} lon={pin.lon} height={recordMapHeight} marker="charge" illustrated={m.simulated}
      name={m.simulated && charge ? demoPlace(charge) : '充电位置'} selectedAt={selectedAt ?? charge?.startedAt} />}
    <RecordFaces face={face} title="充电数据与费用" chart={charge && showSamples &&
      <Timeline title="充电采样" unit="kW" samples={samples} primarySamples={powerSamples} temperatures={temperatures}
        maxGap={900_000} selectedAt={selectedAt} onSelect={selectSample} />}>
      <div className="trip-info charge-info" aria-busy={loading}>
        <DetailMetrics items={[
          { icon: 'battery', label: charge?.energyBasis === 'soc' ? '估算充入电量' : charge?.energyBasis === 'official' ? '官方充入电量' : '充入电量', reading: value(charge?.kwh, 1), unit: 'kWh' },
          { icon: 'clock', label: '充电时长', reading: value(charge && chargeMinutes(charge)), unit: '分钟' },
          { icon: 'wallet', label: manual !== undefined ? '实付电费' : '预估电费', reading: value(fee?.amount, 2), unit: '元',
            action: editable && <EditChargeFee key={editorKey} charge={charge} /> },
          { icon: 'batterybar', label: '开始电量', reading: value(charge?.socStart, 1), unit: '%' },
          { icon: 'battery', label: charge?.active ? '当前电量' : '结束电量', reading: value(charge?.socEnd, 1), unit: '%' },
          { icon: 'plug', label: '充电类型', reading: charge ? types[charge.type].replace(' · ', '') : '—' },
        ]} />
        <ExpandableMetrics blocks={[breakdown]} footer={charge && <div className="detail-source">
          {m.simulated ? '演示记录' : <Badge source={charge.source ?? 'phone'} />}
          <span>{charge.active ? '充电中' : charge.partial ? '存在缺口' : '已完成'}</span>
          {!!samples.length && <span>{samples.length} 个采样点</span>}
        </div>} />
      </div>
    </RecordFaces>
  </div>;
}

const sources = [
  ['phone', '手机记录', '由 App 查询零跑云车况，行程保存在本机。'],
  ['ha', 'HA 同步', '只读同步详细行程、充电和历史采样。'],
  ['hybrid', '手机记录 + HA 同步', '手机继续记录，连接到同车 HA 后自动合并。'],
  ['off', '关闭记录', '停止采样与历史同步。'],
] as const;
export function RecordsSource() {
  const m = useModelContext();
  const [settings, setSettings] = useSearchParams();
  const { state } = useLocation();
  const navigate = useNavigate();
  const openChild = useOpenChildPage();
  const [cleanup, setCleanup] = useState(false);
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [selection, setSelection] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const ios = Capacitor.getPlatform() === 'ios';
  const iosRecording = supportsManualTrips();
  const phoneAction = iosRecording
    ? (m.simulated ? '选择后开启演示记录' : m.mode === 'ha' ? '登录零跑账号后可申请后台记录' : '选择后向 iOS 申请后台记录')
    : m.background.supported ? '选择后自动开启手机后台记录' : '';
  function closeTariff() {
    if (state?.tariffFromSettings) navigate(-1);
    else setSettings({}, { replace: true, state });
  }
  return <><AppBar title="记录与数据源" back="/records" returnToOrigin sub="行程与充电记录的来源" /><div className="page no-nav">
    <Section title="选择数据源">{sources.filter(([key]) => key !== 'hybrid' || m.mode !== 'ha').map(([key, label, note]) => {
      const disabled = !m.phoneRecordingAvailable && sourceUsesPhone(key);
      const badge = disabled ? '无法使用' : key === defaultRecordSource ? '默认' : key === 'ha' ? '推荐' : '';
      const description = disabled ? harmonyPhoneRecordingIssue : phoneAction && sourceUsesPhone(key)
        ? phoneAction + (key === 'hybrid' ? '，与同车 HA 行程合并。' : '。') : note;
      return <button type="button" key={key} className={'source-opt' + (key === m.source ? ' on' : '')} aria-pressed={key === m.source} disabled={disabled}
        onClick={() => { m.selectRecordSource(key); if (key === 'ha' || key === 'hybrid' && m.mode === 'cloud' && !m.ha.connected) openChild('/ha'); }}>
        <span className="radio" /><span className="so-body"><b>{label}</b><small>{description}</small></span>{badge && <span className="pill">{badge}</span>}</button>;
    })}{m.phoneRecordingAvailable && <p className="tiny muted">使用手机记录（含 HA 同步）会持续查询车况，可能加快手机耗电。</p>}</Section>
    {m.usesPhone && (m.manualTrip.available ? <ManualTripCard settings /> : <Section title={ios ? '后台记录' : '后台常驻'}><p className="tiny muted" role="status">{m.mode !== 'cloud' ? '登录零跑账号后可采集车辆上报。' :
      iosRecording ? (m.expired ? '登录已过期，请重新登录。' : '需要选择有里程授权的车辆。') :
      m.background.active ? '手机后台记录已启动。' : m.background.busy ? '正在切换后台记录…' :
        m.background.notice || (m.background.supported ? '手机后台记录未运行。' : '此平台在应用前台时查询车况。')}</p>
      {m.background.supported && !m.background.active && m.mode === 'cloud' && !m.expired && m.canSee('mileage') &&
        <button className="btn accent sm" disabled={m.background.busy} onClick={() => void m.background.setActive(true)}>继续记录</button>}
      <ChildPageLink className="btn secondary sm" to="/background-guide">{ios ? '查看 iPhone 后台记录指南' : '打开后台常驻设置'}</ChildPageLink></Section>)}
    {m.usesHA && <Section title="Home Assistant"><p className="tiny muted">{!m.ha.connected || m.ha.expired ? '未连接' :
      m.source === 'hybrid' && m.ha.error ? '等待连接 HA · 手机继续记录' : '已连接'}</p>
      <ChildPageLink className={m.ha.connected && !m.ha.expired ? 'btn secondary sm' : 'btn accent sm'} to="/ha">{m.ha.connected && !m.ha.expired ? '管理 HA 连接' : '登录 Home Assistant'}</ChildPageLink></Section>}
    {m.source === 'off' && <Hint>已关闭记录。已有行程和充电记录仍可查看。</Hint>}
      <Section title="充电费用">
        <Row icon="bolt" title="电价设置" sub="交流峰谷 · 直流分时" onClick={() => setSettings({ setting: 'tariff' }, { state: { ...state, tariffFromSettings: true } })} />
      </Section>
      <Section title="数据管理">
        <p className="tiny muted">旧版无法确认账号归属的删除标记和手工费用不再自动显示，部分已隐藏行程可能重新出现。Home Assistant 历史会重新同步。</p>
        <Row icon="clock" title="同步范围" sub={'Recorder 最近 ' + (m.ha.config?.days ?? 30) + ' 天'} right="修改"
          onClick={() => m.ha.config ? setSelection(true) : openChild('/ha')} />
        <Row icon="file" title="导出记录" label="导出记录" sub="CSV · 脱敏" onClick={() => setExportOpen(true)} disabled={!m.canSee('mileage')} />
        <Row icon="trash" title="清理本地记录" sub="本车的采样和同步副本" onClick={() => { setConfirm(''); setCleanup(true); }} />
      </Section>
      {settings.get('setting') === 'tariff' && <TariffSheet close={closeTariff} />}
      {exportOpen && m.canSee('mileage') && <ExportRecords {...m.records} key={m.tripScope}
        close={() => setExportOpen(false)} saved={() => { setExportOpen(false); m.setToast('已导出记录'); }} />}
      {selection && m.ha.config && <Sheet title="Recorder 同步范围" close={() => setSelection(false)} className="ha-range">
        <Seg options={[[7, '7 天'], [30, '30 天'], [90, '90 天']]} current={m.ha.config.days} label="同步范围"
          choose={days => { m.ha.setConfig({ ...m.ha.config!, days }); setSelection(false); }} /></Sheet>}
      {cleanup && <Sheet title="清理本地记录？" close={busy ? undefined : () => setCleanup(false)}>
        <p className="confirm-desc">本车的本地记录将永久删除。HA 服务器中的原始数据保留。输入「清除本地记录」确认。</p>
        <div className="field"><input aria-label="输入清除本地记录" value={confirm} onChange={e => setConfirm(e.target.value)} /></div>
        <SheetButtons cancel={() => { if (!busy) setCleanup(false); }} label="清除记录" danger disabled={confirm.trim() !== '清除本地记录' || busy} action={() => {
          setBusy(true);
          void m.clearLocal().then(() => { m.setToast('本车本地记录已清理'); setCleanup(false); }).catch(() => m.setToast('本地记录清理失败')).finally(() => setBusy(false));
        }} />
      </Sheet>}
  </div></>;
}
