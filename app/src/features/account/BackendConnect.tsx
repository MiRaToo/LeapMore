import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Browser } from '@capacitor/browser';
import { Capacitor } from '@capacitor/core';
import { useModelContext } from '../context';
import { BackendError, pairBackend, requestBackend, type BackendConnection } from '../../data/ha/backend';
import { parseInvitation, pairingAddress, takeInvitation } from '../../data/backend/pairing';
import { canProbeLan, isLanInvitation, lanAddress, LanDiagnostic, pastedLanInvitation, probeLan } from '../../data/backend/lan';
import { backendVehicles } from '../../data/backend/protocol';
import { studioAddress, studioAuthHint, studioManageUrl, studioOrigin, studioTokenPage, validStudioToken } from '../../data/backend/studio';
import { AppBar, Hint, Row, Section, Seg, Sheet, SheetButtons, stamp } from '../../ui/components';
import { Icon } from '../../ui/Icon';
import { hasCloudSession } from './session';
import { recordingLabel, RecordingStatus } from '../records/BackendRecording';

async function revokePending(connection: BackendConnection) {
  await requestBackend(connection, 'devices/revoke', { device_id: connection.deviceId });
}

export function BackendConnect() {
  const m = useModelContext();
  const navigate = useNavigate();
  const { key } = useLocation();
  const [params] = useSearchParams();
  const [usage, setUsage] = useState<'records' | 'full'>(params.get('use') === 'full' ? 'full' : 'records');
  const [kind, setKind] = useState<'server' | 'ha'>(params.get('kind') === 'ha' ? 'ha' : 'server');
  const [useStudio, setUseStudio] = useState(params.get('kind') === 'studio');
  const [platformToken, setPlatformToken] = useState('');
  const [renewing, setRenewing] = useState(false);
  const [useLan, setUseLan] = useState(params.get('transport') === 'lan');
  const [confirmLan, setConfirmLan] = useState('');
  const [openAdmin, setOpenAdmin] = useState(false);
  const lan = kind === 'ha' && useLan;
  const [url, setUrl] = useState('');
  const [code, setCode] = useState('');
  const [note, setNote] = useState('');
  const [sending, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [reachable, setReachable] = useState(false);
  const [replaceCode, setReplaceCode] = useState(false);
  const codeField = useRef<HTMLInputElement>(null);
  const busy = sending || checking;
  const [direct, setDirect] = useState<boolean | undefined>(m.mode === 'cloud' ? true : undefined);
  const [review, setReview] = useState<BackendConnection>();
  const [disconnect, setDisconnect] = useState(false);
  const request = useRef<AbortController>();
  const pending = useRef<BackendConnection>();
  const connected = m.mode === 'backend';
  const sync = m.recordService;
  const canChoose = m.mode === 'cloud' && (!!m.vehicle && !m.expired || sync.configured);
  const recordsOnly = canChoose && usage === 'records';
  const pairedRecords = recordsOnly && !!sync.info;
  const current = recordsOnly ? sync.info : m.backendInfo;
  const haUrl = m.ha.haAuthorized && !m.ha.expired ? m.ha.settings?.url : undefined;
  const authorizeHA = recordsOnly ? '/ha?pair=records' : '/ha?pair=full';
  const address = kind === 'ha' && !lan ? haUrl : url;
  const studio = kind === 'server' && (useStudio || !!studioAddress(url));
  const pairedStudio = current?.kind === 'server' && studioOrigin(current.url);
  const formNote = (lan || studio) && !connected && !pairedRecords && !review;
  // An IP entered without a port still means port 80. Offer HA's usual
  // direct port as an explicit edit, never follow a redirect or auto-retry.
  let suggestedAddress = '';
  if (lan && url) {
    try {
      const parsed = new URL(lanAddress(url));
      if (!parsed.port) suggestedAddress = parsed.origin + ':8123';
    } catch { /* The form validates incomplete input on submit. */ }
  }
  function changeAddress(value: string) {
    if (studioAddress(value) !== studioAddress(url)) setPlatformToken('');
    setUrl(value);
    setReachable(false);
    setNote('');
  }
  function newCode() {
    setConfirmLan('');
    setCode('');
    setNote('');
    setReplaceCode(false);
    requestAnimationFrame(() => codeField.current?.focus());
  }
  async function checkAddress() {
    if (!lan || request.current || busy) return;
    const controller = new AbortController();
    request.current = controller;
    setChecking(true);
    setReachable(false);
    setNote('');
    try {
      await probeLan(url);
      if (!controller.signal.aborted) setReachable(true);
    } catch (error) {
      if (!controller.signal.aborted) setNote(new BackendError(error instanceof LanDiagnostic ? error.code : 'lan_unconfirmed').message);
    } finally {
      request.current = undefined;
      setChecking(false);
    }
  }
  function useHaPort() {
    if (busy || !suggestedAddress) return;
    setConfirmLan('');
    changeAddress(suggestedAddress);
  }
  function selectTransport(next: 'https' | 'lan') {
    setUseLan(next === 'lan');
    setNote('');
    setCode('');
    setConfirmLan('');
    let local = '';
    if (next === 'lan' && haUrl) {
      try { local = lanAddress(haUrl); } catch { /* Typed address required. */ }
    }
    changeAddress(local);
  }
  const back = recordsOnly && m.vehicle ? '/records-source' : m.mode && m.vehicle ? '/mine' : connected ? '/vehicles' : '/login';
  function prefill(invitation: NonNullable<ReturnType<typeof parseInvitation>>) {
    if (studioAddress(invitation.url) !== studioAddress(url)) setPlatformToken('');
    setUseStudio(invitation.kind === 'server' && !!studioAddress(invitation.url));
    setUseLan(false);
    setConfirmLan('');
    setKind(invitation.kind);
    setUrl(invitation.url);
    setCode(invitation.code);
    setNote('请核对配对链接中的服务器地址和授权来源。');
  }
  useEffect(() => {
    const invitation = takeInvitation();
    if (invitation && !lan && !connected && !pending.current && !request.current) prefill(invitation);
  }, [key, connected, lan]);
  useEffect(() => {
    let active = true;
    if (!connected) void hasCloudSession().then(value => { if (active) setDirect(value); }).catch(() => { if (active) setDirect(true); });
    return () => {
      active = false;
      request.current?.abort();
      if (pending.current) void revokePending(pending.current).catch(() => {});
    };
  }, [connected]);
  async function pair(approvedAddress?: string) {
    if (request.current) return;
    if (!address) { setNote('请填写服务器地址。'); return; }
    if (sync.loading) { setNote('正在读取本机连接信息，请稍后重试。'); return; }
    let server: string;
    if (studio && !studioAddress(address)) { setNote(new BackendError('studio_address').message); return; }
    if (studio && !validStudioToken(platformToken.trim())) { setNote(new BackendError('studio_token').message); return; }
    try { server = studio ? studioAddress(address)! : lan ? lanAddress(address) : pairingAddress(address); }
    catch { setNote(lan ? '请输入家庭网络中的 IPv4 地址和 HA 端口，例如 http://192.168.1.10:8123。' :
      '请输入完整的 HTTPS 后端地址，不要包含账号或查询参数。'); return; }
    if (lan && !isLanInvitation(code.trim())) {
      setNote(new BackendError(/lmi1\./i.test(code) ? 'lan_incomplete' : 'lan_invitation').message);
      return;
    }
    if (lan && approvedAddress !== server) { setNote(''); setConfirmLan(server); return; }
    if (!lan && approvedAddress) return;
    if (!lan && kind === 'ha' && url && server !== url) { setNote('配对链接与已授权的 Home Assistant 地址不一致。'); return; }
    if (!code.trim()) { setNote('请输入后端生成的一次性配对码。'); return; }
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setReplaceCode(false);
    setNote('');
    try {
      const secret = kind === 'ha' && !lan ? code.trim().toUpperCase() : code.trim();
      if (recordsOnly) {
        await sync.pair(kind, server, secret, controller.signal, lan, studio ? platformToken : undefined);
        if (controller.signal.aborted) return;
        setPlatformToken('');
        setCode('');
        setConfirmLan('');
        m.setToast('已连接记录后端，保留手机直连');
        navigate('/records-source', { replace: true });
        return;
      }
      const result = await pairBackend(kind, server, secret, controller.signal, undefined, lan, studio ? platformToken : undefined);
      if (controller.signal.aborted) { void revokePending(result).catch(() => {}); return; }
      pending.current = result;
      setPlatformToken('');
      backendVehicles(result.vehicles);
      setCode('');
      setConfirmLan('');
      setReview(result);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (pending.current) void revokePending(pending.current).catch(() => {});
      pending.current = undefined;
      const consumed = error instanceof BackendError && error.invitationUsed;
      setReplaceCode(lan && error instanceof BackendError && (consumed || error.code === 'lan_rejected' || error.code === 'unauthorized'));
      setNote(error instanceof BackendError ? error.message + (consumed && lan ? ' 本次长码已使用，请在 HA 重新生成。' : '') : lan ? '局域网配对未完成。请核对 HA 地址、端口和长码，再试一次。' : recordsOnly ? '配对失败，请确认后端为本车授予了只读历史权限。' :
        kind === 'ha' ? '无法配对，请检查 HA 授权并确认 LeapToHA 已升级。旧版仍可同步历史。' : '无法验证后端，请核对服务器地址和配对码。');
    } finally { request.current = undefined; setBusy(false); }
  }
  async function confirm() {
    if (!review || busy) return;
    setBusy(true);
    pending.current = undefined;
    try {
      await m.activateBackend(review);
      navigate('/vehicles', { replace: true });
    } catch {
      pending.current = review;
      setNote(direct ? '无法保存连接。原蓝牙钥匙可能已暂停，请检查本机安全存储和钥匙状态。' : '无法保存连接，请检查本机安全存储。');
      setBusy(false);
    }
  }
  async function cancel() {
    if (!review || busy) return;
    setBusy(true);
    pending.current = undefined;
    try { await revokePending(review); }
    catch { setNote('本机未启用新连接，请在后端检查并撤销未使用的设备。'); }
    finally { setBusy(false); setReview(undefined); }
  }
  async function leave() {
    setBusy(true);
    try {
      if (recordsOnly) {
        await sync.disconnect();
        m.setToast('已断开记录后端，手机直连不变');
        navigate('/records-source', { replace: true });
        return;
      }
      await m.logout();
      navigate('/login', { replace: true });
    } catch { setNote(recordsOnly ? '请检查本机连接，并在记录后端确认是否已撤销设备。' : '暂时无法清除本机授权，请重试。'); setDisconnect(false); }
    finally { setBusy(false); }
  }
  async function restore() {
    if (busy || m.ha.historyChecking) return;
    setBusy(true);
    setNote('');
    try {
      if (recordsOnly) { await sync.refresh(); return; }
      await m.restoreBackend();
      navigate(m.vehicle ? '/home' : '/vehicles', { replace: true });
    } catch (error) { setNote(error instanceof BackendError && error.code === 'studio_auth' ? studioAuthHint :
      !m.expired && m.ha.historyIssue ? '记录核验未通过，请检查连接和车辆权限。' : '仍无法使用后端。请核对后端登录状态和本机授权。'); }
    finally { setBusy(false); }
  }
  async function renew() {
    if (request.current || busy || !pairedStudio) return;
    if (!validStudioToken(platformToken.trim())) { setNote(new BackendError('studio_token').message); return; }
    const controller = new AbortController();
    request.current = controller;
    setNote('');
    setBusy(true);
    try {
      await (recordsOnly ? sync.updateStudio : m.updateStudio)(platformToken, controller.signal);
      if (controller.signal.aborted) return;
      setPlatformToken('');
      setRenewing(false);
      m.setToast('魔搭令牌已更新，原配对已保留');
    } catch (error) {
      if (!controller.signal.aborted) setNote(error instanceof BackendError ? error.message : '无法更新魔搭令牌，请检查网络和本机安全存储。');
    } finally { request.current = undefined; setBusy(false); }
  }
  function openTokens() {
    if (Capacitor.isNativePlatform()) void Browser.open({ url: studioTokenPage }).catch(() => setNote('请在魔搭个人中心打开「访问令牌」。'));
    else window.open(studioTokenPage, '_blank', 'noopener,noreferrer');
  }
  const tokenInput = <>
    <div className="backend-field-label"><label htmlFor="studio-token">魔搭访问令牌</label>
      <button type="button" className="link" disabled={busy} onClick={openTokens}>去魔搭获取</button></div>
    <div className="field"><input id="studio-token" type="password" placeholder="粘贴 ms- 开头的令牌"
      autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} required maxLength={515}
      value={platformToken} disabled={busy} onChange={event => { setPlatformToken(event.target.value.trim()); setNote(''); }} /></div>
    <p className="small muted studio-help">选「仅读权限」即可。{recordsOnly ? '当前只同步记录，控车仍用手机账号。' :
      '完整连接仍可控车，具体以车辆授权为准。'}令牌可读取你的其他魔搭资源，只在自己的手机上使用。</p>
  </>;
  const tokenSettings = pairedStudio && (renewing ?
    <form className="ha-login-form studio-renew" onSubmit={event => { event.preventDefault(); void renew(); }}>
      {tokenInput}
      <button type="submit" className="btn accent sm" disabled={busy}>{busy ? '正在验证…' : '验证并更新令牌'}</button>
      <button type="button" className="btn ghost sm" disabled={busy} onClick={() => {
        setPlatformToken(''); setRenewing(false); setNote('');
      }}>取消</button>
    </form> : <button type="button" className="btn secondary sm" disabled={busy}
      onClick={() => { setNote(''); setRenewing(true); }}>更新魔搭令牌</button>);
  function manage(approved = false) {
    if (!current) return;
    if (current.lan && !approved) { setOpenAdmin(true); return; }
    setOpenAdmin(false);
    const target = (pairedStudio && studioManageUrl(current.url)) || current.url + (current.kind === 'ha' ? '/config/integrations/integration/leapmotor' : '/');
    if (Capacitor.isNativePlatform()) void Browser.open({ url: target }).catch(() => setNote('请在浏览器中打开后端管理页。'));
    else window.open(target, '_blank', 'noopener,noreferrer');
  }
  return <><AppBar title={connected ? '账号与连接' : '连接个人后端'} back={back} returnToOrigin />
    <div className="page no-nav ha-settings backend-settings">
      {canChoose && !review && <Section title="连接用途">
        <Seg label="连接用途" current={usage} disabled={busy} options={[[ 'records', '仅同步记录' ], [ 'full', '切换到后端' ]] as const}
          choose={next => { setUsage(next); setPlatformToken(''); setRenewing(false); setCode(''); setNote(''); }} />
        <p className="small muted">{recordsOnly ? '保留手机登录。车况、车控、蓝牙钥匙与签到继续使用手机直连，后端只提供历史记录。' :
          '由后端管理零跑登录、车况与车控。确认切换后，手机会退出零跑账号并暂停蓝牙钥匙。'}</p>
      </Section>}
      {recordsOnly && sync.issue && <Hint kind="warn" icon="alert">{sync.issue}</Hint>}
      {connected ? <>
        {!m.expired && m.ha.historyIssue && <Hint kind="warn" icon="alert">{m.ha.historyIssue} 可点「检查连接」重新核验。</Hint>}
        {m.expired && <Hint kind="warn" icon="alert">{m.backendIssue === 'studio_auth' ? studioAuthHint :
          m.backendIssue === 'ha_auth' ? 'Home Assistant 授权已失效。请重新授权后检查连接。' : m.backendIssue === 'upstream_auth' ? '请在个人后端重新登录零跑账号，然后检查连接。' :
          '本机授权已失效。请检查后端中的设备授权，或断开后重新配对。'}</Hint>}
        {current && <section className="card ha-connected">
          <div className="ha-server"><Icon name="server" size={23} /><div><h2>{current.kind === 'ha' ? 'Home Assistant' : '个人后端'}</h2>
            <span>{new URL(current.url).host}</span></div><span className={'pill ' + (m.expired || m.scenario === 'offline' ? 'pending' : 'green')}>
            {m.expired ? '需授权' : m.scenario === 'offline' ? '离线' : '已配对'}</span></div>
          <dl><div><dt>授权车辆</dt><dd>{m.vehicles.length} 辆</dd></div><div><dt>本车后端接收</dt><dd>{stamp(m.current.receivedAt)}</dd></div></dl>
          <RecordingStatus check={m.recorderCheck} />
          {m.vehicle?.backendAccess && <p className="small muted">
            {m.vehicle.backendAccess.media ? '已授权车图和媒体' : '未授权车图和媒体'} · {m.vehicle.backendAccess.bluetoothStatus ? '可查询蓝牙资格' : '未授权蓝牙资格查询'}
          </p>}
          <button className="btn accent sm" type="button" disabled={busy || m.ha.historyChecking} onClick={() => void restore()}>{m.ha.historyChecking ? '正在核验…' : busy ? '请稍候…' : '检查连接'}</button>
          {tokenSettings}
          {current.lan && <p className="small muted">局域网 HTTP · 应用内加密</p>}
          {current.kind === 'ha' && !current.lan && <Link className="btn secondary sm" to="/ha?pair=1">重新授权 Home Assistant</Link>}
          <button className="btn ghost sm" type="button" onClick={() => manage()}>打开后端管理页</button>
        </section>}
        <Section>
          {!m.expired && <Row icon="car" title="选择车辆" to="/vehicles" />}
          {!m.expired && m.vehicle && <Row icon="key" title="车辆授权" to="/vehicle-access" keepOrigin
            right={m.vehiclesError || m.cloudDiagnostics.listStatus === 'pending' ? '控车权限待核实' :
              m.canSee('control') ? '已授权控车' : '未授权控车'} />}
          {!m.expired && m.vehicle && <Row icon="route" title="记录同步" to="/records-source" />}
          <Row icon="file" title="故障诊断与导出" to="/states" />
        </Section>
        <button type="button" className="btn secondary" disabled={busy} onClick={() => setDisconnect(true)}>断开连接或切回手机直连</button>
        {disconnect && <Sheet title="断开这部手机？" close={busy ? undefined : () => setDisconnect(false)}>
          <p className="confirm-desc">断开不会删除本机记录，重新配对后会使用独立的存储空间。切换前可在「记录同步」生成本机迁移码。其他设备与后端采集不受影响。</p>
          <p className="small muted">用同一子账号在手机登录可能使后端下线。重新登录还可能清除旧设备的蓝牙钥匙记录。请先查看「蓝牙钥匙」里的本机记录。</p>
          {m.historyOwner && <Link className="btn secondary sm" to="/records-source">前往本机历史迁移</Link>}
          <SheetButtons danger disabled={busy} label="断开连接" cancel={() => setDisconnect(false)} action={() => void leave()} />
        </Sheet>}
      </> : pairedRecords && current ? <>
        <section className="card ha-connected">
          <div className="ha-server"><Icon name="server" size={23} /><div><h2>{current.kind === 'ha' ? 'Home Assistant' : '个人后端'}</h2>
            <span>{new URL(current.url).host}</span></div><span className="pill">只读</span></div>
          <dl><div><dt>当前车辆</dt><dd>{m.vehicle ? '••••' + m.vehicle.vin.slice(-4) : '尚未选车'}</dd></div>
            <div><dt>上次同步</dt><dd>{!m.usesHA ? '已暂停' : m.ha.lastSync ? stamp(m.ha.lastSync) : '尚未同步'}</dd></div></dl>
          <RecordingStatus check={m.recorderCheck} />
          <button className="btn secondary sm" type="button" disabled={busy || m.ha.historyChecking} onClick={() => void restore()}>{m.ha.historyChecking ? '正在核验…' : busy ? '请稍候…' : '检查连接'}</button>
          {tokenSettings}
          {current.lan && <p className="small muted">局域网 HTTP · 应用内加密</p>}
          {current.kind === 'ha' && !current.lan && <Link className="btn secondary sm" to={authorizeHA}>重新授权 Home Assistant</Link>}
          <button className="btn ghost sm" type="button" onClick={() => manage()}>打开后端管理页</button>
        </section>
        <Link className="btn accent" to="/records-source">记录与数据源</Link>
      </> : review ? <>
        <Section title="确认授权范围">
          <div className="ha-server"><Icon name="server" size={22} /><div><h2>{review.kind === 'ha' ? 'Home Assistant' : '个人后端'}</h2>
            <span>{new URL(review.url).host}</span></div></div>
          {review.lan && <p className="small muted">局域网 HTTP · 应用内加密</p>}
          {review.vehicles.map(car => <div className="backend-grants" key={car.id}>
            <b>{car.nickname || car.model} · ••••{car.vin.slice(-4)}</b>
            <p>{car.shared ? '共享车辆' : '绑定车辆'} · {recordsOnly ? '仅同步记录' : '可看车况 · ' + (car.grants?.control ? '可控车' : '无车控权限')} · {car.grants?.location ? '可定位' : '无定位'} · {car.grants?.mileage ? '可读里程' : '无里程授权'}</p>
            {car.recording && <p>后端记录 · {recordingLabel(car.recording)}</p>}
            {car.backendAccess && <p>{car.backendAccess.media ? '可读车图和媒体' : '未授权车图和媒体'} · {car.backendAccess.bluetoothStatus ? '可查询蓝牙资格' : '未授权蓝牙资格查询'}</p>}
          </div>)}
          {!review.vehicles.length && <p>未找到可用车辆，请在后端检查设备权限。</p>}
        </Section>
        {direct && <Hint kind="warn" icon="alert">切换后会清除手机上的零跑会话，停止本机直连采集并暂停直连蓝牙钥匙。切回直连时需重新登录、开通蓝牙钥匙并授权快捷操作。若要带走本机历史，请先取消配对，到「记录与数据源」生成迁移码。</Hint>}
        <p className="small muted">本机历史与设置会保留。配对不会自动开通蓝牙钥匙。车主和共享用户可到「车辆控制」里的「蓝牙钥匙」查看本机资格。</p>
        <button className="btn accent" type="button" disabled={busy || direct === undefined || !review.vehicles.length} onClick={() => void confirm()}>确认连接</button>
        <button className="btn ghost" type="button" disabled={busy} onClick={() => void cancel()}>取消配对</button>
      </> : <>
        <Section title="后端类型">
          <Seg label="后端类型" current={studio ? 'studio' : kind} disabled={busy}
            options={[[ 'studio', '魔搭' ], [ 'server', 'Docker' ], [ 'ha', 'Home Assistant' ]] as const}
            choose={next => { setKind(next === 'ha' ? 'ha' : 'server'); setUseStudio(next === 'studio');
              setPlatformToken(''); selectTransport('https'); }} />
          {kind === 'ha' && <div className="backend-transport">
            <Seg label="HA 连接方式" current={lan ? 'lan' : 'https'} disabled={busy}
              options={[[ 'https', 'HTTPS' ], [ 'lan', '局域网 HTTP' ]] as const} choose={selectTransport} />
          </div>}
          <p className="small muted">{studio ? '从创空间管理台复制配对链接，粘贴到下方地址栏，再填写魔搭令牌。' :
            kind === 'server' ? '在个人实例的设备管理页生成一次性配对码。' : lan ?
            '在 HA 的零跑汽车集成选项中开启 LeapMore，' + (recordsOnly ? '选择仅同步记录，' : '') +
              '生成局域网加密配对码。先复制长码，再提交保存，5 分钟内完成配对。' :
            '先完成 Home Assistant 授权，再在 LeapToHA 集成选项中生成 12 位配对码。'}</p>
        </Section>
        {lan && <Hint kind="warn" icon="alert">仅限可信家庭网络。App 会加密车辆请求和回复，HA 网页和网页上显示的配对码仍可能被窃听。</Hint>}
        <Section>
          {kind === 'ha' && !lan && !haUrl ? <Link className="btn accent" to={authorizeHA}>授权 Home Assistant</Link> :
            <form className="ha-login-form" onSubmit={event => { event.preventDefault(); void pair(); }}>
              {kind === 'server' || lan ? <><div className="backend-field-label">
                <label htmlFor="backend-address">{studio ? '创空间地址或配对链接' : lan ? 'HA 局域网地址' : '服务器地址'}</label>
                {lan && canProbeLan() && <button type="button" className="link" disabled={busy || !url.trim()}
                  onClick={() => void checkAddress()}>{checking ? '正在检查…' : '检查地址'}</button>}</div>
                <div className="field"><input id="backend-address" type="url" placeholder={studio ? 'https://…ms.show 或创空间主页' : lan ? 'http://192.168.1.10:8123' : 'https://…'}
                  autoComplete="off" autoCapitalize="none" autoCorrect="off" required
                  spellCheck={false} value={url} disabled={busy} onChange={event => {
                    const value = event.target.value.trim();
                    const invitation = !lan && parseInvitation(value);
                    if (invitation) prefill(invitation);
                    else if (validStudioToken(value)) { changeAddress(''); setNote('请把令牌粘贴到魔搭访问令牌栏。'); }
                    else if (/[?#@]/.test(value)) {
                      changeAddress('');
                      setNote('地址里可能含有登录信息，请改用创空间主页、服务器地址或完整的配对链接。');
                    }
                    else changeAddress(value);
                  }}
                  onPaste={e => { if (lan) return; const invitation = parseInvitation(e.clipboardData.getData('text').trim()); if (invitation) { e.preventDefault(); prefill(invitation); } }} /></div>
                {lan && reachable && <p role="status" className="backend-address-status">配对接口可达，尚未验证身份。检查不会消耗长码。</p>}
                {suggestedAddress && <div className="backend-port">
                  <span>当前使用端口 80。HA 通常使用 8123。</span>
                  <button type="button" className="link" disabled={busy} onClick={useHaPort}>补上 :8123</button>
                </div>}</> :
                <div className="ha-server"><Icon name="home" size={20} /><div><b>Home Assistant</b><br /><span>{haUrl}</span></div></div>}
              {studio && tokenInput}
              <div className="backend-field-label"><label htmlFor="backend-code">{lan ? '局域网加密配对码' : '一次性配对码'}</label>
                {lan && !!code && <span role="status" className={isLanInvitation(code) ? 'muted' : 'backend-code-invalid'}>
                  {isLanInvitation(code) ? '格式完整' : '请检查长码'}</span>}</div>
              <div className="field"><input ref={codeField} id="backend-code" type="password" placeholder={lan ? '粘贴以 lmi1. 开头的完整长码' : '配对码或授权链接'}
                autoComplete="off" autoCapitalize="none" autoCorrect="off" required
                value={code} disabled={busy} spellCheck={false} onPaste={event => {
                  if (!lan) return;
                  const next = pastedLanInvitation(event.clipboardData.getData('text'));
                  if (next) {
                    event.preventDefault();
                    setCode(next);
                    setNote('');
                  }
                }} onChange={event => {
                  setNote('');
                  const value = event.target.value.trim();
                  const invitation = !lan && parseInvitation(value);
                  if (invitation) prefill(invitation);
                  else setCode(lan ? (pastedLanInvitation(value) ?? value) : value);
                }} /></div>
              {recordsOnly && <p className="small muted">按当前车辆尾号 ••••{m.vehicle?.vin.slice(-4)} 对应的完整 VIN 匹配，连接后开启后端同步。{m.usesPhone ? '同时保留手机记录。' : ''}需要轨迹时，请在后端生成包含位置的记录专用配对码。</p>}
              {formNote && note && !confirmLan && <div role="alert" className="backend-pair-note"><Hint kind="err" icon="alert">{note}</Hint></div>}
              <button type="submit" className="btn accent" disabled={busy || sync.loading || recordsOnly && !m.canSee('mileage')}>
                {sending ? '验证中…' : recordsOnly ? '配对并同步记录' : '验证并查看车辆'}</button>
            </form>}
        </Section>
        <Hint icon="shield">{recordsOnly ? '请使用只读记录授权。手机与后端应使用不同零跑账号，共享同一车辆，避免互相挤下线。' :
          '仅连接你信任的后端。后端会处理已授权的车况、位置、操作密码与控制请求。无需在手机输入零跑账号或管理员密钥。'}</Hint>
        {kind === 'ha' && <>{!lan && haUrl && <Link className="btn ghost sm" to={authorizeHA}>重新授权 Home Assistant</Link>}
          {!sync.configured && <Link className="link" to="/ha">使用原有 HA 历史同步</Link>}</>}
      </>}
      {recordsOnly && sync.configured && <>
        <button type="button" className="btn secondary" disabled={busy} onClick={() => setDisconnect(true)}>断开记录后端</button>
        {disconnect && <Sheet title="断开记录后端？" close={busy ? undefined : () => setDisconnect(false)}>
          <p className="confirm-desc">手机直连和本机记录保留。旧后端记录将不再显示，请先在「记录与数据源」导出或生成本机迁移码。断开后可重新选择原有 HA 同步。</p>
          <SheetButtons danger disabled={busy} label="断开连接" cancel={() => setDisconnect(false)} action={() => void leave()} />
        </Sheet>}
      </>}
      {confirmLan && lan && !review && <Sheet title={busy ? '正在配对' : note ? '配对未完成' : '使用局域网 HTTP？'}
        close={busy ? undefined : () => setConfirmLan('')}>
        <p className="confirm-desc">请核对家中 HA 地址为 <bdi>{confirmLan}</bdi>，并确认手机和 HA 在同一可信网络。</p>
        {busy ? <p role="status">正在验证加密连接和车辆权限，请稍候…</p> : <>
          {note && <div role="alert"><Hint kind="err" icon="alert">{note}</Hint></div>}
          {suggestedAddress && <button type="button" className="btn secondary sm" onClick={useHaPort}>改用 {suggestedAddress}</button>}
          <p className="small muted">App 加密车辆数据和操作，也不会发送 HA 管理员令牌。HTTP 网页中的账号和配对码仍有泄露风险，请勿在公共网络使用。推荐优先使用 HTTPS。</p>
          <SheetButtons label={note ? replaceCode ? '换新长码' : '重新配对' : '确认并配对'} cancelLabel={note ? '返回修改' : '取消'}
            cancel={() => setConfirmLan('')} action={() => replaceCode && note ? newCode() : void pair(confirmLan)} />
        </>}
      </Sheet>}
      {openAdmin && current?.lan && <Sheet title="打开 HTTP 管理页？" close={() => setOpenAdmin(false)}>
        <p className="confirm-desc">即将访问 {current.url}。网页内容和登录信息不受 App 加密保护，请仅在可信家庭网络继续。</p>
        <SheetButtons label="继续打开" cancel={() => setOpenAdmin(false)} action={() => manage(true)} />
      </Sheet>}
      {note && !formNote && !confirmLan && <p className="small muted" role="status">{note}</p>}
    </div></>;
}
