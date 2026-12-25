import { vinTrackQuery } from './vinTrack';
import { TariffButton, TariffSheet } from './TariffSheet';
import { RecordingStatus } from './BackendRecording';
import { EndTripButton, ManualTripCard } from './ManualTripCard';
import { supportsManualTrips } from '../../platform/iosTrip';
import { harmonyPhoneRecordingIssue } from '../../platform/recorder';
import { Capacitor } from '@capacitor/core';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { ComponentProps, MouseEvent, ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ChildPageLink, useOpenChildPage, useSavedPageView } from '../../ui/pageNavigation';
import { PullToRefresh } from '../../ui/PullToRefresh';
import { SettingsPage } from '../settings/SettingsPage';
import { backendConnectionStatus } from '../account/connectionStatus';
import { useSetting } from '../../data/preferences';
import { useModelContext } from '../context';
import { AppBar, Hint, Row, Section, Seg, Sheet, SheetButtons, Switch, clock, stamp, value } from '../../ui/components';
import { SlidingSelector } from '../../ui/SlidingSelector';
import { Icon, type IconName } from '../../ui/Icon';
import { MileageNotice } from './MileageNotice';
import { localDay } from '../../data/ha/measurements';
import { haTripTrack } from '../../data/ha/ledger';
import { UnverifiedClearTarget } from '../../data/ha/clearTarget';
import { isVehicleVin, normalizedVin } from '../../data/ha/discovery';
import { recordSource } from '../../data/preferences';
import { demoActiveCharge } from '../../data/demo';
import type { Charge, TrackSample, Trip } from '../../data/ha/measurements';
import { recordPeriods, periodStart, periodTitles } from '../../data/recordPeriod';
import { displayedChargeFee } from '../../data/tariff';
import { ChargePlace } from './ChargePlace';
import { EditChargeFee } from './EditChargeFee';
import { ExportTrack } from './ExportTrack';
import { MotionValue, SummaryReadings } from './MotionValue';
import { MotionRefresh } from './useChartReveal';
import { RecordSummary, DayTotals, chargeMinutes } from './RecordSummary';
import { AmapView, useMapStyle } from '../vehicle/AmapView';
import { isReviewC10, reviewChargingStation } from '../appearance/c10Review';
import { mapPoint } from '../vehicle/Location';
import { useAmapAddress, useCachedAddressLookup } from '../vehicle/amapServices';
import { Timeline, chargeTimeline, tripTimeline } from './Timeline';
import { tripSocUsed } from '../../data/vehicleEnergy';
import { DetailMetrics, MoreTripMetrics, MetricBlocks, RecordFaces, useRecordFace } from './DetailMetrics';
import { useRecordTemperatures } from './useRecordTemperature';
import { VirtualRecordRows } from './VirtualRecordRows';
import { RecordRow, recordViews, type RecordView, demoPlace } from './RecordRow';
import { ExportArchive } from './ExportArchive';
import { ExportRecords } from './ExportRecords';

const types = { ac: '交流 · 慢充', dc: '直流 · 快充', mixed: '多种类型', unknown: '类型未知' };
const socText = (soc: number | null | undefined) => soc == null ? '—' : value(soc, 1) + '%';
const recordMapHeight = 'var(--record-map-height)';

function Badge({ source }: { source: string }) {
  const backend = useModelContext().recordsViaBackend;
  return <span className={'src-badge src-' + (source === 'ha' ? 'ha' : 'phone')}>{source === 'replay' ? '本机历史' : source === 'ha' ? backend ? '后端' : 'HA' : source === 'live' ? '零跑云' : '手机'}</span>;
}
const periods = recordPeriods.map(key => [key, periodTitles[key]] as const);

function RecordSelector<T extends string>({ label, options, current, select, active, view }: {
  label: string; options: readonly (readonly [T, string, IconName?])[]; current: T;
  select: (key: T) => void; active: boolean; view?: { expanded: boolean; apply: (expanded: boolean) => void };
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  function closeMenu() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }
  const [, name, icon] = options.find(([key]) => current === key) ?? options[0];
  useEffect(() => { if (!active) setOpen(false); }, [active]);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', dismiss, true);
    return () => document.removeEventListener('pointerdown', dismiss, true);
  }, [open]);
  return <div ref={root} className={view ? 'record-view' : 'record-range'} role="group" aria-label={label} onBlur={event => {
    if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  }} onKeyDown={event => {
    if (open && event.key === 'Escape') { closeMenu(); return; }
    if (open && view && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      event.preventDefault();
      const side = event.key === 'ArrowRight' ? 'last-child' : 'first-child';
      root.current?.querySelector<HTMLButtonElement>(`.range-menu > :${side} [aria-pressed=true]`)?.focus({ preventScroll: true });
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    if (!open) flushSync(() => setOpen(true));
    const menu = root.current?.querySelector('.range-menu');
    const column = document.activeElement?.closest('.range-menu > [role="group"]') ?? menu?.firstElementChild;
    const buttons = Array.from(column?.querySelectorAll<HTMLButtonElement>('[aria-pressed]') ?? []);
    const focused = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const target = event.key === 'Home' ? buttons[0] : event.key === 'End' ? buttons.at(-1) :
      focused < 0 ? buttons.find(button => button.getAttribute('aria-pressed') === 'true') :
      buttons[(focused + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length];
    target?.focus({ preventScroll: true });
  }}>
    <button ref={trigger} type="button" className={view ? 'record-view-toggle' : 'record-range-toggle'} aria-label={label + '，' + name}
      onClick={() => setOpen(!open)} aria-expanded={open} aria-controls={open ? id : undefined}>
      {view && icon ? <><Icon name={icon} size={20} /><span className="sr-only">{name}</span></>
        : <>{name}<Icon name="chevrond" size={14} /></>}
    </button>
    {open && <div className="range-menu" id={id}>
      <div role="group" aria-label={view ? '视图样式' : '时间范围'}>
        {options.map(([key, text, symbol]) => <button type="button" key={key} aria-pressed={current === key} aria-label={text} onClick={() => {
          select(key); closeMenu();
        }}>{symbol && <Icon name={symbol} size={17} />}{text}{current === key && <Icon name="check" size={15} />}</button>)}
      </div>
      {view && <div role="group" aria-label="记录分组" className="record-fold-options">
        {[true, false].map(expanded => {
          const text = expanded ? '默认展开' : '默认收起';
          return <button type="button" key={text} aria-label={text} aria-pressed={view.expanded === expanded}
            onClick={() => { view.apply(expanded); closeMenu(); }}>
            {text}{view.expanded === expanded && <Icon name="check" size={15} />}
          </button>;
        })}
      </div>}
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

function ChargeEnergySource({ record }: { record: Charge }) {
  const { energySettings, live } = useModelContext();
  if (!record.energyBasis || !live) return null;
  const capacity = energySettings.capacityKwh;
  const usesCapacity = record.energyBasis === 'soc' || (record.energyBasis === 'mixed' && !!record.energyComponents);
  const note = record.energyBasis === 'official' ? '采用官方记录' :
    record.energyBasis === 'power' ? '按采样功率和时间估算' :
    record.energyBasis === 'unknown' ? '原记录未注明电量来源，保留原值' :
    !usesCapacity ? '后端混合估算，原记录无法拆分' :
    capacity == null ? '还未设置电池容量，暂无法估算' :
    record.kwh === null ? '有效电量数据不足，暂无法估算' :
    (record.energyBasis === 'mixed' ? '按采样功率及电量变化混合估算' : '按电量变化估算') + ' · 本机容量 ' + capacity + ' kWh';
  return <p className="tiny muted energy-source">{note}{usesCapacity && <>
    {' '}<ChildPageLink className="link" to="/vehicle-manage/energy">{capacity == null ? '设置容量' : '修改容量'}</ChildPageLink>
  </>}</p>;
}

function tripTrackKey(m: ReturnType<typeof useModelContext>, id: string, active: boolean) {
  return ['ha', 'trip-track', m.ha.config?.localScope, m.ha.config?.url, m.ha.vin, id, active, m.usesHA && m.ha.autoSync] as const;
}

function RecordConnectionNotice() {
  const m = useModelContext();
  const [manualCheck, setChecking] = useState(false);
  const checking = manualCheck || m.ha.historyChecking;
  const [failed, setFailed] = useState(false);
  const full = m.mode === 'backend';
  const settings = full ? '/backend' : m.recordsViaBackend || m.recordService.configured ? '/backend?use=records' : '/ha';
  const canCheck = m.ha.historyIssue && !m.expired && (full || m.recordService.info);
  async function recheck() {
    if (!canCheck || checking) return;
    setChecking(true);
    setFailed(false);
    try {
      if (full) await m.restoreBackend();
      else await m.recordService.refresh();
    } catch {
      setFailed(true);
    } finally {
      setChecking(false);
    }
  }
  return <Hint kind="warn">
    {m.recordService.issue || m.ha.error}{' '}
    {canCheck && <button type="button" className="link" disabled={checking} aria-busy={checking}
      onClick={() => void recheck()}>{checking ? '正在核验…' : '重新核验'}</button>}{' '}
    <ChildPageLink to={settings} className="link">{settings === '/ha' ? 'HA 同步设置' : '账号与连接'}</ChildPageLink>
    {failed && !checking && <div role="status">{m.ha.autoRecovery ? '本次核验未通过，稍后会自动重试。' :
      '核验未通过，后端记录仍暂停显示。请检查连接和车辆权限。'}</div>}
  </Hint>;
}

export function RecordsPage({ tab, active, view, changeView, readings }: {
  readings: Map<number, string>;
  tab: 0 | 1; active: boolean; view: RecordView; changeView: (view: RecordView) => void;
}) {
  const m = useModelContext();
  const [, update] = useSearchParams();
  const savedView = useSavedPageView();
  const kind = tab ? 'charges' : 'trips';
  const [preference, setPreference] = useSetting<boolean | null>('recordDefaultExpanded.' + kind, null);
  const expanded = preference ?? (m.recordPeriod !== 'all');
  // Tabs stay mounted. Reset their groups on a fresh visit, but keep the scroll
  // anchor and manual folds when navigating back from a record detail.
  const [groups, setGroups] = useState({ active, revision: 0, restore: true });
  if (groups.active !== active) {
    const reset = active && !savedView && preference !== null;
    setGroups({ active, revision: groups.revision + Number(reset), restore: true });
  }
  function applyExpansion(value: boolean) {
    setPreference(value);
    setGroups({ active, revision: groups.revision + 1, restore: false });
  }
  const groupKey = JSON.stringify([m.tripScope, kind, m.recordPeriod, groups.revision]);
  const folds = active && groups.restore ? savedView?.folds : undefined;
  const { style: mapStyle } = useMapStyle();
  const [pendingDelete, setPendingDelete] = useState<{ scope: string; row: Trip | Charge }>();
  const [deleteIssue, setDeleteIssue] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [exportId, setExportId] = useState<string>();
  useEffect(() => {
    if (!active) { setExportId(undefined); setPendingDelete(undefined); }
  }, [active]);
  const tripView = recordViews.some(([key]) => key === view) ? view : 'simple';
  const client = useQueryClient();
  const cachedAddress = useCachedAddressLookup(!m.simulated && m.canSee('location') && !tab &&
    tripView !== 'simple' && m.recordPeriod !== 'recent');
  function tripPlaces(row: Trip) {
    if (tripView === 'simple' || !m.canSeeTripLocation(row) || !row.endedAt) return;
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
  const recordActions = useRef<HTMLDivElement>(null);
  function selectView(view: RecordView) {
    if (view === tripView) return;
    const toolbar = recordActions.current;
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
  const cloudRecords = m.live && m.usesPhone;
  const permitted = m.canSee('mileage');
  // The inert swipe preview needs the same button geometry as the active tab.
  const canExport = permitted && m.canSee('location') && !tab;
  const exporting = active && canExport && exportId ? m.findTrip(exportId) : undefined;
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
      const ha = m.usesHA && m.ha.connected && m.ha.autoSync;
      const [results, cloud, recorderChecked] = await Promise.all([
        ha ? m.ha.refresh() : undefined,
        cloudRecords && tab ? m.cloudRecords.refreshCharges({ cancelRefetch: false }) : undefined,
        m.checkRecorder?.(),
        cloudRecords && !tab ? m.refresh(true) : undefined,
      ]);
      if (cloud?.isError || results?.some(r => r && 'isError' in r && r.isError)) m.setToast('部分记录暂时无法刷新');
      else if (recorderChecked === false) m.setToast('暂时无法核验后端采集状态，请检查连接');
      else if (m.simulated) m.setToast('当前为本机演示记录');
      else if (ha || cloud) m.setToast('已刷新' + label + '记录');
      else if (!cloudRecords) m.setToast(m.recordsViaBackend ? '自动同步已关，可在「记录同步」中点立即同步' : '当前仅显示本机记录');
    } catch { m.setToast('刷新失败，请稍后重试'); }
    finally { setRefreshing(false); }
  }
  return <><AppBar title={permitted ?
    <SlidingSelector label="记录类型" options={['行程', '充电']} selected={tab} change={selectTab} /> : '记录'}
    className="records-appbar"
    action={<div ref={recordActions} className="records-actions" role="group" aria-label="记录视图与设置">
      {permitted && <RecordSelector label={label + '时间范围'} options={periods} current={period}
        select={m.setRecordPeriod} active={active} />}
      {permitted && !recent && <RecordSelector label={label + '显示'} options={recordViews} current={tripView}
        active={active} select={selectView} view={{ expanded, apply: applyExpansion }} />}
      <ChildPageLink className="appbar-action icon-action" to="/records-source" aria-label="记录设置" title="记录设置"><Icon name="gear" size={21} /></ChildPageLink>
    </div>} />
    {exporting && m.canSeeTripLocation(exporting) && <ExportTrack key={exporting.id} trip={exporting} close={() => setExportId(undefined)} />}
    {exportingCharge && <ExportRecords key={exportingCharge.id} trips={[]} charges={[exportingCharge]} singleCharge
      close={() => setExportId(undefined)} saved={() => { setExportId(undefined); m.setToast('已导出充电记录'); }} />}
    {selected && <Sheet title={'删除' + label} dismissOnBackdrop={false} swipeToClose={!deleting} close={() => { if (!deleting) setPendingDelete(undefined); }}>
      <p>{stamp(selected.startedAt)} · {'kwh' in selected ? liveReading(selected.kwh, 'kWh') : liveReading(selected.distanceKm, 'km')}</p>
      <p className="muted">将从本机这辆车的{label}列表和导出中移除，其他账号查看同一辆车时也会生效。服务器上的记录会保留。</p>
      {deleteIssue && <Hint kind="err">{deleteIssue}</Hint>}
      <SheetButtons cancel={() => { if (!deleting) setPendingDelete(undefined); }} action={() => void confirmDelete()}
        label={deleting ? '正在删除…' : '确认删除'} disabled={deleting} danger />
    </Sheet>}
    <div className="page records-page" data-platform={Capacitor.getPlatform()}>
    <PullToRefresh enabled={active && permitted} refreshing={refreshing} onRefresh={refresh} label="刷新记录" />
    {!permitted ? <MileageNotice /> : <>
      {m.vinHistoryError && <Hint kind="warn">部分本机历史暂未归档，请检查存储空间。原始记录仍保留。</Hint>}
      {m.usesHA && (m.recordService.issue || m.ha.error) && <RecordConnectionNotice key={m.tripScope} />}
      {!m.recordsViaBackend && m.source === 'ha' && !m.ha.vin && <Hint>{m.ha.identifying ? '正在识别 HA 车辆…' : '需要连接 HA 并识别到车辆。'} <Link className="link" to="/ha">设置 HA</Link></Hint>}
      {cloudRecords && m.background.supported && !m.background.active && !m.background.busy &&
        <Hint kind="warn">{m.background.notice || '手机后台记录未运行，锁屏后可能漏记。'} <button className="link" onClick={() => void m.background.setActive(true)}>开启后台记录</button></Hint>}
      {/* In list mode the summary button is the first tab stop. Focusing both
          it and the entire list would leave a ring around all rows on iOS. */}
      <div className="record-panel" id="record-panel" role="tabpanel" aria-labelledby={'record-tab-' + tab} tabIndex={recent ? 0 : undefined}>
        {!recent && <MotionRefresh.Provider value={motionRefresh}>
          <SummaryReadings.Provider value={active ? readings : undefined}>
            <RecordSummary tab={tab} trips={trips} charges={charges} period={period} />
          </SummaryReadings.Provider>
        </MotionRefresh.Provider>}
        {m.live && tab === 0 && m.cloudRecords.issue && <Hint>{m.cloudRecords.issue}</Hint>}
        {recent ? <>
            <ManualTripCard charging={tab === 1} />
            {tab === 0 ? latestTrip ? <>
              <RecordMeta status={activeTrip ? '正在记录行程' : undefined} tripId={activeTrip && !showTripInRecorder ? latestTrip.id : undefined} row={latestTrip}
                onExport={canExport && !activeTrip && m.canSeeTripLocation(latestTrip) ? () => setExportId(latestTrip.id) : undefined} />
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
            <RecordDays active={active} key={groupKey} expanded={expanded} rows={trips} unit="段" byMonth={period === 'all'} view={tripView} folds={folds}
              render={row => <RecordRow key={row.id} row={row} view={tripView} mapStyle={mapStyle} places={tripPlaces(row)}
                onExport={canExport && m.canSeeTripLocation(row) ? () => setExportId(row.id) : undefined}
                onDelete={m.canDeleteTrip(row.id) ? () => requestDelete(row) : undefined} />} />
          </> : <>
            <ManualTripCard charging metrics={showChargeInRecorder ? chargeMetrics : undefined} />
            {activeCharge && !showChargeInRecorder && <RecordingCard title="正在记录充电" metrics={chargeMetrics} />}
            {m.ha.rangeLoading && <p className="tiny muted record-summary-note" role="status">正在读取充电历史…</p>}
            {!charges.length && !!m.records.charges.length && <p className="muted record-period-empty">该时段暂无充电记录。</p>}
            {!m.records.charges.length && (!cloudRecords ? <EmptyRecords kind="充电" /> : <div className="card empty"><div className="confirm-ic"><Icon name="plug" /></div>
              <b>{m.cloudRecords.loading ? '正在读取充电记录…' : m.cloudRecords.error && cloudRecords ? '无法读取充电记录' : '暂无充电记录'}</b>
              {cloudRecords && m.cloudRecords.error && <button className="btn secondary sm" onClick={() => void m.cloudRecords.refreshCharges()}>重试</button>}</div>)}
            <RecordDays active={active} key={groupKey} expanded={expanded} rows={charges} unit="次" byMonth={period === 'all'} view={tripView} folds={folds}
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

function RecordDay({ summary, renderItems, fold, initiallyOpen }: {
  summary: ReactNode; renderItems: () => ReactNode; fold: string; initiallyOpen: boolean;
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
    if (!open && !visited) flushSync(() => setVisited(true));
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
    <div className="record-day-items" ref={body}>{visited && renderItems()}</div>
  </details>;
}

const shortDate = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric' });
const longDate = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' });

function RecordDays<T extends Trip | Charge>({ rows, unit, render, byMonth, view, folds, active, expanded }: {
  active: boolean; expanded: boolean;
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
  function renderDay([day, group]: [string, T[]]) {
    const relative = day === today ? '今天' : day === yesterday ? '昨天' : '';
    const dateLabel = (day.slice(0, 4) === today.slice(0, 4) ? shortDate : longDate).format(group[0].startedAt);
    const fold = 'record-' + unit + '-' + day;
    return <RecordDay key={day} fold={fold} initiallyOpen={folds?.[fold] ?? expanded} summary={<>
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
    return <RecordMonth key={month} month={month} unit={unit} fold={fold} initiallyOpen={folds?.[fold] ?? expanded}
      count={monthDays.reduce((sum, [, group]) => sum + group.length, 0)}>{() => monthDays.map(renderDay)}</RecordMonth>;
  });
}

function EmptyRecords({ kind }: { kind: string }) {
  const m = useModelContext();
  const cloud = m.live && m.usesPhone;
  const ha = m.source === 'ha';
  const loading = ha && (m.ha.identifying || m.ha.recordSyncing);
  const unavailable = ha && (kind === '行程' ? m.ha.tripUnavailable : m.ha.chargeUnavailable);
  if (ha && m.recordsViaBackend && (m.ha.historyIssue || m.recordService.issue)) {
    return <div className="card empty" role="status"><b>{kind}记录暂停显示</b>
      <p className="tiny muted">{m.ha.historyChecking ? '正在核验车辆和记录权限…' :
        m.ha.autoRecovery ? '可继续使用其他功能，匹配成功后会自动同步。' : '请检查后端连接，已保存的记录不会被删除。'}</p></div>;
  }
  const title = loading ? `正在同步${kind}记录…` : unavailable ? `${kind}记录暂不可用` : `暂无${kind}记录`;
  if (m.source === 'off' && (kind === '行程' ? m.tripsLoading : m.chargesLoading)) return <p className="muted" role="status">正在读取{kind}记录…</p>;
  if (m.mode === 'backend' && !m.usesPhone && (!m.usesHA || !m.ha.autoSync)) return <div className="card empty"><b>{title}</b>
    <p className="tiny muted">本机自动同步已关闭。可以手动同步后端已保存的{kind}记录。</p>
    <ChildPageLink className="btn secondary sm" to="/records-source">记录同步</ChildPageLink></div>;
  if (m.source === 'off') return <div className="card empty"><b>{title}</b><p className="tiny muted">本机已暂停新增和同步记录，已有记录保留。</p>
    <ChildPageLink className="btn secondary sm" to="/records-source">选择记录方式</ChildPageLink></div>;
  return <div className="card empty"><div className="confirm-ic"><Icon name={kind === '行程' ? 'route' : 'plug'} /></div><b>{title}</b>
    {!loading && <p className="tiny muted">{ha ? unavailable ? m.recordsViaBackend ? (m.mode === 'backend' ? '请在「记录同步」中检查后端连接。' : '请在记录与数据源中检查后端同步。') : '可在 HA 同步设置中重试并查看同步状态。' : '当前同步范围内没有可用记录。' :
      cloud ? m.mode === 'backend' ? '手机通过后端读取车况，车辆行驶后会生成记录。' : '行程来自零跑云车况采样，车辆行驶后会生成记录。' : 'App 后台记录需要登录零跑账号。'}</p>}
    <ChildPageLink className="btn secondary sm" to={ha && !m.recordsViaBackend ? '/ha' : ha || cloud ? '/records-source' : '/background-guide'}>{ha ? '同步设置' : cloud ? '记录设置' : 'App 后台记录设置'}</ChildPageLink></div>;
}

function DetailHeader({ row, charging = false, loading, active, onExport }: {
  row?: Trip | Charge; charging?: boolean; loading: boolean; active?: boolean; onExport?: () => void;
}) {
  const back = charging ? '/records?tab=charges' : '/records';
  const title = charging ? '充电详情' : '行程详情';
  if (!row) return <AppBar className="record-detail-header" title={title} back={back} returnToOrigin sub={loading ? '正在读取日期…' : undefined} />;
  const trip = 'distanceKm' in row;
  const calendar = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' });
  const nextDay = row.endedAt != null && localDay(row.endedAt) !== localDay(row.startedAt);
  return <AppBar className="record-detail-header" back={back} returnToOrigin action={onExport && <ExportButton open={onExport} />} title={<span className="record-detail-title">
    <span className="sr-only">{title}，</span>
    <b>{value(trip ? row.distanceKm : row.kwh, 1)}</b> {trip ? 'km' : 'kWh'} <span>·</span>
    <b>{value(trip ? row.durationMin : chargeMinutes(row))}</b> 分钟
    <Badge source={row.source} />
  </span>} sub={<span className="record-detail-date"><RecordDate row={row}
    date={calendar.format(row.startedAt) + ' · ' + clock(row.startedAt) + ' – ' + (active ? '现在' :
      (nextDay ? calendar.format(row.endedAt!) + ' ' : '') + clock(row.endedAt))} /></span>} />;
}

function RecordDetailLayout({ standalone, map, mapPlaceholder, noMapNotice, notice, showChart, children }: {
  standalone: boolean; map?: ComponentProps<typeof AmapView>; mapPlaceholder?: ReactNode; noMapNotice?: ReactNode; notice?: ReactNode; showChart: boolean;
  children: (topHandle?: HTMLDivElement | null) => ReactNode;
}) {
  const mapWindow = useRef<HTMLDivElement>(null);
  const [topHandle, setTopHandle] = useState<HTMLDivElement | null>(null);
  const panel = <div className="trip-map-panel">
    {standalone && <div className="trip-map-handle" ref={setTopHandle} hidden={showChart} />}
    <div className="trip-map-body">{notice}{children(standalone ? topHandle : undefined)}</div>
  </div>;
  if (!standalone || (!map && !mapPlaceholder)) return <div className="record-detail-content">
    {map ? <AmapView {...map} height={recordMapHeight} /> : mapPlaceholder ?
      <div className="amap-view trip-map-placeholder" style={{ height: recordMapHeight }} role="status">{mapPlaceholder}</div> : noMapNotice}
    {panel}
  </div>;
  return <div className="record-detail-content trip-map-layout">
    {/* Mount the measuring ref before AmapView reads it in its layout effect. */}
    <div ref={mapWindow} className="location-window">
      {!map && <div className="trip-map-status" role="status">{mapPlaceholder}</div>}
    </div>
    <div className="location-map">{map ? <AmapView {...map} mapWindow={mapWindow} height="100%" /> :
      <div className="amap-view trip-map-placeholder" aria-hidden="true" />}</div>
    {panel}
  </div>;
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
  const open = !loading && !live && trip && m.canSee('mileage') && m.canSeeTripLocation(trip) ? () => setExporting(key) : undefined;
  return <><DetailHeader row={trip} loading={loading} active={!!live} onExport={open} />
    {open && exporting === key && trip && <ExportTrack key={key} trip={trip} close={() => setExporting(undefined)} />}
    <div className="page no-nav record-detail" onTouchStart={event => {
      const t = event.touches[0];
      const address = (event.target as Element).closest('.trip-leg-body strong');
      swipe.current = open && event.touches.length === 1 && !(address && address.scrollWidth > address.clientWidth) &&
        !(event.target as Element).closest('button, a, input, dialog, .amap-view, .sample-timeline, [data-no-tab-swipe]')
        ? { x: t.clientX, y: t.clientY } : undefined;
    }} onTouchCancel={() => { swipe.current = undefined; }} onTouchEnd={event => {
      const from = swipe.current, t = event.changedTouches[0];
      swipe.current = undefined;
      if (from && t && from.x - t.clientX > Math.max(65, Math.abs(t.clientY - from.y) * 2)) open?.();
    }}>{!restoringSession && !m.canSee('mileage') ? <MileageNotice /> :
      !trip && !loading ? <Hint>未找到这段行程。</Hint> : <TripDetailContent key={id} trip={trip} loading={loading} restoringSession={restoringSession} active={!!live} speed={live ? live.speedKmh : undefined} standalone />}
    </div></>;
}

function TripDetailContent({ trip, loading = false, restoringSession = false, active = false, speed, standalone = false }: {
  trip?: Trip; loading?: boolean; restoringSession?: boolean; active?: boolean; speed?: number | null; standalone?: boolean;
}) {
  const m = useModelContext();
  const [selectedAt, selectSample] = useState<number | null>(null);
  const face = useRecordFace();
  const showRoute = m.canSeeTripLocation(trip);
  const haId = trip?.id.startsWith('ha-trip-') ? trip.id.slice(8) : '';
  const client = useQueryClient();
  const trackKey = tripTrackKey(m, haId, active);
  const canRead = !active && trip?.endedAt != null && m.canSee('mileage') && showRoute &&
    !!haId && m.ha.connected && !!m.ha.vin && !!m.ha.config;
  const track = useQuery({ queryKey: trackKey,
    queryFn: ({ signal }) => haTripTrack(m.ha.config!, m.ha.vin, haId, signal, 20_000, m.usesHA && m.ha.autoSync ? 'refresh' : 'saved-only'),
    networkMode: 'offlineFirst',
    enabled: canRead, staleTime: 5 * 60_000 });
  const manual = canRead && m.recordsViaBackend && !m.ha.autoSync && m.ha.canSync && trip?.pointCount !== 0;
  // A separate disabled query makes this button a one-shot read. Mount, focus,
  // reconnect and range changes can still only read saved samples in manual mode.
  const singleTrack = useQuery({
    queryKey: [...trackKey, 'manual', manual], enabled: false, gcTime: 0, retry: false, networkMode: 'always',
    queryFn: async ({ signal }) => {
      if (!manual || !m.ha.config) throw new Error('请先核对本车的记录授权。');
      const points = await haTripTrack(m.ha.config, m.ha.vin, haId, signal, 20_000, 'refresh', false);
      signal.throwIfAborted();
      m.ha.config.checkHistoryAccess?.();
      client.setQueryData(trackKey, points);
      client.setQueryData(['ha', 'export-track', m.ha.config.localScope, m.ha.config.url, m.ha.vin, haId, false], points);
      return points.length;
    },
  });
  const temperatures = useRecordTemperatures(trip, active);
  const cached = useQuery(vinTrackQuery(showRoute && !track.data?.length ? m.localTrack(trip) : undefined, trip, 'detail'));
  const points = showRoute ? track.data?.length ? track.data : cached.data : undefined;
  const samples = useMemo(() => tripTimeline(trip, points), [trip, points]);
  const speedSamples = points?.length ? points : trip?.speeds;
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
  const routePending = !first && (loading || track.isFetching || cached.isFetching || singleTrack.isFetching || !!haId && m.ha.identifying);
  const displayMap = restoringSession || loading || showRoute;
  const liveTrip = trip?.source === 'live';
  const showSamples = samples.some(row => row.value != null || row.soc != null) || temperatures.some(row => row.value != null);
  const routeDetails = displayMap && <div className="trip-legs" aria-busy={routePending}>
    {([['起点', first, 'start', firstAddress], [active ? '最新定位' : '终点', last, 'end', lastAddress]] as const).map(([label, point, pointClass, address]) => {
      const place = address || (m.simulated && point && trip ? demoPlace(trip, pointClass === 'end') : undefined);
      const coords = point ? point.lat.toFixed(5) + ', ' + point.lon.toFixed(5) : routePending ? '正在读取位置…' : '暂无定位';
      return <div key={label} className="trip-leg"><i aria-hidden="true" className={'leg-dot ' + pointClass} />
        <div className="trip-leg-body"><span className="sr-only">{label}</span><strong>{place || coords}</strong></div>
        <time>{clock(point?.at)}</time></div>;
    })}
  </div>;
  const notice = trip?.reconstructed && <Hint>{trip.mileageRemainder ? '本段为 App 后台记录中尚未被同步行程覆盖的里程。' : '本段里程来自两次总里程表读数之差。'}起止时间为观测范围，实际驾驶时间未知。</Hint>;
  const center = active && last ? last : first;
  return <RecordDetailLayout standalone={standalone} notice={notice} showChart={showSamples && face.view === 'chart'}
    noMapNotice={<Hint icon="shield">车辆定位未授权。</Hint>}
    mapPlaceholder={displayMap && <><Icon name="map" size={22} />
        {loading ? '正在读取行程…' : routePending ? m.recordsViaBackend ? '正在读取后端轨迹…' : '正在读取 HA 轨迹…' :
          manual && !singleTrack.isSuccess ? <div className="trip-track-once">
            <span>{singleTrack.isError ? '读取失败，请检查连接和授权。' : '本机还没有这段轨迹'}</span>
            <button type="button" className="link" onClick={() => void singleTrack.refetch({ cancelRefetch: false })}>读取本次轨迹</button>
          </div> : '暂无可用轨迹'}
      </>}
    map={displayMap && center ? {
      lat: center.lat, lon: center.lon, route, live: active, illustrated: m.simulated, animateRoute: standalone && !active,
      selectedAt, onRouteSelect: at => {
        selectSample(at);
        if (at !== null && showSamples) face.showChart();
      },
    } : undefined}>
    {topHandle => <>
      {routeDetails}
      <RecordFaces face={face} title="行程数据" chart={trip && showSamples && <Timeline title="行程采样" unit="km/h" temperatures={temperatures}
        samples={samples} primarySamples={speedSamples} selectedAt={selectedAt} onSelect={selectSample} details={positionDetails} />}>
      <div className="trip-info trip-info-expandable" aria-busy={loading}><DetailMetrics items={[
        { icon: 'route', label: '里程', reading: value(trip?.distanceKm, 1), unit: 'km' },
        { icon: 'clock', label: '耗时', reading: value(trip?.durationMin), unit: '分钟' },
        { icon: 'battery', label: liveTrip || trip?.energyBasis === 'soc' ? '估算耗电' : '耗电', reading: value(trip?.energyKwh, 1), unit: 'kWh' },
        { icon: 'bolt', label: '百公里电耗', reading: value(trip?.efficiency, 1), unit: 'kWh/100km' },
        { icon: 'gauge', label: active ? '实时车速' : '平均速度', reading: value(active ? speed : trip?.avgSpeedKmh), unit: 'km/h' },
        { icon: 'batterybar', label: '消耗电量', reading: value(tripSocUsed(trip?.socStart, trip?.socEnd), 1), unit: '%' },
      ]} />
      {trip && <MoreTripMetrics trip={trip} samples={samples} topHandle={topHandle}
        points={showRoute ? route.length || trip.pointCount : null}
        footer={trip.gap && <div className="detail-source">采样存在缺口</div>} />}
      </div>
      </RecordFaces>
      {trip && m.live && m.energySettings.capacityKwh == null &&
        (trip.energyBasis === 'soc' || trip.source === 'live' && !trip.energyBasis && trip.energyKwh == null) &&
        <div className="trip-capacity-hint"><Hint>设置电池可用容量后，可按行程起止电量估算耗电。
          <ChildPageLink className="link" to="/vehicle-manage/energy">设置容量</ChildPageLink>
        </Hint></div>}
    </>}
  </RecordDetailLayout>;
}

export function ChargeDetail({ restoringSession = false }: { restoringSession?: boolean }) {
  const m = useModelContext();
  const { id } = useParams();
  const charge = m.findCharge(id);
  const loadingCharge = restoringSession || (!charge && m.chargesLoading);
  return <><DetailHeader row={charge} charging loading={loadingCharge} active={charge?.active} />
    <div className="page no-nav record-detail">{!restoringSession && !m.canSee('mileage') ? <MileageNotice /> : !charge && !loadingCharge ?
      <Hint>未找到这次充电记录。</Hint> : <ChargeDetailContent key={id} charge={restoringSession ? undefined : charge} loading={loadingCharge} standalone />}</div></>;
}

function ChargeDetailContent({ charge, loading = false, standalone = false }: {
  charge?: Charge; loading?: boolean; standalone?: boolean;
}) {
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
  const reviewStation = charge && m.canSee('location') && (!point || point.coordinate === 'unknown') &&
    m.mode === 'backend' && isReviewC10(__LEAPMORE_C10_REVIEW__, m.backendInfo, m.vehicle);
  const pin = point && point.coordinate !== 'unknown' ? mapPoint(point) : reviewStation ? reviewChargingStation : null;
  const rate = charge && m.chargeFees.rate.get(charge);
  const editorKey = JSON.stringify([m.chargeFees.scope, charge?.id]);
  const editable = charge && !charge.active;
  const breakdown = <div className="charge-breakdown">
    <div className="charge-cost-actions"><h3>费用明细</h3>
      {charge && <TariffButton />}
      {charge && m.live && <ChildPageLink className="link" to="/vehicle-manage/energy">修改充电效率<Icon name="chevron" size={14} /></ChildPageLink>}
    </div>
    <DetailMetrics items={[
      { icon: 'plug', label: '估算取电', reading: value(fee?.gridKwh, 1), unit: 'kWh' },
      { icon: 'battery', label: '设定充电效率', reading: value(fee?.estimate && m.tariff[fee.estimate.type].efficiency), unit: '%' },
      { icon: 'wallet', label: rate !== undefined ? '本次电价' : '平均电价', reading: value(fee?.estimate?.averagePrice, 3), unit: '元/kWh',
        action: editable && <EditChargeFee key={editorKey} charge={charge} rate /> },
    ]} />
    {charge && <ChargeEnergySource record={charge} />}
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
    {charge && m.canSee('location') && (reviewStation
      ? <div className="charge-place charge-place-detail"><Icon name="locate" size={16} />{reviewChargingStation.name} · 示意位置</div>
      : <ChargePlace detail point={charge.position} />)}
  </div>;
  return <RecordDetailLayout standalone={standalone} showChart={showSamples && face.view === 'chart'}
    map={pin ? {
      lat: pin.lat, lon: pin.lon, marker: 'charge', illustrated: m.simulated || reviewStation,
      name: reviewStation ? reviewChargingStation.name : m.simulated && charge ? demoPlace(charge) : undefined,
      selectedAt: selectedAt ?? charge?.startedAt,
    } : undefined}>
    {topHandle => <RecordFaces face={face} title="充电数据与费用" chart={charge && showSamples &&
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
        <MetricBlocks defaultExpanded topHandle={topHandle} blocks={[breakdown]} footer={charge && (charge.active || charge.partial) &&
          <div className="detail-source">{charge.active ? '充电中' : '存在缺口'}</div>} />
      </div>
    </RecordFaces>}
  </RecordDetailLayout>;
}

function RecordMethods() {
  const m = useModelContext();
  const openChild = useOpenChildPage();
  const standalone = m.mode === 'ha';
  const direct = m.mode === 'cloud';
  const { configured, loading, issue } = m.recordService;
  const legacy = !m.recordsViaBackend && !!m.ha.settings;
  function toggleHistory() {
    if (!m.usesHA && !configured && !legacy && m.mode !== 'demo') {
      openChild(direct ? '/backend?use=records' : '/ha');
      return;
    }
    m.selectRecordSource(recordSource(m.usesPhone, !m.usesHA));
    if (!m.usesHA && !m.recordsViaBackend && !m.ha.connected) openChild('/ha');
  }
  const effect = m.usesPhone
    ? m.usesHA ? '手机记录和同步记录合并显示，重复行程只算一次。' : '仅用手机记录，后台运行会增加耗电。'
    : m.usesHA ? '仅同步已有记录，手机无需在后台采集。' : '已暂停新增和同步，保留本机已有记录。';
  return <Section title={standalone ? 'Home Assistant 只读连接' : '记录方式'}>
    {!standalone && <Row icon="phone" title="手机后台记录"
      sub={!m.phoneRecordingAvailable ? harmonyPhoneRecordingIssue : undefined}
      right={<Switch label="手机后台记录" checked={m.usesPhone}
        disabled={!m.phoneRecordingAvailable || m.background.busy || m.manualTrip.busy}
        action={() => m.selectRecordSource(recordSource(!m.usesPhone, m.usesHA))} />} />}
    <Row icon="server" title="从后端同步记录" right={<Switch label="从后端同步记录" checked={m.usesHA}
      disabled={loading} action={toggleHistory} />} />
    {direct && <Row icon="server" title={configured ? '管理记录后端' : '仅同步记录'} to="/backend?use=records" keepOrigin
      sub={configured ? '实时车况和控车仍用手机账号' : '连接魔搭、Docker 或 HA，保留手机登录'}
      right={loading ? '读取中' : issue ? '需检查' : configured ? m.usesHA ? '同步已开' : '同步暂停' : null} />}
    {!m.recordsViaBackend && <Row icon="home" title={legacy ? '管理 HA 同步' : 'HA 同步'} label="HA 同步"
      sub={direct ? '原有 Home Assistant 只读连接' : undefined} to="/ha" keepOrigin
      right={m.ha.expired ? '需授权' : m.ha.connected ? m.ha.error ? '连接中断' : '已连接' : '未连接'} />}
    <p role="status" className="tiny muted">{effect}</p>
    {issue && !m.usesHA && <RecordConnectionNotice />}
  </Section>;
}

function BackendHistorySettings({ chooseRange }: { chooseRange: () => void }) {
  const m = useModelContext();
  const { ha } = m;
  const full = m.mode === 'backend';
  const [syncing, setSyncing] = useState(false);
  const canCheck = !!m.checkRecorder;
  const [checking, setChecking] = useState(canCheck);
  useEffect(() => {
    // This component is keyed by the selected vehicle. Recheck on entry or
    // when saved credentials finish loading, not on each telemetry frame.
    if (!m.checkRecorder) { setChecking(false); return; }
    let active = true;
    setChecking(true);
    const finish = () => { if (active) setChecking(false); };
    void m.checkRecorder().then(finish, finish);
    return () => { active = false; };
  }, [canCheck]);
  const { config } = ha;
  const automatic = m.usesHA && !!config?.auto;
  function toggleAuto() {
    if (!config) return;
    // A previous version could stop all syncing, even after a local cleanup.
    // Only explicit opt-in can resume it. Preserve any existing phone recorder.
    if (!m.usesHA) m.selectRecordSource(recordSource(m.usesPhone, true));
    ha.setConfig({ ...config, auto: !automatic });
  }
  async function sync() {
    if (syncing || !ha.canSync || ha.syncing) return;
    setSyncing(true);
    try {
      const ok = await ha.syncNow();
      m.setToast(ok ? '已同步行程和充电记录' : '记录未能全部同步，请检查连接和授权');
    } catch {
      m.setToast('记录同步失败，请稍后重试');
    } finally { setSyncing(false); }
  }
  const connection = full ? backendConnectionStatus(m) : undefined;
  const needsCheck = ha.historyIssue || m.recordService.issue || ha.error;
  const historical = !!(needsCheck || connection?.attention || connection?.label === '正在连接');
  const problem = m.recorderCheck?.report.problem || m.recorderCheck?.report.archiveReady === false ||
    m.recorderCheck?.report.enabled === false;
  return <>
    <Section title="后端采集">
      {!m.canSee('mileage') ? <Hint kind="warn">当前车辆未授权里程，无法同步行程和充电记录。</Hint> :
        checking ? <p role="status" className="tiny muted">正在核验后端采集状态…</p> :
        m.recorderCheck ? <RecordingStatus check={m.recorderCheck} compact historical={historical} /> :
        <p className="tiny muted">{historical ? '上次检查 · 暂无采集记录' : '暂未获取后端采集状态。'}</p>}
      {!checking && !needsCheck && (problem || connection?.attention) && <Row icon="server" title="账号与连接" keepOrigin
        to={full ? '/backend' : '/backend?use=records'} right={connection?.attention ? connection.label : '需检查'} />}
      {needsCheck && <RecordConnectionNotice key={m.tripScope} />}
      {ha.privacyUnavailable && <Hint kind="warn">未授权定位，当前后端无法移除历史中的位置。同步已暂停，请升级后端后重试。</Hint>}
    </Section>
    {config && m.canSee('mileage') && <Section title="同步到这部手机">
      <Row icon="clock" title="上次同步" right={ha.lastRecordSync ? stamp(ha.lastRecordSync) : '暂无成功记录'} />
      <Row icon="refresh" title="自动同步到本机" right={<Switch label="自动同步到本机"
        checked={automatic} action={toggleAuto} />} />
      <Row icon="route" title="同步范围" right={config.days + ' 天'} onClick={chooseRange} />
      {ha.partialRecordSync && <Hint kind="warn">已同步后端现有记录，较早的充电记录可能不完整。</Hint>}
      <button className="btn secondary sm" type="button" disabled={syncing || ha.syncing || !ha.canSync}
        onClick={() => void sync()}>{syncing || ha.syncing ? '正在同步…' : '立即同步'}</button>
      <p className="tiny muted">{!automatic && '可手动同步或单独获取行程轨迹。'}关闭自动同步不影响后端采集、实时车况和控车。</p>
    </Section>}
    {m.hadPhoneSupplement && m.phoneRecordingAvailable && <Section title="原有手机补记">
      <Row icon="phone" title="保留手机补记" right={<Switch label="保留手机补记" checked={m.usesPhone}
        disabled={m.background.busy || m.manualTrip.busy}
        action={() => m.selectRecordSource(recordSource(!m.usesPhone, m.usesHA))} />} />
      <p className="tiny muted">沿用升级前的功能。开启后手机会额外向同一后端获取车况，增加耗电。关闭不影响后端采集。</p>
    </Section>}
  </>;
}
export function RecordsSource() {
  const m = useModelContext();
  const [settings, setSettings] = useSearchParams();
  const { state } = useLocation();
  const navigate = useNavigate();
  const openChild = useOpenChildPage();
  const [selection, setSelection] = useState(false);
  const ios = Capacitor.getPlatform() === 'ios';
  const iosRecording = supportsManualTrips();
  const background = m.background;
  const viaBackend = m.recordsViaBackend;
  const status = !m.live ? m.simulated ? '演示模式' : '未登录' :
    m.expired ? '登录已过期' : !m.canSee('mileage') ? '未授权里程' : background.busy ? '切换中' :
    background.active ? '记录中' : iosRecording || background.supported ? '未运行' : '仅前台';
  function closeTariff() {
    if (state?.tariffFromSettings) navigate(-1);
    else setSettings({}, { replace: true, state });
  }
  const full = m.mode === 'backend';
  return <SettingsPage title="记录同步" back="/records" className="records-source">
    {!full && <RecordMethods />}
    {viaBackend && (full || m.usesHA) && <BackendHistorySettings key={m.tripScope} chooseRange={() => setSelection(true)} />}
    {!viaBackend && m.usesHA && <Section title="同步到这部手机">
      <Row icon="clock" title="同步范围" right={(m.ha.config?.days ?? 30) + ' 天'}
        onClick={() => m.ha.config ? setSelection(true) : openChild('/ha')} />
    </Section>}
    {m.usesPhone && (m.manualTrip.available ? <ManualTripCard settings /> : <Section>
      <Row icon="phone" title={ios ? '查看 iPhone 后台记录指南' : '打开后台常驻设置'} right={status} to="/background-guide" keepOrigin />
      {background.notice && <div role="status">{background.notice}</div>}
      {background.supported && !background.active && m.live && !m.expired && m.canSee('mileage') &&
        <button className="btn accent sm" disabled={background.busy} onClick={() => void background.setActive(true)}>继续记录</button>}
    </Section>)}
    <Section title="相关设置">
      <Row icon="bolt" title="电价设置" onClick={() => setSettings({ setting: 'tariff' }, { state: { ...state, tariffFromSettings: true } })} />
      <Row icon="file" title="数据管理" to="/data-management" keepOrigin sub="导出与清除本机记录" />
    </Section>
    {settings.get('setting') === 'tariff' && <TariffSheet close={closeTariff} />}
    {selection && m.ha.config && <Sheet title={viaBackend ? '后端同步范围' : 'Recorder 同步范围'} close={() => setSelection(false)} className="ha-range">
      <Seg options={[[7, '7 天'], [30, '30 天'], [90, '90 天']]} current={m.ha.config.days} label="同步范围"
        choose={days => { m.ha.setConfig({ ...m.ha.config!, days }); setSelection(false); }} /></Sheet>}
  </SettingsPage>;
}

const clearConfirmation = '清除本机记录';

function ClearRecords({ close }: { close: () => void }) {
  const m = useModelContext();
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  const description = useId();
  const vin = normalizedVin(m.mode === 'ha' ? m.ha.vin : m.vehicle?.vin);
  const allowed = !busy && confirm.trim() === clearConfirmation;
  async function clear() {
    if (!allowed) return;
    setBusy(true);
    setIssue('');
    try {
      await m.clearLocal();
      m.setToast('已清除本机记录');
      close();
    } catch (error) {
      setIssue(error instanceof UnverifiedClearTarget ?
        m.mode !== 'ha' ? '无法核对当前车辆。请先在账号与连接中确认车辆，再重试。' :
          '无法核对当前车辆。请先在 HA 同步设置中确认车辆，再重试。' :
        '清除未完成，请检查本机记录后重试。');
    }
    finally { setBusy(false); }
  }
  return <Sheet title="清除本机记录？" sub={isVehicleVin(vin) ? '本车 · 尾号 ' + vin.slice(-4) : undefined}
    close={busy ? undefined : close} dismissOnBackdrop={false} swipeToClose={!busy}>
    <p id={description} className="confirm-desc">将清除这辆车的本机历史、手填电费和单价，影响本机上使用这辆车的所有账号。当前采集和自动同步将暂停，其他车辆和服务器数据不受影响。建议先导出备份。</p>
    <form onSubmit={event => { event.preventDefault(); void clear(); }}>
      <label className="small">输入「{clearConfirmation}」确认
        <span className="field"><input aria-label="输入清除本机记录" aria-describedby={description} disabled={busy}
          autoComplete="off" value={confirm} onChange={event => setConfirm(event.target.value)} /></span>
      </label>
      {issue && <p className="small error" role="alert">{issue}</p>}
      <div className="confirm-btns">
        <button type="button" className="btn ghost" onClick={close} disabled={busy}>取消</button>
        <button type="submit" className="btn danger" disabled={!allowed}>{busy ? '正在清除…' : clearConfirmation}</button>
      </div>
    </form>
  </Sheet>;
}

type DataAction = 'csv' | 'archive' | 'clear';

export function DataManagement() {
  const m = useModelContext();
  const [action, setAction] = useState<{ type: DataAction; scope: string }>();
  const permitted = m.canSee('mileage');
  const scopes = {
    csv: permitted ? m.tripScope : null,
    archive: permitted ? m.ha.archiveExport?.key : null,
    clear: JSON.stringify([m.profileScope, m.vehicleId, m.vehicle?.vin, m.ha.config?.localScope, m.ha.vin]),
  };
  function open(type: DataAction) {
    const scope = scopes[type];
    if (scope) setAction({ type, scope });
  }
  const visible = action && action.scope === scopes[action.type] ? action.type : null;
  useEffect(() => { if (action && !visible) setAction(undefined); }, [action, visible]);
  function close() { setAction(undefined); }
  return <SettingsPage title="数据管理" back="/mine" className="records-source records-data">
    <Section title="导出">
      <Row icon="file" title="导出本机记录 CSV" label="导出本机记录 CSV"
        sub="按日期导出行程和充电明细" disabled={!permitted} onClick={() => open('csv')} />
      {scopes.archive && <Row icon="download" title="导出后端历史档案" label="导出后端历史档案"
        sub="全部时间的采样和记录，可离线核验" onClick={() => open('archive')} />}
      {!permitted && <p className="tiny muted">当前车辆未授权里程，无法导出记录。</p>}
    </Section>
    <Section className="record-clear">
      <Row icon="trash" title={clearConfirmation} label={clearConfirmation} sub="清除本机同一车架号的行程和充电历史" onClick={() => open('clear')} />
    </Section>
    {visible === 'archive' && <ExportArchive close={close} />}
    {visible === 'csv' && <ExportRecords {...m.records} close={close} saved={() => { close(); m.setToast('已导出本机记录 CSV'); }} />}
    {visible === 'clear' && <ClearRecords close={close} />}
  </SettingsPage>;
}
