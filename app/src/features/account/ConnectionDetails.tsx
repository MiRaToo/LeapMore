import type { ReactNode } from 'react';
import type { BackendConnection } from '../../data/ha/backend';
import { Hint, Row, Section } from '../../ui/components';
import { Icon } from '../../ui/Icon';
import { useModelContext } from '../context';
import { BackendUpdateDetails } from './BackendUpdates';
import { backendConnectionStatus, connectionTime } from './connectionStatus';
import { vehicleAccessRows } from './vehicleAccess';
import { studioAuthHint, studioOrigin } from '../../data/backend/studio';

type Details = {
  connection: Pick<BackendConnection, 'kind' | 'url' | 'lan'>;
  recordsOnly: boolean;
  busy: boolean;
  check: () => void;
  manage: () => void;
  tokenSettings: ReactNode;
  note: string;
};

function Clock({ label, value }: { label: string; value?: number | null }) {
  const text = connectionTime(value);
  return <div><dt>{label}</dt><dd>{text === '未知' || value == null ? text :
    <time dateTime={new Date(value).toISOString()}>{text}</time>}</dd></div>;
}

export function ConnectionDetails({ connection, recordsOnly, busy, check, manage, tokenSettings, note }: Details) {
  const m = useModelContext();
  const isHA = connection.kind === 'ha';
  const method = isHA ? 'Home Assistant' : studioOrigin(connection.url) ? '魔搭创空间' : '个人后端';
  const status = recordsOnly ? undefined : backendConnectionStatus(m);
  const suffix = !recordsOnly && m.backendInfo?.deviceSuffix;
  const issue = recordsOnly ? m.recordService.issue : m.expired ?
    m.backendIssue === 'studio_auth' ? studioAuthHint :
    m.backendIssue === 'ha_auth' ? 'Home Assistant 授权已失效。请重新授权后检查连接。' :
    m.backendIssue === 'upstream_auth' ? '请在个人后端重新登录零跑账号，然后检查连接。' :
    '本机授权已失效。请在后端检查这部手机的授权，或断开后重新配对。' : '';
  const historyIssue = !recordsOnly && !m.expired && m.ha.historyIssue;
  const needsSync = recordsOnly || !m.expired && m.vehicle && (historyIssue || m.ha.error || m.ha.privacyUnavailable);
  const needsAccess = !recordsOnly && !m.expired && m.vehicle &&
    (m.backendAccessFailed || m.backendControlUnavailable || vehicleAccessRows(connection.kind, m.vehicle, m.canSee).some(row => !row.granted));
  const checking = busy || m.ha.historyChecking;
  return <>
    {issue && <Hint kind="warn" icon="alert">{issue}</Hint>}
    {historyIssue && <Hint kind="warn" icon="alert">{historyIssue} 可点「检查连接」重新核验。</Hint>}
    <Section>
      <dl className="connection-data">
        <div><dt>连接方式</dt><dd>{method}</dd></div>
        {status ? <div><dt>连接状态</dt><dd role="status" className="connection-status"
          data-state={status.attention ? 'attention' : status.label === '已连接' ? 'ready' : 'pending'}>{status.label}</dd></div> :
          <div><dt>授权范围</dt><dd>仅同步记录 · 只读</dd></div>}
        <div><dt>后端地址</dt><dd><bdi>{new URL(connection.url).host}</bdi></dd></div>
        {!!connection.lan && <div><dt>传输方式</dt><dd>局域网 HTTP · 应用内加密</dd></div>}
        <div><dt>当前车辆</dt><dd>{m.vehicle ? m.name : '尚未选车'}</dd></div>
        {!recordsOnly && <div><dt>设备编号</dt><dd>{suffix ? <bdi>••••{suffix}</bdi> : '未知'}</dd></div>}
        {recordsOnly && (!m.usesHA || !m.ha.lastSync ?
          <div><dt>上次同步</dt><dd>{m.usesHA ? '尚未同步' : '已暂停'}</dd></div> :
          <Clock label="上次同步" value={m.ha.lastSync} />)}
      </dl>
    </Section>
    {!recordsOnly && m.vehicle && <Section title="车况更新">
      <dl className="connection-data connection-times">
        <Clock label="车辆上报" value={m.current.reportedAt} />
        <Clock label="后端接收" value={m.current.receivedAt} />
      </dl>
    </Section>}
    <Section className="connection-actions">
      {isHA && !connection.lan && <Row list icon="key" title="重新授权 Home Assistant"
        to={recordsOnly ? '/ha?pair=records' : '/ha?pair=1'} keepOrigin />}
      {tokenSettings}
      <button className="list-row tap" type="button" disabled={checking} onClick={check}>
        <span className="ic"><Icon name="refresh" size={19} /></span>
        <span className="t">{m.ha.historyChecking ? '正在核验…' : busy ? '请稍候…' : '检查连接'}</span>
      </button>
      <button className="list-row tap" type="button" onClick={manage} aria-label="打开后端管理台，在浏览器中打开">
        <span className="ic"><Icon name="server" size={19} /></span><span className="t">打开后端管理台</span>
        <span className="connection-external" aria-hidden="true">↗</span>
      </button>
      <BackendUpdateDetails connection={connection} />
      {!recordsOnly && !m.vehicle && !m.expired && <Row list icon="car" title="选择车辆" to="/vehicles" keepOrigin />}
      {needsAccess && <Row list icon="shield" title="车辆授权" to="/vehicle-access" keepOrigin />}
      {needsSync && <Row list icon="route" title="记录同步" to="/records-source" keepOrigin />}
      {(status?.attention || issue || historyIssue || note) &&
        <Row list icon="file" title="故障诊断" to="/states" keepOrigin />}
      {note && <p className="small muted" role="status">{note}</p>}
    </Section>
  </>;
}
