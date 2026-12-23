import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import md5 from 'blueimp-md5';
import { readSetting, saveSetting } from '../../data/localDatabase';
import { cloud3DQueryKey } from '../../data/cloud/modelCache';
import { RecordingDiagnostics, readRecordingReport, recordingReportFields } from './RecordingDiagnostics';
import { hasBackgroundRecorder } from '../../platform/recorder';
import { failureLabels, loginStages, nativeSteps, nativeReasons } from '../../data/serviceFailure';
import type { startReadTrace } from '../../data/cloud/stateReadTrace';
import { readFailure } from '../../data/readDiagnostics';
import { checkNames, probeHost, runtimeFacts, timedCheck, type CheckName, type CheckResult } from '../../platform/diagnostics';
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import { keyDiagnosticsReader } from '../vehicle/vehicleBluetooth';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { diagnosticCsv, diagnosticText, diagnosticFamily, diagnosticRuns, diagnosticSteps, diagnosticYear, modelFinding, subscribeDiagnostics } from '../../data/modelDiagnostics';
import { saveTextFile } from '../../platform/settings';
import { stateIdentityLabels } from '../../data/cloud/stateIdentity';
import { Row, Section, Sheet, stamp } from '../../ui/components';
import { Icon, type IconName } from '../../ui/Icon';
import { ChildPageLink } from '../../ui/pageNavigation';
import { useVehicleVisual, VehicleModel } from '../appearance/VehicleModel';
import { useModelContext } from '../context';
import { recordingLabel } from '../records/BackendRecording';
import { backendConnectionStatus } from '../account/connectionStatus';

const powertrainReasons = {
  manual: '车主手动指定', model: '车型名称已标明动力类型', 'fuel-range': '燃油续航大于零',
  'combined-range': '同一工况下综合续航大于纯电续航', remembered: '本车此前已识别为增程',
  'no-fuel-range-evidence': '尚无燃油贡献续航的记录',
};
const rangeSources = { live: '表显续航', ev: '纯电续航', total: '综合续航', combined: '电续航与燃油续航之和', missing: '车端尚未提供有效续航' };

function DiagnosticViewer() {
  const visual = useVehicleVisual(false, true, true);
  return <div className="diagnostic-preview"><VehicleModel visual={visual} /></div>;
}

function DiagnosticHeading({ icon, title }: { icon: IconName; title: string }) {
  return <h2 className="diagnostic-heading"><span><Icon name={icon} size={19} /></span>{title}</h2>;
}

type NetworkReport = { trace?: ReturnType<ReturnType<typeof startReadTrace>>; at: string; environment: Record<string, string>; checks: Record<Exclude<CheckName, 'region'>, CheckResult> & { region?: CheckResult } };
const iso = (at: number | undefined) => at ? new Date(at).toISOString() : 'unknown';

export function Diagnostics({ platform }: { platform: string }) {
  const [exportOpen, setExportOpen] = useState(false);
  const m = useModelContext();
  const recording = m.live && (m.mode !== 'backend' || m.usesPhone) && !!m.cloudKey && hasBackgroundRecorder();
  const eligible = m.usesPhone && !m.expired && m.grants.mileage;
  const loginFailure = [readFailure(m.profileScope, 'sms'), readFailure(m.profileScope, 'login')]
    .filter(f => f != null).sort((a, b) => b.at.localeCompare(a.at))[0];
  const [search, setSearch] = useSearchParams();
  const { state: origin } = useLocation();
  const qc = useQueryClient();
  const runs = useSyncExternalStore(subscribeDiagnostics, () => diagnosticRuns(m.cloudKey));
  const scope = md5(JSON.stringify([m.profileScope, m.cloudKey]));
  const service = m.serviceDiagnostics;
  const reportScope = md5(JSON.stringify([scope, service?.scope, m.vehicle?.vin]));
  const active = useRef('');
  useEffect(() => {
    active.current = reportScope;
    return () => { active.current = ''; };
  }, [reportScope]);
  const [includeService, setIncludeService] = useState(true);
  const remote = useQuery({
    queryKey: ['service-diagnostics', reportScope],
    queryFn: service?.read ?? skipToken, enabled: false, retry: false, networkMode: 'always', gcTime: 0,
  });
  const readBluetooth = (m.mode === 'cloud' || m.mode === 'backend' && m.vehicle?.backendAccess?.bluetoothStatus) && !m.expired
    ? keyDiagnosticsReader(m.profileScope.replace(/^cloud:/, ''), m.vehicle?.vin) : undefined;
  const bluetooth = useQuery({
    queryKey: ['bluetooth-diagnostics', reportScope],
    queryFn: readBluetooth ?? skipToken, networkMode: 'always', retry: false, gcTime: 0,
  });
  const keyRuns = [...(bluetooth.data?.connections ?? []), ...(bluetooth.data?.operations ?? [])];
  const [saving, setSaving] = useState<'csv' | 'txt'>();
  const [notice, setNotice] = useState('');
  const storageKey = 'networkDiagnostic.v4.' + scope;
  const [networkReport, setNetworkReport] = useState(() => readSetting<NetworkReport | null>(storageKey, null)
    ?? readSetting<NetworkReport | null>('networkDiagnostic.017-test12.' + scope, null)
    ?? readSetting<NetworkReport | null>('networkDiagnostic.' + scope, null));
  const [testing, setTesting] = useState(false);
  const [networkError, setNetworkError] = useState('');
  const [showResults, setShowResults] = useState(false);
  const selected = !!m.client && !!m.vehicle && !m.expired;
  const mediaDenied = m.mode === 'backend' && m.vehicle?.backendAccess?.media === false;
  const canCheck = selected && !mediaDenied;
  const checking = canCheck && search.get('check') === '3d';
  async function checkNetwork() {
    if (testing) return;
    setTesting(true);
    setNetworkError('');
    const at = new Date().toISOString();
    const skip = (result: string): CheckResult => ({ result, at, durationMs: 0 });
    const reason = !m.live ? '跳过 · 未使用零跑账号登录' : m.expired ? '跳过 · 会话失效' : !m.client ? '跳过 · 账号未就绪' : '';
    const finishTrace = !reason ? m.client?.beginReadDiagnostics(m.vehicle?.vin ?? '') : undefined;
    try {
      const [environment, account, listHost, carHost, list, state] = await Promise.all([
        runtimeFacts(),
        m.mode === 'backend' ? skip('由个人后端管理登录') : probeHost('account'),
        m.mode === 'backend' ? skip('通过后端读取车辆列表') : probeHost('listHost'),
        m.mode === 'backend' ? skip('通过后端读取车况与素材') : probeHost('carHost'),
        reason ? skip(reason) : timedCheck(m.cloudDiagnostics.readList),
        reason || !m.vehicle ? skip(reason || '跳过 · 未选择车辆') : timedCheck(m.cloudDiagnostics.readState),
      ]);
      const region = !list.selectedAuthorized ? skip('跳过 · 本次列表未确认所选车辆')
        : state.businessCode === 302010205 || state.result === '成功' ? await timedCheck(m.cloudDiagnostics.readRegion)
        : skip('跳过 · 本次车况结果无需核对区域');
      const report = { at, environment, trace: finishTrace?.(), checks: { account, listHost, carHost, list, state, region } };
      setNetworkReport(report);
      setShowResults(true);
      try { saveSetting(storageKey, report); } catch { /* Keep the report exportable in memory. */ }
    } catch { setNetworkError('检测中断，可重试或导出已有记录。'); }
    finally { finishTrace?.(); setTesting(false); }
  }
  async function start() {
    setNotice('');
    await qc.resetQueries({ queryKey: cloud3DQueryKey(m.cloudKey), exact: true });
    setSearch({ check: '3d' }, { replace: true, state: origin });
  }
  async function save(format: 'csv' | 'txt') {
    if (saving) return;
    setSaving(format);
    setNotice('');
    try {
      const captured = new Date();
      const serialize = format === 'txt' ? diagnosticText : diagnosticCsv;
      const [local, server] = await Promise.all([
        readBluetooth ? bluetooth.refetch() : undefined,
        service && includeService ? remote.refetch({ cancelRefetch: false }) : undefined,
      ]);
      if (active.current !== reportScope) { setNotice('车辆或配对已切换，请重新导出。'); return; }
      const connections = local?.isSuccess ? local.data.connections : undefined;
      const attempts = local?.isSuccess ? local.data.operations : undefined;
      const bluetoothFields: Record<string, string> = {};
      if (readBluetooth) bluetoothFields['bluetooth.runs'] = String(connections?.length ?? 'unavailable');
      if (readBluetooth) bluetoothFields['bluetooth.app.runs'] = String(attempts?.length ?? 'unavailable');
      for (const [prefix, list] of [['bluetooth.', connections], ['bluetooth.app.', attempts]] as const) {
        list?.forEach(({ at, source, events }, index) => {
          const key = prefix + (index + 1);
          bluetoothFields[key] = iso(at) + ' · ' + source;
          events.forEach(({ ms, label }, i) => { bluetoothFields[key + '.' + (i + 1)] = '+' + ms + ' ms  ' + label; });
        });
      }
      const report = serialize({
        schema: '5', exportedAt: captured.toISOString(), ...await runtimeFacts(),
        mode: m.mode ?? 'signed-out', session: !m.live ? 'not-applicable' : m.expired ? 'expired' : m.client ? 'active' : 'unavailable',
        networkCheckAt: networkReport?.at ?? 'not-run',
        ...(networkReport ? { checkedEnvironment: JSON.stringify(networkReport.environment),
          stateReadTrace: JSON.stringify(networkReport.trace ?? null),
          ...Object.fromEntries(Object.entries(networkReport.checks).map(([key, value]) => ['check.' + key, JSON.stringify(value)])) } : {}),
        ...(m.live ? { vehicleSelected: String(!!m.vehicle), selectedRole: m.vehicle ? m.vehicle.shared ? 'shared' : 'owner' : 'none',
          stateReadIdentity: m.cloudDiagnostics.identity ?? 'unknown',
          vehicleIdentityMatchesLogin: String((m.backendClient ? m.backendClient.identityMatchesFor(m.vehicleId) :
            m.client?.vehicleIdentityMatchesLogin) ?? 'unknown'),
          vehicleCount: String(m.vehicles.length), vehicleListQuery: m.cloudDiagnostics.listStatus,
          vehicleListLastSuccess: iso(m.cloudDiagnostics.listLastSuccess), vehicleStateQuery: m.cloudDiagnostics.stateStatus,
          vehicleStateLastSuccess: iso(m.cloudDiagnostics.stateLastSuccess), vehicleReportedAt: iso(m.current.reportedAt),
          lastListFailure: JSON.stringify(m.cloudDiagnostics.listFailure()), lastStateFailure: JSON.stringify(m.cloudDiagnostics.stateFailure()),
          lastOperationPinFailure: JSON.stringify(readFailure(m.cloudKey, 'control-pin')) } : {}),
        lastSmsFailure: JSON.stringify(readFailure(m.profileScope, 'sms')), lastLoginFailure: JSON.stringify(readFailure(m.profileScope, 'login')),
        family: m.live ? diagnosticFamily(m.vehicle?.carType) ?? diagnosticFamily(m.vehicle?.model) ?? 'unknown' : 'not-applicable',
        year: m.live ? String(diagnosticYear(m.vehicle?.year) ?? 'unknown') : 'not-applicable', vehicleData: m.live ? m.cloudDiagnostics.stateStatus : 'not-applicable',
        ...(m.live && m.vehicle ? {
          listedCarTypePresent: String(!!m.vehicle.carType?.trim()),
          powertrain: m.powertrainInfo.type, powertrainPreference: m.powertrainInfo.preference,
          powertrainReason: m.powertrainInfo.reason, currentRangeEvidence: m.powertrainInfo.evidence ?? 'none',
          rangeSource: m.rangeSource, displayedRangeKm: String(m.current.range ?? 'unknown'),
          rangeReadingsKm: JSON.stringify(m.rangeReadings ?? null),
          climateTargetC: String(m.current.climateTemp ?? 'unknown'),
        } : {}),
        ...(recording ? { 'recording.source': m.source, 'recording.phoneEligible': String(eligible),
          'recording.mileageGranted': String(m.grants.mileage), ...recordingReportFields(await readRecordingReport(m.cloudKey)) } : {}),
        ...bluetoothFields,
        ...(service && (includeService && server?.isSuccess ? server.data.fields :
          { 'service.check': includeService ? 'unavailable' : 'skipped' })),
        ...(m.recorderCheck && {
          'recorder.checkedAt': iso(m.recorderCheck.checkedAt),
          'recorder.enabled': String(m.recorderCheck.report.enabled ?? 'unknown'),
          'recorder.collecting': String(m.recorderCheck.report.collecting ?? 'unknown'),
          'recorder.archiveReady': String(m.recorderCheck.report.archiveReady ?? 'unknown'),
          'recorder.lastSampleAt': iso(m.recorderCheck.report.lastSampleAt ?? undefined),
          'recorder.gapCount': String(m.recorderCheck.report.gapCount ?? 'unknown'),
          'recorder.problem': m.recorderCheck.report.problem ?? 'none',
          ...(m.recorderCheck.report.pauseReason && { 'recorder.pauseReason': m.recorderCheck.report.pauseReason }),
        }),
        ...(m.recordService.configured && { 'records.backend': m.recordService.info?.kind ?? 'unavailable',
          'records.authorization': m.recordService.issue ? 'error' : 'paired', 'records.lastSync': iso(m.ha.lastSync || undefined) }),
        ...(m.backendInfo && { 'backend.kind': m.backendInfo.kind, 'backend.protocol': '1',
          'backend.authorization': m.backendIssue ?? (m.expired ? 'expired' : 'active'),
          'backend.receivedAt': iso(m.current.receivedAt ?? undefined), 'backend.lastSync': iso(m.ha.lastSync || undefined),
          'backend.capabilityCount': String(m.backendCapabilities?.length ?? 'unknown') }),
        ha: m.ha.expired ? 'expired' : m.ha.error ? 'error' : m.ha.connected ? 'connected' : 'disconnected',
      }, runs);
      const name = 'leapmore-diagnostics-' + captured.toISOString().replace(/[^0-9]/g, '').slice(0, 17) + '.' + format;
      if (active.current !== reportScope) { setNotice('车辆或配对已切换，请重新导出。'); return; }
      const done = service && includeService && server?.data?.fields['service.check'] !== 'ok'
        ? '已导出手机记录。后端诊断不完整，原因已写入报告。' : '诊断报告已导出。';
      setNotice(await saveTextFile(name, report) ? done : '已取消导出。');
    } catch { setNotice('无法保存诊断报告，请重新选择保存位置。'); }
    finally { setSaving(undefined); }
  }
  const explanation = mediaDenied ? '需要后端授权车图和媒体，才能检测本车车模。' :
    m.expired ? '恢复连接后可检测本车车模。' :
    m.live ? '选择已授权车辆后可检测本车车模。' : '登录零跑账号并选车后可检测本车车模。';
  const source = m.simulated ? '本机演示' : m.mode === 'ha' ? 'Home Assistant' : m.mode === 'backend' ? m.backendInfo?.kind === 'ha' ? 'HA 车辆服务' : '个人后端' : m.live ? '零跑云' : '未登录';
  const backend = m.mode === 'backend' ? backendConnectionStatus(m) : undefined;
  const recent = m.current.reportedAt || (!backend ? m.current.at : undefined);
  const state = !m.mode ? '尚未登录' : m.expired || m.mode === 'ha' && m.ha.expired ? '会话已失效' :
    !m.vehicle ? '未选择车辆' : m.scenario === 'offline' || backend?.label === '连接中断' || m.mode === 'ha' && m.ha.error ? '连接中断' :
    m.scenario === 'stale' ? '车况待更新' : !recent || backend && backend.label !== '已连接' ? '等待车况' : '车况已更新';
  const historyIssue = m.recordService.issue || m.ha.historyIssue || m.ha.error;
  const lastKnown = state !== '车况已更新' || !!historyIssue;
  const recordSync = m.recordsViaBackend ? m.ha.lastRecordSync : m.ha.lastSync;
  return <>
    <div className="diagnostic-status" data-online={state === '车况已更新'}>
      <i /><div><strong>{state}</strong><small>{recent && m.vehicle ? '车况上报 · ' + stamp(recent) : source}</small></div>
    </div>
    <Section title="运行信息" className="diagnostic-card">
      <dl className="diagnostic-info">
        <div><dt>数据来源</dt><dd>{source}</dd></div>
        {m.backendInfo && <div><dt>后端接收车况</dt><dd>{stamp(m.current.receivedAt)}</dd></div>}
        {m.recordService.configured && <div><dt>历史记录</dt><dd>{m.recordService.info?.kind === 'ha' ? 'HA 后端' : '个人后端'} · 只读</dd></div>}
        {(m.backendInfo || m.recordService.configured || m.mode === 'ha') &&
          <div><dt>上次记录同步</dt><dd>{historyIssue ? '需检查 · ' : !m.usesHA && !backend ? '已暂停 · ' : ''}{recordSync ? stamp(recordSync) : '尚未同步'}</dd></div>}
        {m.recorderCheck && <><div><dt>后端采集</dt><dd>{lastKnown && '上次状态 · '}{recordingLabel(m.recorderCheck.report)}</dd></div>
          <div><dt>上次采集检查</dt><dd>{stamp(m.recorderCheck.checkedAt)}</dd></div>
          <div><dt>最近有效采样</dt><dd>{stamp(m.recorderCheck.report.lastSampleAt)}</dd></div></>}
        <div><dt>当前车辆</dt><dd>{m.vehicle ? m.name : '未选择'}</dd></div>
        <div><dt>应用版本</dt><dd>{platform}</dd></div>
        <div><dt>诊断检查</dt><dd>{testing ? '检查中…' : networkReport ? stamp(Date.parse(networkReport.at)) : '尚未检查'}</dd></div>
      </dl>
      <div className="diagnostic-pair">
        <button className="btn accent" disabled={testing} onClick={() => void checkNetwork()}>{testing ? '检查中…' : '检测网络与车辆'}</button>
        <button className="btn secondary" aria-haspopup="dialog" disabled={testing || !!saving} onClick={() => { setNotice(''); setExportOpen(true); }}>导出报告</button>
      </div>
      {loginFailure && <p>最近失败 · {stamp(Date.parse(loginFailure.at))} · {loginFailure.stage ? loginStages[loginFailure.stage] : '账号请求'}
        {' · ' + failureLabels[loginFailure.kind]}{loginFailure.nativeCode ? '（鸿蒙 ' + loginFailure.nativeCode + '）' : ''}</p>}
      {networkError && <p role="status">{networkError}</p>}
      {networkReport && <details className="diagnostic-results" open={showResults} onToggle={e => setShowResults(e.currentTarget.open)}>
        <summary>检测结果<time dateTime={networkReport.at}>{stamp(Date.parse(networkReport.at))}</time><Icon name="chevrond" size={15} /></summary>
        <dl>{(Object.keys(checkNames) as CheckName[]).map(key => {
          const check = networkReport.checks[key];
          if (!check) return null;
          return <div key={key}><dt>{checkNames[key]}</dt><dd>{check.result}
            {check.nativeCode ? '（鸿蒙 ' + check.nativeCode + '）' : ''}
            {check.httpStatus !== undefined && '（HTTP ' + check.httpStatus + '）'}
            {check.businessCode !== undefined && '（业务码 ' + check.businessCode + '）'}
            {check.nativeStep && nativeSteps[check.nativeStep] && ' · ' + nativeSteps[check.nativeStep]}
            {check.nativeReason && nativeReasons[check.nativeReason] && ' · ' + nativeReasons[check.nativeReason]}</dd></div>;
        })}</dl>
        <p className="tiny muted">{networkReport.environment.os} · LeapMore {networkReport.environment.version}
          {networkReport.environment.webViewVersion && ' · WebView ' + networkReport.environment.webViewVersion}</p>
      </details>}
    </Section>
    {selected && <div className="list-card"><Row list icon="key" title="车况读取身份" keepOrigin to={m.mode === 'backend' ? undefined : '/states/identity'}
      sub={m.mode === 'backend' ? '由后端管理' : undefined}
      right={m.cloudDiagnostics.identity ? stateIdentityLabels[m.cloudDiagnostics.identity] : undefined} /></div>}
    {recording && <RecordingDiagnostics scope={m.cloudKey} eligible={eligible} />}
    {service && <Section className="diagnostic-card service-diagnostics">
      <DiagnosticHeading icon="server" title={service.historyOnly ? '后端记录诊断' : '后端服务诊断'} />
      <p role="status">{remote.isFetching ? '正在核验本车的后端授权…' : remote.data?.message ??
        (service.historyOnly ? '检查本车的后台采样、归档和记录同步。' : '检查本车的刷新、后台采样、蓝牙授权和近期请求耗时。')}</p>
      {remote.data?.events.map(({ at, label, detail, ms }, i) => <details key={at + '-' + i} className="diagnostic-run">
        <summary>{stamp(at)} · {label} · {ms} ms</summary><p>{detail}</p>
      </details>)}
      <button className="btn ghost sm" disabled={remote.isFetching || !!saving}
        onClick={() => void remote.refetch()}>读取后端诊断</button>
    </Section>}
    {readBluetooth && <Section className="diagnostic-card bluetooth-diagnostics">
      <DiagnosticHeading icon="bluetooth" title="蓝牙钥匙连接诊断" />
      {bluetooth.isError || bluetooth.data && !bluetooth.data.connections ? <p>无法读取系统蓝牙连接记录。</p> : !keyRuns.length &&
        <p>{bluetooth.isFetching ? '正在读取连接记录…' : '本车暂无连接记录。请在车辆控制中尝试连接蓝牙钥匙。'}</p>}
      {keyRuns.map(({ at, source, events }, index) => <details className="diagnostic-run" key={at + '-' + index}>
        <summary>{stamp(at)} · {source} · {events.at(-1)?.label}</summary>
        <ol>{events.map(({ label, ms }, i) => <li key={i}>{label} <small>+{ms} ms</small></li>)}</ol>
      </details>)}
      <button className="btn ghost sm" disabled={bluetooth.isFetching} onClick={() => void bluetooth.refetch()}>刷新蓝牙记录</button>
    </Section>}
    <Section className="diagnostic-card">
      <DiagnosticHeading icon="car" title="3D 车模诊断" />
      {checking && <DiagnosticViewer />}
      {canCheck && !runs.length && <p>检测本车素材获取和模型加载过程。</p>}
      {!canCheck && <p>{explanation}</p>}
      {canCheck && (checking ? <Link className="btn ghost sm" to="/states" replace state={origin}>结束检测</Link> :
        <button className="btn ghost sm" onClick={() => void start()}>检测本车 3D 车模</button>)}
      {runs.map(run => <details key={run.id} className="diagnostic-run">
        <summary>{stamp(run.at)} · {modelFinding(run)}</summary>
        <ol>{run.events.map((event, index) => <li key={index}>
          <span>{diagnosticSteps[event.step]}</span> <small>+{((event.at - run.at) / 1000).toFixed(1)} 秒</small>
          {event.facts?.modelType !== undefined && <small> · modelType {event.facts.modelType}</small>}
          {event.facts?.format && <small> · {event.facts.format.toUpperCase()} · {event.facts.bytes} 字节</small>}
          {event.facts?.c01Compat && <small> · 已应用 C01 兼容修复</small>}
        </li>)}</ol>
      </details>)}
    </Section>
    {exportOpen && <Sheet title="导出诊断报告" showClose close={saving ? undefined : () => setExportOpen(false)}>
      <p>包含设备版本、网络检测、车辆读取{recording ? "、后台采样" : ""}{readBluetooth ? "、蓝牙连接过程" : ""}和最近三次车模加载记录。已排除账号、车架号、位置、Wi-Fi 名称和素材密钥。</p>
      {service && <>
        <label><input type="checkbox" checked={includeService} disabled={!!saving}
          onChange={e => setIncludeService(e.target.checked)} /> 同时读取本车的后端诊断</label>
        <p>仅向已配对的后端请求摘要。手机日志不会上传，后端离线时仍可导出。</p>
      </>}
      <p>分享前请留意报告中的时间和车况信息。</p>
      <div className="diagnostic-exports">{(['txt', 'csv'] as const).map(format =>
        <button key={format} className="btn ghost sm" aria-label={'导出诊断报告（' + format.toUpperCase() + '）'} disabled={!!saving || testing} onClick={() => void save(format)}>
          <Icon name="download" size={16} />{saving === format ? '正在导出…' : '导出 ' + format.toUpperCase()}
        </button>)}</div>
      {notice && <p role="status">{notice}</p>}
    </Sheet>}
    {m.live && m.vehicle && <details className="card diagnostic-fold">
      <summary>动力类型与续航<Icon name="chevrond" size={16} /></summary>
      <div className="diagnostic-fold-body">
        <p>当前按{m.powertrainInfo.type === 'reev' ? '增程' : '纯电'}显示。{powertrainReasons[m.powertrainInfo.reason]}。</p>
        <p>{rangeSources[m.rangeSource]}{m.current.range !== null && ' · ' + m.current.range + ' km'}</p>
        <ChildPageLink className="link" to="/vehicle-manage">管理本车动力类型</ChildPageLink>
      </div>
    </details>}
  </>;
}
