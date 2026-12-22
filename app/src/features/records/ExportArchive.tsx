import { useEffect, useRef, useState } from 'react';
import { exportArchive, InvalidArchive, type ExportedArchive } from '../../data/ha/exportArchive';
import { saveArchiveFile } from '../../platform/settings';
import { Hint, Sheet, SheetButtons, stamp } from '../../ui/components';
import { useModelContext } from '../context';

export function ExportArchive({ close }: { close: () => void }) {
  const m = useModelContext();
  const source = m.ha.archiveExport;
  const [result, setResult] = useState<ExportedArchive>();
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  const action = useRef<AbortController | null>(null);
  useEffect(() => () => { action.current?.abort(); }, []);
  function dismiss() {
    action.current?.abort();
    close();
  }
  async function run() {
    if (!source || action.current) return;
    const controller = new AbortController();
    action.current = controller;
    const { signal } = controller;
    setBusy(true);
    setIssue('');
    try {
      if (result) {
        const saved = await saveArchiveFile(result.name, result.file, signal);
        if (saved && !signal.aborted) {
          close();
          m.setToast('已导出后端历史档案');
        }
      } else {
        const { data, vehicle, migration } = await source.read(signal);
        const checked = await exportArchive(data, vehicle, migration, signal);
        if (!signal.aborted) setResult(checked);
      }
    } catch (error) {
      if (!signal.aborted) setIssue(error instanceof InvalidArchive ? error.message : result ?
        '无法保存档案，请检查可用空间或更换保存位置。' : '未能获取完整档案，请检查授权、连接和可用空间后重试。');
    } finally {
      action.current = null;
      if (!signal.aborted) setBusy(false);
    }
  }
  const counts = result?.counts;
  return <Sheet title="导出后端历史档案" sub="本车 · 后端保留的全部时间范围" close={dismiss}>
    {!counts && <p className="small muted">先从后端同步并核对所有采样、行程和充电记录。档案较大时请保持页面打开。</p>}
    {result && counts && <>
      <p className="small" role="status">已核对 {counts.samples} 个采样、{counts.trips} 段行程、{counts.charges} 次充电和 {counts.events} 条采集事件。</p>
      {result.first != null && <p className="small muted">采样接收时间从 {stamp(result.first)} 至 {stamp(result.last ?? result.first)}。</p>}
      {counts.incomplete > 0 && <Hint kind="warn">{counts.incomplete} 段记录尚未结束，或后端未确认采样关联完整。文件保留原标记。</Hint>}
      {result.migration !== 'complete' && <Hint kind="warn">后端尚未确认旧数据迁移完整。切换前请保留原服务的备份。</Hint>}
      <p className="tiny muted">文件大小 {(result.file.size / 1024 / 1024).toFixed(2)} MB · SHA-256 前 12 位 {result.sha256.slice(0, 12)}</p>
    </>}
    <p className="small muted">文件不含位置、账号、VIN 或密钥。时间、里程和能耗仍属个人数据，请妥善保管。轨迹可在行程详情单独导出。</p>
    <p className="tiny muted">文件可离线核验，不能直接还原到另一后端。保存本机行程和充电明细请用「导出本机记录 CSV」。</p>
    {issue && <p className="small error" role="alert">{issue}</p>}
    <SheetButtons cancel={dismiss} label={result ? busy ? '正在保存…' : '保存档案' : busy ? '正在核对…' : '同步并核对'}
      action={() => void run()} disabled={busy || !source} />
  </Sheet>;
}
