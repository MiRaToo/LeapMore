import { useLayoutEffect, useRef, useState } from 'react';
import { useModelContext } from '../context';
import { readVinTrack } from '../../data/vinHistory';
import { copyHistory } from '../../data/historyCopy';
import { mergeLocalHistory } from '../../data/historyTransfer';
import { Hint, Sheet, SheetButtons } from '../../ui/components';

// Limit the snapshot to visible replays. This respects removals, current
// records that supersede a replay, and copies saved on earlier visits.
function pending<T extends { id: string }>(visible: T[], previous?: T[], saved?: T[]) {
  const ids = new Set(previous?.map(row => row.id));
  for (const row of saved ?? []) ids.delete(row.id);
  return visible.filter(row => ids.has(row.id));
}

export function TransferHistory({ close }: { close: () => void }) {
  const m = useModelContext();
  const owner = m.historyOwner;
  const { previous, saved, scanning, rescan } = m.historyScan;
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  const action = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    void rescan();
    return () => { action.current?.abort(); };
  }, [rescan]);
  if (!owner) return null;
  const trips = pending(m.records.trips, previous?.trips, saved?.trips);
  const charges = pending(m.records.charges, previous?.charges, saved?.charges);
  const loading = scanning || m.tripsLoading || m.chargesLoading || !m.chargeFees.ready || !m.chargeFees.rate.ready;
  const available = !m.vinHistoryError && !!previous && trips.length + charges.length > 0;
  async function merge() {
    if (!owner || !previous || action.current || loading || !available) return;
    const controller = new AbortController();
    const { signal } = controller;
    action.current = controller;
    setBusy(true);
    setIssue('');
    try {
      const rows = copyHistory({ trips, charges }, owner.location, m.chargeFees);
      if (owner.location) {
        for (const [index, trip] of trips.entries()) {
          signal.throwIfAborted();
          const cached = m.localTrack(trip);
          if (!cached || !m.canSeeTripLocation(trip)) continue;
          const track = await readVinTrack(cached, trip, false);
          const route = track.flatMap(sample => sample.position ? [sample.position] : []);
          if (route.length <= rows.trips[index].route.length) continue;
          rows.trips[index].route = route;
          rows.trips[index].pointCount = route.length;
        }
      }
      m.ha.config?.checkHistoryAccess?.();
      await mergeLocalHistory(owner, { ...rows, vin: previous.vin }, signal);
      await m.refreshHistoryCopy();
      if (!signal.aborted) {
        close();
        m.setToast('已合并 ' + rows.trips.length + ' 段行程和 ' + rows.charges.length + ' 次充电');
      }
    } catch {
      if (!signal.aborted) setIssue('合并未完成，请检查当前授权和手机存储空间后重试。');
    } finally {
      action.current = null;
      if (!signal.aborted) setBusy(false);
    }
  }
  return <Sheet title="合并本机历史" sub={'车架号尾号 ' + owner.vin.slice(-4)} close={busy ? undefined : close}>
    <p className="small">本机其他账号中，完整车架号相同的记录会自动显示。</p>
    {loading ? <p className="small muted">正在查找本机记录…</p> :
      m.vinHistoryError ? <Hint kind="warn">读取本机历史失败，请重新查找。</Hint> :
      available ? <p className="small">可合并 {trips.length} 段行程和 {charges.length} 次充电，保留手填电费和单价。当前连接已有的记录不会重复添加。</p> :
      <p className="small muted">没有待合并的记录。如果仍有旧记录没显示，请先用原账号在本机核对车辆并同步，再切回当前连接。</p>}
    {!owner.location && <Hint>当前连接没有定位权限，合并时不包含行程轨迹和充电地点。</Hint>}
    <p className="tiny muted">合并会在本机为当前连接保存一份副本，保留原记录，不上传到后端。</p>
    {issue && <p className="small error" role="alert">{issue}</p>}
    <SheetButtons cancel={close} cancelLabel="取消" disabled={busy || loading}
      label={busy ? '合并中…' : available ? '合并到当前连接' : '重新查找'}
      action={() => available ? void merge() : void rescan()} />
  </Sheet>;
}
