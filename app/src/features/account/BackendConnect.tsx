import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Browser } from '@capacitor/browser';
import { Capacitor } from '@capacitor/core';
import { useModelContext } from '../context';
import { BackendError, pairBackend, requestBackend, type BackendConnection } from '../../data/ha/backend';
import { completeAddress, parseInvitation, pairingAddress, takeInvitation } from '../../data/backend/pairing';
import { canProbeLan, isLanInvitation, lanAddress, LanDiagnostic, pastedLanInvitation, probeLan } from '../../data/backend/lan';
import { backendVehicles } from '../../data/backend/protocol';
import { studioAddress, studioAuthHint, studioManageUrl, studioOrigin, studioTokenPage, validStudioToken } from '../../data/backend/studio';
import { Hint, Row, Section, Seg, Sheet, SheetButtons } from '../../ui/components';
import { ChildPageLink, useReturnToParent } from '../../ui/pageNavigation';
import { SettingsPage } from '../settings/SettingsPage';
import { Icon } from '../../ui/Icon';
import { hasCloudSession } from './session';
import { recordingLabel } from '../records/BackendRecording';
import { ConnectionDetails } from './ConnectionDetails';

async function revokePending(connection: BackendConnection) {
  await requestBackend(connection, 'devices/revoke', { device_id: connection.deviceId });
}

export function BackendConnect() {
  const m = useModelContext();
  const navigate = useNavigate();
  const { key, state } = useLocation();
  const returnToSync = useReturnToParent('/records-source');
  const [params, setParams] = useSearchParams();
  const usage = params.get('use') === 'full' ? 'full' : 'records';
  const host = params.get('kind');
  const kind = host === 'server' || host === 'studio' ? 'server' : 'ha';
  const [platformToken, setPlatformToken] = useState('');
  const [renewing, setRenewing] = useState(false);
  const [confirmLan, setConfirmLan] = useState('');
  const [openAdmin, setOpenAdmin] = useState(false);
  const lan = kind === 'ha' && params.get('transport') === 'lan';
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
  const enteredAddress = completeAddress(url, lan ? 'http' : 'https');
  const address = kind === 'ha' && !lan ? haUrl : enteredAddress;
  const studio = kind === 'server' && (host === 'studio' || !!studioAddress(enteredAddress));
  const pairedStudio = current?.kind === 'server' && studioOrigin(current.url);
  const formNote = (lan || studio) && !connected && !pairedRecords && !review;
  // An IP entered without a port still means port 80. Offer HA's usual
  // direct port as an explicit edit, never follow a redirect or auto-retry.
  let suggestedAddress = '';
  if (lan && enteredAddress) {
    try {
      const parsed = new URL(lanAddress(enteredAddress));
      if (!parsed.port) suggestedAddress = parsed.origin + ':8123';
    } catch { /* The form validates incomplete input on submit. */ }
  }
  function changeAddress(value: string) {
    if (studioAddress(completeAddress(value, lan ? 'http' : 'https')) !== studioAddress(enteredAddress)) setPlatformToken('');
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
      await probeLan(enteredAddress);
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
  // Preserve the connection choices across the HA authorization page while
  // keeping addresses, invitations and credentials out of navigation history.
  function selectOptions(host: 'server' | 'studio' | 'ha', local: boolean, use = usage) {
    const choices = new URLSearchParams({ kind: host });
    if (canChoose || params.has('use')) choices.set('use', use);
    if (host === 'ha' && local) choices.set('transport', 'lan');
    setParams(choices, { replace: true, state, preventScrollReset: true });
  }
  function selectTransport(next: 'https' | 'lan', host: 'server' | 'studio' | 'ha' = 'ha') {
    selectOptions(host, next === 'lan');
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
    if (studioAddress(invitation.url) !== studioAddress(enteredAddress)) setPlatformToken('');
    selectOptions(invitation.kind === 'server' && studioAddress(invitation.url) ? 'studio' : invitation.kind, false);
    setConfirmLan('');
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
  function showRecordSettings() {
    if (state?.pageOrigin?.path === '/records-source') returnToSync();
    else navigate('/records-source', { replace: true });
  }
  async function pair(approvedAddress?: string) {
    if (request.current) return;
    if (!address) { setNote('请填写服务器地址。'); return; }
    if (sync.loading) { setNote('正在读取本机连接信息，请稍后重试。'); return; }
    let server: string;
    if (lan && /^https:/i.test(address)) { setNote('当前选择了 HTTP。请核对地址，或切换到 HTTPS 授权。'); return; }
    if (studio && !studioAddress(address)) { setNote(new BackendError('studio_address').message); return; }
    if (studio && !validStudioToken(platformToken.trim())) { setNote(new BackendError('studio_token').message); return; }
    try { server = studio ? studioAddress(address)! : lan ? lanAddress(address) : pairingAddress(address); }
    catch { setNote(lan ? new BackendError('lan_address').message :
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
        showRecordSettings();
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
        showRecordSettings();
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
    </form> : <Row list icon="key" title="更新魔搭令牌" disabled={busy}
      onClick={() => { setNote(''); setRenewing(true); }} />);
  function manage(approved = false) {
    if (!current) return;
    if (current.lan && !approved) { setOpenAdmin(true); return; }
    setOpenAdmin(false);
    const target = (pairedStudio && studioManageUrl(current.url)) || current.url + (current.kind === 'ha' ? '/config/integrations/integration/leapmotor' : '/');
    if (Capacitor.isNativePlatform()) void Browser.open({ url: target }).catch(() => setNote('请在浏览器中打开后端管理台。'));
    else window.open(target, '_blank', 'noopener,noreferrer');
  }
  return <SettingsPage title={connected ? '账号与连接' : pairedRecords ? '记录后端' : '连接个人后端'}
    back={back} className="ha-settings backend-settings">
      {canChoose && !review && <Section title="连接用途">
        <Seg label="连接用途" current={usage} disabled={busy} options={[[ 'records', '仅同步记录' ], [ 'full', '切换到后端' ]] as const}
          choose={next => { selectOptions(studio ? 'studio' : kind, lan, next); setPlatformToken(''); setRenewing(false); setCode(''); setNote(''); }} />
        <p className="small muted">{recordsOnly ? '保留手机登录。车况、车控、蓝牙钥匙与签到继续使用手机直连，后端只提供历史记录。' :
          '由后端管理零跑登录、车况与车控。确认切换后，手机会退出零跑账号并暂停蓝牙钥匙。'}</p>
      </Section>}
      {recordsOnly && !pairedRecords && sync.issue && <Hint kind="warn" icon="alert">{sync.issue}</Hint>}
      {connected || pairedRecords ? <>
        {current ? <ConnectionDetails connection={current} recordsOnly={recordsOnly} note={note}
          busy={busy} check={() => void restore()} manage={() => manage()} tokenSettings={tokenSettings} /> :
          <Hint kind="warn">本机连接信息不可用，请重新配对。</Hint>}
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
        {direct && <Hint kind="warn" icon="alert">切换后会清除手机上的零跑会话，停止本机直连采集并暂停直连蓝牙钥匙。切回直连时需重新登录、开通蓝牙钥匙并授权快捷操作。</Hint>}
        <p className="small muted">同一 VIN 的本机历史和手填电费将自动合并，轨迹和充电地点需当前账号有定位权限。配对不会自动开通蓝牙钥匙。车主和共享用户可到「车辆控制」里的「蓝牙钥匙」查看本机资格。</p>
        <button className="btn accent" type="button" disabled={busy || direct === undefined || !review.vehicles.length} onClick={() => void confirm()}>确认连接</button>
        <button className="btn ghost" type="button" disabled={busy} onClick={() => void cancel()}>取消配对</button>
      </> : <>
        <Section title="后端类型">
          <Seg label="后端类型" current={studio ? 'studio' : kind} disabled={busy}
            options={[[ 'ha', 'Home Assistant' ], [ 'server', 'Docker' ], [ 'studio', '魔搭' ]] as const}
            choose={next => { setPlatformToken(''); selectTransport('https', next); }} />
          {kind === 'ha' && <div className="backend-transport">
            <Seg label="HA 连接方式" current={lan ? 'lan' : 'https'} disabled={busy}
              options={[[ 'https', 'HTTPS' ], [ 'lan', '局域网 HTTP' ]] as const} choose={selectTransport} />
          </div>}
          <p className="small muted">{studio ? '先粘贴配对链接，再填写魔搭访问令牌。最后检查一次性配对码，已自动填好就不用再填。' :
            kind === 'server' ? '在后端管理台的「配对新手机」生成一次性配对码。' : lan ?
            '在 HA 的零跑汽车集成选项中开启 LeapMore，' + (recordsOnly ? '选择仅同步记录，' : '') +
              '生成局域网加密配对码。先复制长码，再提交保存，5 分钟内完成配对。' :
            '先完成 Home Assistant 授权，再在 LeapToHA 集成选项中生成 12 位配对码。'}</p>
        </Section>
        {lan && <Hint kind="warn" icon="alert">仅连接可信的 HA。支持虚拟组网。App 加密车辆请求和回复，HTTP 网页中的登录信息和配对码仍可能被窃听。</Hint>}
        <Section>
          {kind === 'ha' && !lan && !haUrl ? <ChildPageLink className="btn accent" to={authorizeHA}>授权 Home Assistant</ChildPageLink> :
            <form className="ha-login-form" onSubmit={event => { event.preventDefault(); void pair(); }}>
              {kind === 'server' || lan ? <><div className="backend-field-label">
                <label htmlFor="backend-address">{studio ? '创空间地址或配对链接' : lan ? 'HA 直连地址' : '服务器地址'}</label>
                {lan && canProbeLan() && <button type="button" className="link" disabled={busy || !url.trim()}
                  onClick={() => void checkAddress()}>{checking ? '正在检查…' : '检查地址'}</button>}</div>
                <div className="field server-address">
                  {(!url || enteredAddress !== url) && <span aria-hidden="true">{lan ? 'http://' : 'https://'}</span>}
                  <input id="backend-address" type="text" inputMode="url"
                  onBlur={() => { if (url !== enteredAddress) setUrl(enteredAddress); }} placeholder={studio ? '…ms.show 或创空间主页' : lan ? '192.168.1.10:8123' : 'example.com'}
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
        {kind === 'ha' && !lan && haUrl &&
          <ChildPageLink className="btn ghost sm" to={authorizeHA}>重新授权 Home Assistant</ChildPageLink>}
        {m.mode === 'ha' && !sync.configured &&
          <ChildPageLink className="link" to="/ha">使用原有 HA 历史同步（只读）</ChildPageLink>}
      </>}
      {(connected || recordsOnly && sync.configured) && <>
        <button type="button" className="logout-action" disabled={busy} onClick={() => setDisconnect(true)}>
          {recordsOnly ? '断开记录后端' : '断开这部手机'}</button>
        {disconnect && <Sheet title={recordsOnly ? '断开记录后端？' : '断开这部手机？'}
          close={busy ? undefined : () => setDisconnect(false)}>
          {recordsOnly ? <p className="confirm-desc">手机直连和已保存在本机的同车历史会保留。断开后可重新选择原有 HA 同步。</p> : <>
            <p className="confirm-desc">断开后需要重新登录或配对。本机记录会保留，同一车辆重新获得里程授权后会自动合并历史。其他设备与后端采集不受影响。</p>
            <p className="small muted">在手机上登录同一子账号可能使后端下线，也可能清除旧设备的蓝牙钥匙记录。请先在「蓝牙钥匙」核对本机记录。</p>
          </>}
          {m.historyOwner && !busy && <ChildPageLink className="btn secondary sm" to="/data-management?open=transfer">
            前往合并本机历史</ChildPageLink>}
          <SheetButtons danger disabled={busy} label="断开连接" cancel={() => setDisconnect(false)} action={() => void leave()} />
        </Sheet>}
      </>}
      {confirmLan && lan && !review && <Sheet title={busy ? '正在配对' : note ? '配对未完成' : '使用局域网 HTTP？'}
        close={busy ? undefined : () => setConfirmLan('')}>
        <p className="confirm-desc">请核对 HA 直连地址 <bdi>{confirmLan}</bdi>，并确认你信任该服务器和网络。</p>
        {busy ? <p role="status">正在验证加密连接和车辆权限，请稍候…</p> : <>
          {note && <div role="alert"><Hint kind="err" icon="alert">{note}</Hint></div>}
          {suggestedAddress && <button type="button" className="btn secondary sm" onClick={useHaPort}>改用 {suggestedAddress}</button>}
          <p className="small muted">App 加密车辆数据和操作，也不会发送 HA 管理员令牌。HTTP 网页中的账号和配对码仍有泄露风险，请勿在公共网络使用。推荐优先使用 HTTPS。</p>
          <SheetButtons label={note ? replaceCode ? '换新长码' : '重新配对' : '确认并配对'} cancelLabel={note ? '返回修改' : '取消'}
            cancel={() => setConfirmLan('')} action={() => replaceCode && note ? newCode() : void pair(confirmLan)} />
        </>}
      </Sheet>}
      {openAdmin && current?.lan && <Sheet title="打开 HTTP 管理页？" close={() => setOpenAdmin(false)}>
        <p className="confirm-desc">即将访问 {current.url}。网页内容和登录信息不受 App 加密保护，请仅在可信网络继续。</p>
        <SheetButtons label="继续打开" cancel={() => setOpenAdmin(false)} action={() => manage(true)} />
      </Sheet>}
      {note && !formNote && !confirmLan && !(current && (connected || pairedRecords)) &&
        <p className="small muted" role="status">{note}</p>}
    </SettingsPage>;
}
