import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useModelContext } from '../context';
import { useSetting } from '../../data/preferences';
import { haEnergy, haWeeklyEnergy } from '../../data/ha/ledger';
import type { EnergyDay } from '../../data/types';
import { localDay, numberOf } from '../../data/ha/measurements';
import { energyWindow, previousEnergyWeek, type EnergyWeek } from '../../data/energyComposition';
import { weeklyRangeAchievement } from '../../data/tripSampleMetrics';
import { chargeCycleMetrics } from '../../data/chargeCycleMetrics';
import { cloudDay } from '../../data/cloud/records';
import { transientVehicleStateFailure } from '../../data/cloud/polling';
import { AppBar, Seg, Sheet, value } from '../../ui/components';
import { Icon } from '../../ui/Icon';
import { cardGroupOptions, catalogOrder, energyCards, type EnergyCard as Card } from './energyCards';
import { MetricCard, PeriodMetric, type Readings } from './PeriodMetric';
import { ExpenseCard } from './Expenses';
import { CompositionReadings, EnergyCompositionCard, useCloudComposition } from './EnergyComposition';
import { useDailyPlot } from './useDailyPlot';
import { useCardReorder } from './useCardReorder';
import { useChartReveal } from './useChartReveal';

const metrics = [
  { key: 'km', label: '里程', unit: 'km', color: 'var(--accent)' },
  { key: 'kwh', label: '耗电', unit: 'kWh', color: 'var(--success)' },
  { key: 'efficiency', label: '百公里能耗', unit: 'kWh/100km', color: 'var(--warning)' },
] as const;

function Trend({ active, days, setDays, rows, loading }: { active: boolean; days: number; setDays: (days: number) => void; rows: EnergyDay[]; loading: boolean }) {
  const [series, setSeries] = useState(0);
  const [display, setDisplay] = useState<'bar' | 'line'>('bar');
  const metric = metrics[series];
  const values = rows.map(row => row[metric.key]);
  const numbers = values.filter((v): v is number => v !== null);
  const reveal = useChartReveal(active, numbers.length > 0);
  const sum = (key: 'km' | 'kwh') => rows.reduce((total, r) => total + (r[key] ?? 0), 0);
  const totals = rows.filter(r => r.km !== null && r.kwh !== null);
  const knownKm = totals.reduce((s, r) => s + r.km!, 0);
  const totalMetric = !numbers.length ? null : metric.key === 'efficiency' ? knownKm ? 100 * totals.reduce((s, r) => s + r.kwh!, 0) / knownKm : null : sum(metric.key);
  const tick = Math.max(1, Math.ceil(Math.max(0, ...numbers) / 3));
  const left = 29, right = 340, top = 12, bottom = 154;
  const { bindings, guide, index, spacing, x } = useDailyPlot(rows, 350, left, right, active);
  const y = (v: number) => bottom - v * (bottom - top) / (tick * 3);
  const reading = rows[index] ? rows[index].day.slice(5).replace('-', '月') + '日 · ' + value(values[index], 1) + ' ' + metric.unit : '暂无采样';
  let line = '';
  values.forEach((v, i) => {
    if (v !== null) line += (i > 0 && values[i - 1] !== null ? 'L' : 'M') + x(i) + ' ' + y(v) + ' ';
  });
  return <div className="card chart-card trend-card">
    <div className="chart-head"><h3>里程与能耗</h3><div className="trend-controls">
      <Seg options={[[7, '周'], [30, '月']]} current={days} choose={setDays} label="时间范围" />
      <Seg options={[[ 'bar', '柱状'], ['line', '折线']]} current={display} choose={setDisplay} label="图表类型" />
    </div></div>
    <div className="series-chips" role="group" aria-label="趋势指标">{metrics.map((m, i) => <button className="schip" aria-pressed={series === i} key={m.key} onClick={() => setSeries(i)}><i style={{ background: m.color }} />{m.label}</button>)}
      <span className="energy-axis-unit trend-unit">{metric.unit}</span></div>
    <div {...bindings} className={'energy-plot' + (guide ? ' show-guide' : '')} role="group" tabIndex={0}
      aria-label={metric.label + '趋势，左右拖动或按方向键查看日期'}>
      <svg className="chart-svg" viewBox="0 0 350 184" role="img" aria-label={metric.label + ' · ' + metric.unit}>
        {[0, 1, 2, 3].map(i => <Fragment key={i}><line x1={left} x2={right} y1={y(tick * i)} y2={y(tick * i)} stroke="var(--line-strong)" />
          <text x={22} y={y(tick * i) + 4} textAnchor="end" fontSize={13} fill="var(--text2)">{tick * i}</text></Fragment>)}
        {numbers.length > 0 && <g className="plot-series" {...reveal}>
        {display === 'line' && <path d={line} fill="none" strokeWidth={2.5} stroke={metric.color} strokeLinejoin="round" />}
        {values.map((v, i) => v === null ? null : display === 'bar' ?
          <rect key={i} x={x(i) - spacing * .29} y={y(v)} width={Math.min(24, spacing * .58)} height={Math.max(1, bottom - y(v))} rx="3" fill={metric.color} opacity=".85" /> :
          <circle key={i} cx={x(i)} cy={y(v)} r={2.4} fill={metric.color} />)}
        </g>}
        {index >= 0 && <line className="energy-guide" y1={top} y2={bottom} x1={x(index)} x2={x(index)} />}
        {rows.map((r, i) => (rows.length <= 10 || i % 6 === 0 || i === rows.length - 1) &&
          <text key={r.day} x={Math.min(329, x(i))} y="176" textAnchor="middle" fontSize="13" fill="var(--text2)">{r.day.slice(-5)}</text>)}
      </svg>
    </div>
    <div className="energy-trend-footer"><b className="num" role="status" id="energy-day-reading">{reading}</b><span className="energy-unit">
      {metric.key === 'efficiency' ? '平均 ' : '合计 '}{value(totalMetric, 1)} {metric.unit}</span></div>
    {loading && !numbers.length ? <p className="tiny muted" role="status">正在读取统计数据…</p> :
      numbers.length !== rows.length && <p className="tiny muted">空白日期缺少{metric.label}采样，合计仅含已读取的数据。</p>}
  </div>;
}

const initialCards: Card[] = ['monthKm', 'weekKm', 'efficiency', 'rank', 'trend', 'totalDays', 'totalKm', 'totalKwh', 'breakdown', 'cost'];
type SavedCards = string[] | { version?: number; cards: string[] };
const cloudEnergyQueries = new Set(['energy', 'energy-week', 'energy-fuel', 'energy-rank', 'energy-composition', 'mileage-summary']);
const retryEnergy = (failures: number, error: unknown) => failures === 0 && transientVehicleStateFailure(error);
function restoreCards(saved?: SavedCards): Card[] {
  if (!saved) return initialCards;
  // 早期数组布局始终在末尾展示费用卡；新布局只显示用户保留的卡片。
  const list = Array.isArray(saved) ? [...saved, 'cost'] : saved.cards;
  const migrated = list.flatMap(key => key === 'stats' ? ['weekKm', 'efficiency'] : [key])
    .filter((key): key is Card => Object.hasOwn(energyCards, key));
  if (Array.isArray(saved) || saved.version !== 2) {
    const last = Math.max(migrated.indexOf('weekKm'), migrated.indexOf('efficiency'), migrated.indexOf('rank'));
    migrated.splice(last + 1, 0, 'totalDays', 'totalKm', 'totalKwh', 'monthKm');
  }
  return [...new Set(migrated)];
}
export function EnergyPage({ active }: { active: boolean }) {
  const m = useModelContext();
  const qc = useQueryClient();
  const [search, setSearch] = useSearchParams();
  const navigate = useNavigate();
  const jumpToExpense = search.get('section') === 'cost';
  const [days, setDays] = useState(7);
  const [byVehicle, updateCards] = useSetting<Record<string, SavedCards>>('energyCards', {});
  const cards = restoreCards(byVehicle[m.vehicleId]);
  const hasCost = cards.includes('cost');
  const setCards = (next: Card[]) => updateCards(current => ({ ...current, [m.vehicleId]: { version: 2, cards: next } }));
  function closeCostLink() {
    const next = new URLSearchParams(search);
    next.delete('section');
    setSearch(next, { replace: true });
  }
  const [editing, setEditing] = useState(false);
  const adding = search.get('section') === 'cards';
  const openedLibrary = useRef(false);
  function openLibrary() {
    const next = new URLSearchParams(search);
    next.set('section', 'cards');
    openedLibrary.current = true;
    setSearch(next);
  }
  function closeLibrary() {
    if (openedLibrary.current) navigate(-1);
    else {
      const next = new URLSearchParams(search);
      next.delete('section');
      setSearch(next, { replace: true });
    }
  }
  useEffect(() => {
    if (adding) {
      setEditing(true);
      document.getElementById('energy-card-library')?.closest('.app-view')?.scrollTo({ top: 0 });
    } else openedLibrary.current = false;
  }, [adding]);
  const [group, setGroup] = useState<typeof cardGroupOptions[number][0]>('small');
  const added = useRef<Card | null>(null);
  useEffect(() => {
    if (!adding && added.current) {
      document.querySelector(`[data-energy-card="${added.current}"]`)?.scrollIntoView({ block: 'center' });
      added.current = null;
    }
  }, [adding]);
  const mileage = m.canSee('mileage');
  const history = useQuery({ queryKey: ['ha', 'energy', m.ha.config?.url, m.ha.vin, 31],
    queryFn: ({ signal }) => haEnergy(m.ha.config!, m.ha.vin, 31, signal),
    enabled: active && mileage && m.usesHA && m.ha.connected && !!m.ha.vin,
    retry: false, staleTime: 120_000, refetchInterval: query => query.state.data?.pending ? 60_000 : false });
  const timeZone = m.mode === 'ha' ? history.data?.timeZone : m.simulated ? undefined : 'Asia/Shanghai';
  const [today, setToday] = useState(() => m.mode === 'ha' || m.simulated ? localDay(Date.now()) : cloudDay(Date.now()));
  useEffect(() => {
    if (!active) return;
    const date = new Intl.DateTimeFormat('sv-SE', { timeZone });
    let timer: ReturnType<typeof setTimeout>;
    function syncDay() {
      clearTimeout(timer);
      const now = Date.now();
      setToday(date.format(now));
      // A local date boundary in any supported time zone falls on a whole minute.
      timer = setTimeout(syncDay, 60_000 - now % 60_000);
    }
    syncDay();
    document.addEventListener('visibilitychange', syncDay);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', syncDay); };
  }, [active, timeZone]);
  const refetchHistory = history.refetch;
  const haDay = history.data?.today;
  useEffect(() => {
    if (active && mileage && m.mode === 'ha' && m.ha.connected && haDay && today !== haDay) void refetchHistory();
  }, [active, mileage, m.mode, m.ha.connected, today, haDay, refetchHistory]);
  useEffect(() => {
    if (!active) return;
    if (jumpToExpense && mileage && hasCost) document.getElementById('expense-statistics')?.scrollIntoView({ block: 'start' });
  }, [active, jumpToExpense, mileage, hasCost]);
  const useCloud = mileage && !!m.client && !m.expired;
  const fuel = m.current.powertrain === 'reev';
  const range = previousEnergyWeek(today);
  const showBreakdown = cards.includes('breakdown');
  const haWeekEnabled = active && showBreakdown && mileage && m.mode === 'ha' && m.ha.connected && !!m.ha.vin;
  const weekKey = ['cloud', 'energy-week', m.cloudKey, range.from] as const;
  const forceHaWeek = useRef(false);
  const [refreshingStats, setRefreshingStats] = useState(false);
  const week = useQuery({
    queryKey: weekKey,
    queryFn: async ({ signal }) => {
      const data = await m.readCloudVehicle(signal, live => live.getWeeklyEnergy(m.vehicleId, range.from, range.through));
      if (data === null && qc.getQueryData<EnergyWeek>(weekKey)) throw new Error('本次未返回上周能耗');
      return data;
    },
    enabled: active && useCloud && showBreakdown, retry: retryEnergy, retryDelay: 4_000,
    staleTime: query => query.state.data === null ? 300_000 : 3_600_000,
    gcTime: 86_400_000,
  });
  const haWeek = useQuery({
    queryKey: ['ha', 'energy-week', m.ha.config?.url, m.ha.vin, range.from],
    queryFn: ({ signal }) => {
      const force = forceHaWeek.current;
      forceHaWeek.current = false;
      return haWeeklyEnergy(m.ha.config!, m.ha.vin, signal, force);
    },
    enabled: haWeekEnabled, staleTime: 3_600_000, retry: false,
  });
  const fuelAverage = useQuery({
    queryKey: ['cloud', 'energy-fuel', m.cloudKey, today],
    queryFn: ({ signal }) => m.readCloudVehicle(signal, live => live.getFuelAverage(m.vehicleId)),
    enabled: active && useCloud && fuel && cards.includes('efficiency'), retry: false, staleTime: 300_000,
  });
  async function refreshStats() {
    if (refreshingStats) return;
    setRefreshingStats(true);
    forceHaWeek.current = haWeekEnabled;
    try {
      await qc.refetchQueries({ type: 'active', predicate: ({ queryKey: [source, kind, scope, vin] }) => {
        if (source === 'cloud') return useCloud && scope === m.cloudKey && cloudEnergyQueries.has(String(kind));
        return source === 'ha' && (kind === 'energy' || kind === 'energy-week') && scope === m.ha.config?.url && vin === m.ha.vin;
      } });
    } finally {
      forceHaWeek.current = false;
      setRefreshingStats(false);
    }
  }
  // Only extend the daily cloud query when the selected cards actually need the full month.
  const queryDays = cards.includes('monthKwhWide')
    ? Math.max(days, Number(today.slice(-2))) : days;
  const cloud = useQuery({ queryKey: ['cloud', 'energy', m.cloudKey, queryDays, today],
    queryFn: ({ signal }) => m.readCloudVehicle(signal, live => live.getEnergy(m.vehicleId, queryDays, signal)),
    enabled: active && useCloud, retry: false, staleTime: 5 * 60_000 });
  const rank = useQuery({
    queryKey: ['cloud', 'energy-rank', m.cloudKey], queryFn: ({ signal }) => m.readCloudVehicle(signal, live => live.getEnergyRank(m.vehicleId)),
    enabled: active && useCloud && cards.includes('rank'), retry: false, staleTime: 300_000,
  });
  const percentile = m.simulated ? '1%' : rank.data?.rank;
  const monthStart = energyWindow('month', today).from;
  const monthSplit = useCloudComposition(monthStart, today, active && (cards.includes('monthKwh') || cards.includes('monthKwhWide')));
  const monthKwh = monthSplit.data ? monthSplit.data.drive + monthSplit.data.climate + monthSplit.data.other : null;
  const summary = useQuery({ queryKey: ['cloud', 'mileage-summary', m.cloudKey, monthStart],
    queryFn: ({ signal }) => m.readCloudVehicle(signal, live => live.getMileageSummary(m.vehicleId, signal)),
    enabled: active && useCloud, retry: false, staleTime: 300_000 });
  const fallback = new Map(m.energyPlaceholder(31).map(row => [row.day, row]));
  const tripTotals = useMemo(() => {
    const byDay = new Map<string, Readings>();
    const hours: Readings[] = Array.from({ length: 24 }, () => ({ km: null, kwh: null }));
    const date = new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    const hour = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hourCycle: 'h23' });
    let energy: number | null = null;
    for (const trip of m.records.trips) {
      const day = date.format(trip.startedAt);
      const total = byDay.get(day) ?? { km: null, kwh: null };
      const bucket = day === today && !trip.mileageRemainder && !trip.reconstructed ? hours[Number(hour.format(trip.startedAt))] : null;
      if (trip.distanceKm !== null) {
        total.km = (total.km ?? 0) + trip.distanceKm;
        if (bucket) bucket.km = (bucket.km ?? 0) + trip.distanceKm;
      }
      if (trip.energyKwh !== null) {
        total.kwh = (total.kwh ?? 0) + trip.energyKwh;
        energy = (energy ?? 0) + trip.energyKwh;
        if (bucket) bucket.kwh = (bucket.kwh ?? 0) + trip.energyKwh;
      }
      byDay.set(day, total);
    }
    return { byDay, energy, hours };
  }, [m.records.trips, today, timeZone]);
  const haDays = new Map(mileage && m.ha.vin ? history.data?.daily.map(row => [row.day, row]) : []);
  const officialMonth = new Map(summary.data?.daily.map(row => [row.day, row.km]));
  const cloudDays = new Map(useCloud ? cloud.data?.map(row => [row.day, row]) : []);
  const end = Date.parse(today);
  const rows: EnergyDay[] = Array.from({ length: 31 }, (_, i) => {
    const day = new Date(end - (30 - i) * 86_400_000).toISOString().slice(0, 10);
    const cloudRow = cloudDays.get(day), ha = haDays.get(day), local = fallback.get(day), trip = tripTotals.byDay.get(day);
    const km = cloudRow?.km ?? officialMonth.get(day) ?? ha?.km ?? local?.km ?? trip?.km ?? null;
    const kwh = cloudRow?.kwh ?? ha?.kwh ?? local?.kwh ?? trip?.kwh ?? null;
    return { day, km, kwh, efficiency: km !== null && km > 0 && kwh !== null ? 100 * kwh / km : null };
  });
  const periodRows = { day: rows.slice(-1), week: rows.slice(-energyWindow('week', today).days), month: rows.slice(-Number(today.slice(-2))) };
  const showWeeklyRange = active && mileage && cards.includes('weekRangeAchievement');
  const weeklyRange = useMemo(() => showWeeklyRange ? weeklyRangeAchievement(m.records.trips, today, timeZone) : null,
    [showWeeklyRange, m.records.trips, today, timeZone]);
  const showCycle = active && mileage && (cards.includes('sinceChargeKm') || cards.includes('sinceChargeKwh'));
  const { loadCharges } = m.cloudRecords;
  useEffect(() => {
    if (showCycle && m.mode === 'cloud') void loadCharges().catch(() => {});
  }, [showCycle, m.mode, loadCharges]);
  const liveTrip = (m.usesPhone && m.cloudRecords.activeTrip) || (m.usesHA && m.ha.activeTrip) || undefined;
  const cycle = useMemo(() => showCycle ? chargeCycleMetrics(m.records.charges, m.records.trips,
    liveTrip ? { ...liveTrip.record, distanceKm: liveTrip.distanceKm } : undefined, [
      { history: m.cloudRecords.frames, current: m.current.reportedAt ? [{ at: m.current.reportedAt,
        changed: ['odometer'], data: { odometer: m.current.odometer } }] : [] },
      ...(m.usesHA && m.ha.connected ? [{ history: m.ha.frames, current: m.ha.currentFrames }] : []),
    ]) : null, [showCycle, m.records, liveTrip, m.cloudRecords.frames, m.current.reportedAt, m.current.odometer,
    m.usesHA, m.ha.connected, m.ha.frames, m.ha.currentFrames]);
  const paired = periodRows.week.filter(row => row.km !== null && row.kwh !== null);
  const pairedKm = paired.reduce((sum, row) => sum + row.km!, 0);
  const eff = pairedKm ? paired.reduce((sum, row) => sum + row.kwh!, 0) * 100 / pairedKm : null;
  const haReading = m.usesHA && mileage ? m.ha.currentReading : undefined;
  const lifetimeKwh = m.simulated ? 1741.6 : summary.data?.totalEnergy ?? numberOf(haReading?.used);
  const lifetimeDays = m.simulated ? 436 : summary.data?.deliveryDays ?? numberOf(haReading?.deliveryDays);
  const lifetimeKm = summary.data?.totalKm ?? m.current.odometer ?? numberOf(haReading?.odometer);
  const recordedKwh = tripTotals.energy;
  const labelFor = (key: Card) => key === 'efficiency' && fuel ? '平均油耗' : energyCards[key].label;
  const editLabel = (key: Card) => {
    const info = energyCards[key];
    return 'period' in info ? labelFor(key) + (info.size === 'small' ? '（1×1）' : '（1×3）') : labelFor(key);
  };
  function move(from: Card, to: Card) {
    if (from === to) return;
    const next = cards.filter(key => key !== from);
    next.splice(cards.indexOf(to), 0, from);
    setCards(next);
  }
  const page = useCardReorder(active && editing, move);
  function toggleEditing() {
    if (jumpToExpense) closeCostLink();
    if (adding) closeLibrary();
    if (!editing) page.current?.closest('.app-view')?.scrollTo({ top: 0 });
    setEditing(!editing);
  }
  const usingHaFallback = m.mode === 'ha' && haWeek.data === null;
  const fallbackWeek = usingHaFallback ? history.data : undefined;
  const earlierCloudWeek = week.isError && !week.data
    ? qc.getQueryData<EnergyWeek>(['cloud', 'energy-week', m.cloudKey, previousEnergyWeek(range.from).from]) : undefined;
  const haDate = new Intl.DateTimeFormat('sv-SE', { timeZone });
  const displayedWeek: EnergyWeek | null | undefined = m.simulated ? { ...range, parts: { drive: 86.9, climate: 8.6, other: 6.2 } } :
    m.mode !== 'ha' ? week.data ?? earlierCloudWeek : haWeek.data ? {
      from: haDate.format(haWeek.data.begin), through: haDate.format(haWeek.data.end), parts: haWeek.data.parts,
    } : fallbackWeek?.breakdown.parts ? { ...fallbackWeek.week, parts: fallbackWeek.breakdown.parts } : undefined;
  const breakdown = displayedWeek?.parts;
  const incompleteHaWeek = !!(fallbackWeek && breakdown && fallbackWeek.breakdown.count < 7);
  const total = breakdown && breakdown.drive !== null && breakdown.climate !== null && breakdown.other !== null
    ? breakdown.drive + breakdown.climate + breakdown.other : null;
  const weeklyRead = m.mode === 'ha' ? usingHaFallback ? history : haWeek : week;
  const weekNote = m.simulated ? '' :
    weeklyRead.isFetching && !breakdown ? '正在读取上周能耗…' :
    weeklyRead.fetchStatus === 'paused' && !breakdown ? '网络恢复后将读取上周能耗。' :
    weeklyRead.isError ? breakdown ? '更新失败，显示上次数据。' : '上周能耗读取失败，可刷新重试。' :
    incompleteHaWeek ? '已有 ' + fallbackWeek!.breakdown.count + ' / 7 天的完整分项' :
    !breakdown ? '上周暂无能耗分项。' : total === null ? '上周部分能耗分项暂不可用。' : '';
  const averageFuel = m.simulated ? 6.8 : m.mode === 'ha' ? history.data?.fuel : fuelAverage.data;
  function content(key: Card) {
    const info = energyCards[key];
    if ('period' in info) return <PeriodMetric label={info.label} icon={info.icon} metric={info.metric} period={info.period}
      wide={info.size === 'wide'} rows={periodRows[info.period]} hours={tripTotals.hours} officialTotal={info.period === 'month' ? (info.metric === 'km' ? summary.data?.monthKm : monthKwh) : null} />;
    if (key === 'composition') return <EnergyCompositionCard active={active} today={today} haDays={history.data?.daily}
      haLoading={history.isFetching} haError={history.isError} />;
    if (key === 'cost') return <ExpenseCard active={active} />;
    if (key === 'trend') return <Trend active={active} days={days} setDays={setDays} rows={rows.slice(-days)} loading={cloud.isFetching || history.isFetching} />;
    if (key === 'weekRangeAchievement') return <MetricCard icon={info.icon} label={info.label}
      reading={weeklyRange?.percent == null ? '—' : value(weeklyRange.percent, 1) + '%'}
      note={weeklyRange?.count ? weeklyRange.count + ' 段行程' : m.tripsLoading ? '正在读取行程' : '暂无可比行程'} />;
    if (key === 'sinceChargeKm' || key === 'sinceChargeKwh') {
      const km = key === 'sinceChargeKm', reading = km ? cycle?.km : cycle?.kwh;
      let note = reading?.note;
      if (reading && reading.value == null) {
        if (m.chargesLoading || m.tripsLoading) note = '正在读取记录';
        else if (cycle?.chargeEndedAt == null && (m.cloudRecords.error || m.usesHA && m.ha.chargeUnavailable)) note = '充电记录读取失败';
      }
      return <MetricCard icon={info.icon} label={info.label} reading={value(reading?.value, 1)} unit={km ? 'km' : 'kWh'} note={note} />;
    }
    if (key === 'efficiency') return <MetricCard icon={fuel ? 'fuel' : 'bolt'} label={labelFor(key)} reading={value(fuel ? averageFuel : eff, 1)} unit={fuel ? 'L/100km' : 'kWh/100km'} />;
    if (key === 'rank') return <MetricCard icon="trophy" label="近 6 周排名" reading={percentile ? '超过 ' + percentile : '—'}
      note={m.simulated || rank.data?.efficiency != null ? (m.simulated ? '14.6' : value(rank.data?.efficiency, 1)) + ' kWh/100km' :
        rank.isFetching ? '正在读取排名…' : m.mode === 'ha' ? '请登录零跑账号查看排名。' : '暂无排名数据'} />;
    if (key === 'totalDays') return <MetricCard icon="calendar" label={info.label} reading={value(lifetimeDays)} unit="天" />;
    if (key === 'totalKm') return <MetricCard icon="gauge" label={info.label} reading={value(lifetimeKm)} unit="km" />;
    if (key === 'totalKwh') return <MetricCard icon="battery" label={info.label} reading={value(lifetimeKwh ?? recordedKwh, 1)} unit="kWh"
      note={lifetimeKwh == null && recordedKwh !== null ? '已记录行程' : undefined} />;
    return <div className="card chart-card"><div className="chart-head"><h3>{energyCards.breakdown.label}</h3>
        <b className="num">{incompleteHaWeek && '小计 '}{value(total, 1)} kWh</b></div>
        <CompositionReadings parts={breakdown} total={total} active={active} />
        {displayedWeek && displayedWeek.from !== range.from && <p className="composition-note">{displayedWeek.from} – {displayedWeek.through}</p>}
        {weekNote && <p className="composition-note" role="status">{weekNote}</p>}</div>;
  }
  return <div className="energy-screen" hidden={!active}><AppBar title="统计" action={mileage ? <>
    {!m.simulated && (useCloud || m.ha.connected) && <button className="appbar-action icon-action" aria-label="刷新统计"
      title="刷新统计" aria-busy={refreshingStats} disabled={refreshingStats} onClick={() => void refreshStats()}><Icon name="refresh" size={18} /></button>}
    <button className="appbar-action icon-action" aria-label={editing ? '完成' : '编辑'}
      title={editing ? '完成' : '编辑'} onClick={toggleEditing}><Icon name={editing ? 'check' : 'edit'} size={18} /></button>
    </> : undefined} />
    <div className="page energy-page" ref={page}>{!mileage ? <MileageNotice /> : <>
      {editing && <div className="card-edit-toolbar"><span>长按排序，点 × 移除</span>
        <button type="button" aria-expanded={adding} aria-controls="energy-card-library"
          onClick={adding ? closeLibrary : openLibrary}>{adding ? '收起卡片库' : '+ 添加卡片'}</button></div>}
      {adding && <section className="card card-library" id="energy-card-library" aria-label="添加统计卡片">
      <Seg options={cardGroupOptions} current={group} choose={setGroup} label="卡片类别" />
      <div className="library-grid">{catalogOrder.filter(key => energyCards[key].size === group).map(key => {
        const installed = cards.includes(key);
        const icon = key === 'efficiency' && fuel ? 'fuel' : energyCards[key].icon;
        return <button type="button" className="library-item" key={key} data-card-option={key} disabled={installed}
          aria-label={(installed ? '已添加' : '添加') + editLabel(key)}
          onClick={() => { added.current = key; setCards([...cards, key]); closeLibrary(); }}>
          <span className="library-icon"><Icon name={icon} size={17} /></span><span>{labelFor(key)}</span>
          <Icon name={installed ? 'check' : 'plus'} size={14} /></button>;
      })}</div>
      </section>}
      <div className="energy-grid" data-no-tab-swipe={editing || undefined}>{cards.map((key, i) => <article key={key} data-energy-card={key}
        className={'energy-card' + (energyCards[key].size === 'small' ? ' compact-metric' : '') + (editing ? ' editing' : '')}>
        {editing && <><button className="card-del" aria-label={'删除' + editLabel(key)} onClick={() => setCards(cards.filter(item => item !== key))}>×</button>
          <button className="sr-only" disabled={i === 0} onClick={() => move(key, cards[i - 1])}>向上移动{editLabel(key)}</button>
          <button className="sr-only" disabled={i === cards.length - 1} onClick={() => move(key, cards[i + 1])}>向下移动{editLabel(key)}</button></>}
        {content(key)}
      </article>)}</div>
      {active && jumpToExpense && !hasCost && <Sheet title="充电费用明细" close={closeCostLink} showClose><ExpenseCard active /></Sheet>}
    </>}

    </div></div>;
}
export function MileageNotice() {
  return <div className="card grant-card"><div className="confirm-ic"><Icon name="chart" /></div><b>里程能耗未授权</b><Link className="link" to="/vehicle-access">查看车辆授权</Link></div>;
}
