import type { BackendIssue } from '../../data/backend/protocol.ts';

type RequestStatus = 'pending' | 'error' | 'success';
type ConnectionInput = {
  backendInfo?: { kind: 'ha' | 'server' } | null;
  backendIssue?: BackendIssue;
  expired: boolean;
  scenario: string;
  vehicle?: { id: string } | null;
  cloudDiagnostics: { listStatus: RequestStatus; stateStatus: RequestStatus };
  current: { reportedAt?: number | null };
};

// Pairing and the last recorder health snapshot can both outlive connectivity.
// Only the live vehicle list and state queries can confirm a working connection.
function liveStatus(m: ConnectionInput) {
  if (m.expired || m.backendIssue) return '需重新授权';
  const { listStatus, stateStatus } = m.cloudDiagnostics;
  if (m.scenario === 'offline' || listStatus === 'error' || (m.vehicle && stateStatus === 'error')) return '连接中断';
  if (m.vehicle && m.scenario === 'stale') return m.current.reportedAt ? '上报延迟' : '待检查';
  if (!m.backendInfo) return '待检查';
  if (listStatus === 'pending') return '正在连接';
  if (!m.vehicle) return '已配对';
  if (stateStatus === 'pending') return '正在连接';
  return '已连接';
}

export function backendConnectionStatus(m: ConnectionInput) {
  const label = liveStatus(m);
  const service = m.backendInfo?.kind === 'ha' ? 'Home Assistant' : '个人后端';
  return { label, summary: `${service} · ${label}`,
    attention: label !== '已连接' && label !== '正在连接' && label !== '已配对' };
}

// The two clocks have different meanings. Never fill a missing report with a receipt.
export function connectionTime(value: number | null | undefined, now = Date.now()) {
  if (!value || value < 0) return '未知';
  const at = new Date(value);
  if (!Number.isFinite(at.getTime())) return '未知';
  const pad = (part: number) => String(part).padStart(2, '0');
  const clock = [at.getHours(), at.getMinutes(), at.getSeconds()].map(pad).join(':');
  if (at.toDateString() === new Date(now).toDateString()) return clock;
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${clock}`;
}
