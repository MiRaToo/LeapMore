import { vinTrackQuery } from './vinTrack';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { haTripTrack } from '../../data/ha/ledger';
import { localDay, type Trip } from '../../data/ha/measurements';
import { saveRecordsCsv, saveTripImage } from '../../platform/settings';
import { Seg, Sheet, SheetButtons, stamp, value } from '../../ui/components';
import { useModelContext } from '../context';
import { useAmapKey } from '../vehicle/AmapKey';
import { useMapStyle } from '../vehicle/AmapView';
import { TrackMapError, trackCsv, trackImage, trackPointCount, withTrackSamples } from './trackExport';
import { useRecordTemperatures } from './useRecordTemperature';

function filename(time: number) {
  const date = new Date(time);
  const clock = [date.getHours(), date.getMinutes(), date.getSeconds()].map(n => String(n).padStart(2, '0')).join('');
  return 'leapmore-track-' + localDay(time).replaceAll('-', '') + '-' + clock;
}

export function ExportTrack({ trip, close }: { trip: Trip; close: () => void }) {
  const m = useModelContext();
  const { config, vin, connected } = m.ha;
  const id = trip.id.startsWith('ha-trip-') ? trip.id.slice(8) : '';
  const online = connected && m.usesHA && m.ha.autoSync;
  const permitted = m.canSee('mileage') && m.canSeeTripLocation(trip);
  // Never substitute the 120-point map thumbnail for a full track. A detail
  // view will normally have written the sample set to the local ledger already.
  const track = useQuery({
    queryKey: ['ha', 'export-track', config?.localScope, config?.url, vin, id, online],
    enabled: permitted && !!id && !!config && !config.hideLocation && !!vin && trip.pointCount !== 0,
    queryFn: ({ signal }) => haTripTrack(config!, vin, id, signal, 20_000, online ? 'saved-first' : 'saved-only', false),
    networkMode: 'offlineFirst', staleTime: 5 * 60_000, retry: false,
  });
  const temperatures = useRecordTemperatures(trip);
  const cached = useQuery(vinTrackQuery(permitted && !track.data?.length ? m.localTrack(trip) : undefined, trip, 'export'));
  const points = track.data?.length ? track.data : cached.data;
  const record = useMemo(() => withTrackSamples(trip, points, temperatures), [trip, points, temperatures]);
  const count = useMemo(() => trackPointCount(record), [record]);
  const [format, setFormat] = useState<'csv' | 'png'>('csv');
  const map = useAmapKey(format === 'png');
  const { style } = useMapStyle();
  const [mapFailure, setMapFailure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  const action = useRef<AbortController>();
  // IDs can repeat on another vehicle. Invalidate the old export synchronously
  // on a scope or permission change, including while staging a native file.
  useLayoutEffect(() => {
    setBusy(false);
    setIssue('');
    setMapFailure(false);
    return () => {
      action.current?.abort();
      action.current = undefined;
    };
  }, [m.profileScope, m.tripScope, m.vehicleId, trip.id, permitted]);
  const loading = cached.isLoading || track.isLoading || !!id && m.ha.identifying && !vin;
  const disabled = !permitted || busy || loading || !count || (format === 'png' && !map.ready);
  async function save(withMap = true) {
    if (disabled || action.current) return;
    action.current = new AbortController();
    const { signal } = action.current;
    setMapFailure(false);
    setIssue('');
    setBusy(true);
    try {
      const name = filename(record.startedAt);
      const satellite = style === 'satellite';
      const image = format === 'png' ? await trackImage(record, withMap ? {
        appleMaps: map.appleMaps, key: map.useKeyForMap ? map.key : undefined, satellite, signal,
        illustrated: m.simulated && !map.key && !satellite,
      } : null) : null;
      if (signal.aborted) return;
      const saved = image ? await saveTripImage(name + '.png', image, signal) : await saveRecordsCsv(name + '.csv', trackCsv(record), signal);
      if (saved && !signal.aborted) {
        close();
        m.setToast(image ? '已导出轨迹长图' : '已导出轨迹 CSV');
      }
    } catch (error) {
      if (signal.aborted) return;
      setMapFailure(error instanceof TrackMapError);
      setIssue(error instanceof TrackMapError ? error.message : '无法导出轨迹，请重试或更换保存位置。');
    } finally {
      if (!signal.aborted) {
        action.current = undefined;
        setBusy(false);
      }
    }
  }
  function dismiss() { if (!busy) close(); }
  return <Sheet className="track-export-sheet" title="导出轨迹"
    sub={stamp(trip.startedAt) + ' · ' + value(trip.distanceKm, 1) + ' km'} close={dismiss} swipeToClose={!busy}>
    <Seg label="导出格式" current={format} choose={next => { setFormat(next); setIssue(''); setMapFailure(false); }}
      options={[[ 'csv', 'CSV 数据' ], [ 'png', 'PNG 长图' ]]} disabled={busy} />
    <p className="small muted" role="status">{loading ? '正在读取轨迹…' : count ?
      count + ' 个定位点 · ' + (format === 'csv' ? '包含采样时间、经纬度、坐标系和可用的车况数据。' : '包含地图、路线、起终点和行程图表。') :
      track.isError ? '轨迹读取失败，请检查连接后重试。' : '这段行程没有可导出的定位点。'}</p>
    {count > 0 && !loading && <p className="tiny muted">轨迹可能透露常用地点，请谨慎分享。</p>}
    {issue && <p className="small error" role="alert">{issue}</p>}
    {mapFailure && <button type="button" className="btn ghost" disabled={disabled} onClick={() => void save(false)}>导出不含底图的长图</button>}
    <SheetButtons cancel={dismiss} action={() => void save()} label={busy ? '正在导出…' : format === 'csv' ? '导出 CSV' : '导出长图'} disabled={disabled} />
  </Sheet>;
}
