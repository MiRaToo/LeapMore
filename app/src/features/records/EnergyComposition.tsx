import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { demoEnergyComposition } from '../../data/demo';
import { energyWindow, sumEnergyComposition } from '../../data/energyComposition';
import type { EnergyPeriod } from '../../data/energyComposition';
import type { EnergyDay } from '../../data/types';
import { Seg, value } from '../../ui/components';
import { useModelContext } from '../context';
import { useChartReveal } from './useChartReveal';

const categories = [
  ['drive', '驱动', 'var(--accent)'], ['climate', '空调', 'var(--success)'], ['other', '其它', 'var(--warning)'],
] as const;
type Readings = Record<typeof categories[number][0], number | null>;
export function CompositionReadings({ parts, total, active, percentages = false }: {
  parts?: Readings | null; total: number | null; active: boolean; percentages?: boolean;
}) {
  const reveal = useChartReveal(active, total !== null && total > 0);
  return <>
    {total !== null && total > 0 && <div className="stackbar" {...reveal}>{categories.map(([key, , color]) =>
      <i key={key} style={{ width: (parts?.[key] ?? 0) / total * 100 + '%', background: color }} />)}</div>}
    <div className="energy-readings">{categories.map(([key, name, color]) => {
      const n = parts?.[key];
      return <div key={key}><span className="energy-reading-label"><i style={{ background: color }} />{name}</span>
        <b className="energy-reading-value">{value(n, 1)} kWh</b>
        {percentages && total !== null && total > 0 && n != null && <small className="composition-percent">{value(n * 100 / total, 1)}%</small>}
      </div>;
    })}</div>
  </>;
}

const periods = [['day', '日'], ['week', '周'], ['month', '月']] as const;
export function useCloudComposition(from: string, through: string, active: boolean) {
  const m = useModelContext();
  return useQuery({
    queryKey: ['cloud', 'energy-composition', m.cloudKey, from, through],
    queryFn: ({ signal }) => m.readCloudVehicle(signal, live => live.getEnergyComposition(m.vehicleId, from, through)),
    enabled: active && !!m.client && m.canSee('mileage') && !m.expired,
    staleTime: 5 * 60_000, retry: false,
  });
}

export function EnergyCompositionCard({ active, today, haDays, haLoading, haError }: {
  active: boolean; today: string; haDays?: EnergyDay[]; haLoading: boolean; haError: boolean;
}) {
  const m = useModelContext();
  const [period, setPeriod] = useState<EnergyPeriod>('day');
  const range = energyWindow(period, today);
  const haOnly = m.mode === 'ha';
  const cloud = useCloudComposition(range.from, range.through, active);
  const ha = haOnly ? sumEnergyComposition(haDays ?? [], range.from, range.through) : null;
  const parts = m.simulated ? demoEnergyComposition(range.from, range.through) : haOnly ? ha?.parts : cloud.data;
  const total = parts ? parts.drive + parts.climate + parts.other : null;
  const loading = haOnly ? haLoading : cloud.isFetching;
  const failed = haOnly ? haError : cloud.isError;
  const partial = !!ha && ha.count > 0 && ha.count < range.days;
  return <section className="card chart-card composition-card">
    <div className="chart-head"><div className="composition-heading"><h3>行驶能耗构成</h3>
      <b className="num composition-total" aria-live="polite">{partial && <small>小计 </small>}{value(total, 1)} <small>kWh</small></b></div>
      <Seg options={periods} current={period} choose={setPeriod} label="能耗构成周期" /></div>
    <CompositionReadings parts={parts} total={total} active={active} percentages />
    {(!parts || ha && ha.count < range.days) && <p className="composition-note" role="status">{parts && ha ? '已有 ' + ha.count + ' / ' + range.days + ' 天的完整分项'
      : loading ? '正在读取能耗构成…' : failed ? '暂时无法读取该时段的能耗构成。' : '该时段暂无能耗分项数据。'}</p>}
  </section>;
}
