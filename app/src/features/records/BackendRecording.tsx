import type { BackendRecording } from '../../data/types';
import { stamp } from '../../ui/components';

const problems = {
  upstream_auth: '请在后端重新登录零跑账号',
  rate_limited: '后端正在等待限流解除',
  archive_unavailable: '请检查后端档案和存储空间',
  unavailable: '请检查后端连接和采集设置',
};

const pauseMessages = {
  forbidden: '里程权限曾被收回。权限恢复后，请在后端管理台重新开启这辆车的采集。',
  vehicle_unavailable: '后端曾无法访问这辆车。车辆恢复显示后，请在后端管理台重新开启采集。',
  logout: '退出零跑账号时停止了采集。重新登录后，请在后端管理台为这辆车重新开启采集。',
};

export function recordingLabel(report: BackendRecording) {
  if (report.enabled === false) return report.pauseReason ? '已自动关闭' : '未开启';
  if (report.problem || report.archiveReady === false) return '需检查';
  if (report.collecting === true) return '采集中';
  if (report.collecting === false) return '等待采集';
  return report.enabled ? '已开启，状态待确认' : '状态未知';
}

type RecordingProps = { check?: { report: BackendRecording; checkedAt: number }; compact?: boolean; historical?: boolean };

// Use a dated snapshot, never infer a running recorder from the timestamp of a manual refresh.
export function RecordingStatus({ check, compact, historical }: RecordingProps) {
  if (!check) return null;
  const { report, checkedAt } = check;
  const problem = report.problem ?? (report.archiveReady === false ? 'archive_unavailable' : null);
  const disabled = report.enabled === false;
  return <div className="backend-recording" data-attention={!!problem || disabled}>
    <p><strong>{historical ? '上次检查时' : '后端记录'} · {recordingLabel(report)}</strong>
      <span>{historical ? stamp(checkedAt) : '上次检查 ' + stamp(checkedAt)}</span></p>
    <p>最近有效采样 {report.lastSampleAt ? stamp(report.lastSampleAt) : '暂无'}
      {report.gapCount != null ? <> · 检测到 {report.gapCount} 次中断</> : compact && ' · 中断情况未知'}</p>
    {problem && !(problem === 'unavailable' && report.pauseReason) && <p>{problems[problem]}。</p>}
    {disabled && (report.pauseReason || !historical) && <p>{report.pauseReason ? pauseMessages[report.pauseReason] :
      '仍可同步已有记录。要持续记录，请在后端为本车开启采集。'}</p>}
  </div>;
}
