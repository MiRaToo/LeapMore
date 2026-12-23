import { useLayoutEffect, useRef, useState } from 'react';
import { useModelContext } from '../context';
import { readVinTrack } from '../../data/vinHistory';
import { copyHistory } from '../../data/historyCopy';
import { acceptTransfer, cancelTransfer, prepareTransfer } from '../../data/historyTransfer';
import { haTripTrack } from '../../data/ha/ledger';
import { Hint, Row, Seg, Sheet, SheetButtons, Switch } from '../../ui/components';

// Both authorizations must be on this installation, have mileage access, and match
// the complete VIN. Device grants and the cloud login stay in their own scopes.
export function TransferHistory({ close }: { close: () => void }) {
  const m = useModelContext();
  const owner = m.historyOwner;
  const [tab, setTab] = useState<'make' | 'receive'>('make');
  const [entered, setEntered] = useState('');
  const [code, setCode] = useState('');
  const [locations, setLocations] = useState(false);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  const action = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => { action.current?.abort(); }, []);
  if (!owner) return null;
  const from = owner;
  const trips = m.records.trips.filter(row => row.endedAt != null);
  const charges = m.records.charges.filter(row => !row.active && row.endedAt != null);
  const preparing = m.tripsLoading || m.chargesLoading || !m.chargeFees.ready || !m.chargeFees.rate.ready;
  const includeLocation = from.location && locations;
  async function move() {
    if (action.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    action.current = controller;
    setBusy(true);
    setIssue('');
    try {
      if (code) {
        await cancelTransfer(from);
        if (!signal.aborted) setCode('');
      } else if (tab === 'make') {
        const rows = copyHistory({ trips, charges }, includeLocation, m.chargeFees);
        if (includeLocation) {
          for (const [index, trip] of trips.entries()) {
            if (!m.canSeeTripLocation(trip)) continue;
            signal.throwIfAborted();
            const cached = m.localTrack(trip);
            const current = trip.id.startsWith('ha-trip-') && m.ha.config && m.ha.vin === from.vin && !m.ha.config.hideLocation
              ? await haTripTrack(m.ha.config, m.ha.vin, trip.id.slice(8), signal, 20_000, 'saved-only') : [];
            const track = current.length || !cached ? current : await readVinTrack(cached, trip, false);
            const route = track.flatMap(sample => sample.position ? [sample.position] : []);
            if (route.length <= rows.trips[index].route.length) continue;
            rows.trips[index].route = route.map(({ at, lat, lon, coordinate, gapBefore }) => ({ at, lat, lon, coordinate, gapBefore }));
            rows.trips[index].pointCount = route.length;
          }
        }
        const result = await prepareTransfer(from, rows, signal);
        if (!signal.aborted) setCode(result);
      } else {
        const result = await acceptTransfer(from, entered, signal);
        await m.refreshHistoryCopy();
        if (!signal.aborted) {
          close();
          m.setToast('已核对 ' + result.trips + ' 段行程和 ' + result.charges + ' 次充电，重复记录合并展示');
        }
      }
    } catch {
      if (!signal.aborted) setIssue(tab === 'make' ? '未能更新迁移码，请检查本机存储和授权。' :
        '无法接收，请检查迁移码、车辆、有效期和本机存储。连续输错五次后需重新生成。');
    } finally {
      action.current = null;
      if (!signal.aborted) setBusy(false);
    }
  }
  return <Sheet title="本机历史迁移" sub={'本车 · 尾号 ' + from.vin.slice(-4)} close={busy ? undefined : close}>
    {code ? <>
      <p className="small muted">记下这组一次性迁移码。24 小时内在本机切换连接，选择同一辆车，再回到这里点「接收历史」。</p>
      <h2 aria-label="本机迁移码">{code.slice(0, 4)} {code.slice(4)}</h2>
      <Hint kind="warn">请勿分享迁移码。只有本机可以接收，生成新码后旧码失效。</Hint>
    </> : <>
      <Seg label="迁移方向" current={tab} disabled={busy} options={[[ 'make', '准备迁移' ], [ 'receive', '接收历史' ]] as const}
        choose={next => { setTab(next); setEntered(''); setIssue(''); }} />
      {tab === 'make' ? <>
        <p className="small">{preparing ? '正在读取本机记录…' : '可复制 ' + trips.length + ' 段行程和 ' + charges.length + ' 次充电，包含手动填写的电费和单价。'}</p>
        <p className="small muted">只复制本机已加载且结束的记录。已移除的记录不会复制。切换前先同步所需的历史和轨迹。</p>
        {from.location && <Row icon="route" title="包含本机已保存的位置" right={<Switch label="包含本机已保存的位置"
          checked={locations} action={() => { if (!busy) setLocations(value => !value); }} />} />}
        {includeLocation && <Hint kind="warn">轨迹和充电位置可能透露常用地点。接收时还需要定位权限。</Hint>}
      </> : <>
        <p className="small muted">输入切换前在本机生成的 8 位迁移码。接收后与当前记录合并展示，保留现有手动电费。</p>
        <div className="field"><input type="password" inputMode="numeric" aria-label="输入本机迁移码" placeholder="8 位迁移码" autoComplete="off"
          maxLength={8} value={entered} disabled={busy} onChange={e => setEntered(e.target.value.replace(/\D/g, ''))} /></div>
        {!from.location && <Hint kind="warn">当前车辆未授权定位，接收时会移除路线和充电位置。</Hint>}
      </>}
      <p className="tiny muted">迁移仅在这部手机上进行。记录不会上传到新后端，账号、设备授权和蓝牙钥匙也不会转移。</p>
    </>}
    {issue && <p className="small error" role="alert">{issue}</p>}
    <SheetButtons cancel={() => { if (!busy) close(); }} cancelLabel={code ? '完成' : '取消'} danger={!!code}
      label={busy ? '处理中…' : code ? '作废迁移码' : tab === 'make' ? '生成迁移码' : '接收并合并'}
      disabled={busy || !code && (preparing || (tab === 'make' ? !(trips.length + charges.length) : entered.length !== 8))}
      action={() => void move()} />
  </Sheet>;
}
