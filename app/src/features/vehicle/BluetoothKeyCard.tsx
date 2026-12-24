import { useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Capacitor } from '@capacitor/core';
import { useSetting } from '../../data/preferences';
import { Hint, Row, Section, Seg, Sheet, Switch } from '../../ui/components';
import { useModelContext } from '../context';
import { waitForKeyStep, type KeyOffer, type KeyPurpose } from './keyAuthorization';
import { backendBluetoothIssue, keyRequestPurpose, localKeyMessage, phoneRadioMessage, recoveryHelp, requestHelp } from './backendBluetooth';
import { nativeSettings } from '../../platform/settings';
import { pausedKeyStatus, type SavedKeyStatus } from '../../platform/secure';
import { shareExpired } from '../../data/backend/protocol';
import { BluetoothKeyWarning } from './BluetoothKeyWarning';
import { keyStages, type KeyCandidate } from './keyConnection';
import type { KeyMode, KeySettings, VehicleBluetooth } from './vehicleBluetooth';

const zones = [['default', '默认'], ['near', '近'], ['far', '远']] as const;
const initial: { enabled?: boolean; settings: KeySettings } = {
  settings: { autoUnlock: true, autoLock: true, zone: 'default' },
};
const methods = [
  { label: '自动解锁和闭锁', autoUnlock: true, autoLock: true },
  { label: '仅自动解锁', autoUnlock: true, autoLock: false },
  { label: '仅自动闭锁', autoUnlock: false, autoLock: true },
  { label: '关闭自动解闭锁', autoUnlock: false, autoLock: false },
] as const;

function OfficialKeyShortcut() {
  const [opening, setOpening] = useState(false);
  const [failed, setFailed] = useState(false);
  if (Capacitor.getPlatform() !== 'android' || !Capacitor.isPluginAvailable('LeapSettings')) return null;
  async function open() {
    if (opening) return;
    setOpening(true);
    setFailed(false);
    try { await nativeSettings.openLeapmotorApp(); }
    catch { setFailed(true); }
    finally { setOpening(false); }
  }
  return <div className="official-key-shortcut">
    <button type="button" className="btn secondary sm" disabled={opening} onClick={() => void open()}>
      {opening ? '打开中…' : '打开零跑 App'}</button>
    <p className="control-help">{failed ? <span role="alert">无法打开零跑 App，请在手机上确认已安装并手动打开。</span> :
      '零跑 App 单独保管它的钥匙。打开时不会传递账号、车辆或钥匙信息。'}</p>
  </div>;
}

// Mounted only after an explicit tap. Do not scan, start the BLE driver,
// request runtime permissions, or pass vehicle or account data to settings.
function PhoneRadioReport({ record, detail, close }: { record: SavedKeyStatus; detail: string; close: () => void }) {
  const radio = useQuery({
    queryKey: ['backend', 'phone-radio-check'], retry: false, networkMode: 'always', gcTime: 0,
    refetchOnWindowFocus: false, refetchOnReconnect: false,
    queryFn: ({ signal }) => waitForKeyStep(signal, Date.now() + 12_000,
      () => nativeSettings.checkBluetooth({ request: false })),
  });
  return <Sheet title="本机蓝牙检查" close={close} showClose>
    <div className="key-radio-report">
      <Row icon="bluetooth" title="手机蓝牙" sub={<span role="status">{radio.isFetching ? '正在检查…' :
        phoneRadioMessage(radio.isError ? undefined : radio.data)}</span>} />
      <Row icon="key" title={record === 'paused' ? '原钥匙续用前' : record === 'none' ? '首次开通前' : '本机钥匙'} sub={localKeyMessage[record]} />
      <Row icon="alert" title="后端授权" sub={detail} />
      <p className="control-help">这里只检查手机状态，不申请权限、签发钥匙或扫描车辆。获取钥匙无需靠近车辆。</p>
      <button type="button" className="btn secondary sm" disabled={radio.isFetching}
        onClick={() => void radio.refetch()}>重新检查手机蓝牙</button>
    </div>
  </Sheet>;
}

function BackendBluetoothCard(props: KeyCardProps) {
  const [checkPhone, showPhone] = useState(false);
  const { bluetooth } = props;
  const m = useModelContext();
  const vehicle = m.vehicle;
  const pairingBackend = ['ios', 'android'].includes(Capacitor.getPlatform()) ? m.backendInfo?.kind : undefined;
  const inspect = ['ios', 'android'].includes(Capacitor.getPlatform()) && !m.expired &&
    !!m.vehicleId && vehicle?.id === m.vehicleId && !!vehicle.vin && vehicle.backendAccess?.historyOnly === false && !shareExpired(vehicle);
  const local = useQuery({
    queryKey: ['backend', 'key-record', m.profileScope, m.vehicleId, vehicle?.vin, vehicle?.shared, vehicle?.boundOwner, vehicle?.shareExpiresAt,
      bluetooth.keyConfig?.paused, bluetooth.keyConfig?.enabled],
    queryFn: () => pausedKeyStatus(m.profileScope, m.vehicleId),
    enabled: inspect && !bluetooth.keyConfig?.enabled, retry: false, networkMode: 'always', gcTime: 0, staleTime: 0,
  });
  const status = useQuery({
    queryKey: ['backend', 'bluetooth', m.profileScope, m.vehicleId, vehicle?.vin, vehicle?.shared,
      vehicle?.boundOwner, vehicle?.shareExpiresAt, vehicle?.commandRights, vehicle?.backendAccess?.bluetoothStatus,
      vehicle?.backendAccess?.historyOnly, vehicle?.grants?.control, vehicle?.carType, vehicle?.backendAccess?.keyRecovery, bluetooth.delegated, pairingBackend],
    queryFn: ({ signal }) => backendBluetoothIssue(m.backendClient, vehicle, m.vehicleId, signal, bluetooth.delegated, pairingBackend),
    enabled: !m.expired && !(bluetooth.delegated && bluetooth.keyConfig?.enabled), retry: false, networkMode: 'always', gcTime: 0,
  });
  function recheck() {
    bluetooth.recheckKey();
    if (inspect) void local.refetch();
    void status.refetch();
  }
  const offer = !status.isError && !local.isError && typeof status.data === 'object' ? status.data : undefined;
  const paused = bluetooth.keyConfig?.paused === true;
  const matchesRecord = paused ? local.data === 'paused' : local.data === 'none';
  const purpose = keyRequestPurpose(offer, local.data, bluetooth.keyConfig);
  if (bluetooth.leaseLost) return <Section className="bluetooth-key-card" title="蓝牙钥匙">
    <Hint kind="warn" icon="alert"><span role="status">原蓝牙授权已失效，请在后端核对本机授权。不会自动重新开通。</span></Hint>
  </Section>;
  if (bluetooth.delegated && inspect && bluetooth.keyConfig && (
    bluetooth.keyConfig.enabled && !paused ||
    purpose && !local.isFetching && !status.isFetching
  )) return <PhoneBluetoothCard {...props} offer={offer} purpose={purpose} recheck={recheck} />;
  const detail = m.backendIssue === 'ha_auth' ? '请在本机检查 Home Assistant 授权，再检查蓝牙钥匙。'
    : m.backendIssue === 'studio_auth' ? '请先更新魔搭令牌，无需重新开通钥匙。'
    : m.backendIssue === 'upstream_auth' ? '请在后端重新授权零跑账号，再检查蓝牙钥匙。'
    : m.expired ? '本机的后端授权已失效，请重新配对。'
    : status.isFetching || (offer && local.isFetching) ? '正在检查本机授权…'
    : typeof status.data === 'string' ? status.data
    : local.data === 'pending' ? '已保留原钥匙，请先核对原账号和授权。'
    : !offer || !bluetooth.keyConfig || !matchesRecord ? '暂时无法核实本机授权。'
    : offer.paired && !paused && !offer.enroll ? '本机未找到钥匙。请升级个人后端后重新检查，即可申请恢复。'
    : paused ? '当前授权不允许续用这把钥匙，原记录将继续保留。' : '当前授权不允许为本机开通新钥匙。';
  return <Section className="bluetooth-key-card" title={<>蓝牙钥匙
    <Switch checked={false} disabled label="蓝牙钥匙" action={() => {}} /></>}>
    <Row icon="bluetooth" title="本机钥匙" sub={m.name} right={!m.expired && <button type="button" className="link"
      disabled={status.isFetching || local.isFetching} onClick={recheck}>重新检查</button>} />
    {inspect && <p className="backend-key-record" aria-live="polite">{local.isFetching ? '正在检查本机记录…' :
      localKeyMessage[local.data ?? 'unknown']}</p>}
    <Hint kind="warn" icon="alert"><span role="status">{detail}</span></Hint>
    {inspect && Capacitor.isPluginAvailable('LeapSettings') ?
      <button className="link key-radio-open" type="button" disabled={local.isFetching || status.isFetching}
        onClick={() => showPhone(true)}>检查手机蓝牙</button> :
      <p className="control-help">配对和查询资格都不会自动开通钥匙。</p>}
    {checkPhone && inspect && <PhoneRadioReport key={props.scope} record={local.data ?? 'unknown'} detail={detail}
      close={() => showPhone(false)} />}
    <OfficialKeyShortcut />
  </Section>;
}

type KeyCardProps = { bluetooth: VehicleBluetooth; scope: string; compact?: boolean };

function deviceDetails(device: KeyCandidate) {
  return [device.id.slice(-6), device.signal != null && device.signal >= -127 && device.signal <= 0 && device.signal + ' dBm',
    device.minor != null && '协议 v' + device.minor].filter(Boolean).join(' · ');
}

function ConnectionProgress({ bluetooth }: { bluetooth: VehicleBluetooth }) {
  const { candidates, selected, stage = 'starting' } = bluetooth.pairing;
  const [title, detail] = keyStages[stage];
  if (candidates.length) return <div className="key-candidates">
    <p className="control-help">请核对设备再选择。信号强度仅供参考。</p>
    {candidates.map(candidate => <Row key={candidate.id} icon="bluetooth" title={candidate.name} sub={deviceDetails(candidate)}
      onClick={() => bluetooth.selectKeyDevice(candidate)} />)}
  </div>;
  return <div className="key-progress" role="status" aria-live="polite" aria-atomic="true">
    {selected && <Row icon="bluetooth" title={selected.name} sub={deviceDetails(selected)} />}
    <strong>{title}…</strong>
    <p className="control-help">{detail}</p>
  </div>;
}
export function BluetoothKeyCard(props: KeyCardProps) {
  return props.bluetooth.backend ? <BackendBluetoothCard {...props} /> : <PhoneBluetoothCard {...props} />;
}

function PhoneBluetoothCard({ bluetooth, scope, compact, offer, purpose, recheck }: KeyCardProps & { offer?: KeyOffer; purpose?: KeyPurpose; recheck?: () => void }) {
  const [sheet, show] = useState<'method' | 'zone' | 'pair' | 'disable' | 'remove'>();
  const [choice, choose] = useState<KeyMode>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const methodGroup = useId();
  const storageKey = (bluetooth.demo ? 'demo-bluetooth-key:' : 'bluetooth-key:') + scope;
  const [preference, setPreference] = useSetting(storageKey, initial);
  const platform = Capacitor.getPlatform();
  const android = platform === 'android';
  const ios = platform === 'ios';
  const diagnosticAvailable = (android || platform === 'ios') && Capacitor.isPluginAvailable('LeapSettings');
  const canConfigure = bluetooth.demo || bluetooth.keyLive;
  const model = useModelContext();
  const config = bluetooth.keyConfig;
  const loading = bluetooth.keyLive && config === null;
  const enabled = canConfigure && (bluetooth.demo ? preference.enabled ?? true : config?.enabled === true);
  const pending = enabled && config?.pending === true && !bluetooth.keySession;
  const paused = config?.paused === true;
  const recovery = purpose === 'enroll' && offer?.recovery;
  const request = recovery ? recoveryHelp(recovery.stage) : purpose ? requestHelp[purpose] : undefined;
  const sheetClass = bluetooth.delegated ? 'key-authorization' : undefined;
  // A saved key can connect and configure the car without another cloud enrollment.
  const needsAuthorization = !enabled;
  const methodLabel = request?.action ?? (!needsAuthorization ? '应用到车辆' :
    paused ? '重新开通蓝牙钥匙' : '开通蓝牙钥匙');
  const progressLabel = request?.wait ?? (needsAuthorization ? '正在同步钥匙…' : '正在等待车辆确认…');
  const firstDiscovery = pending && config?.firstDiscovery === true;
  const { candidates, stage } = bluetooth.pairing;
  const needsSettings = ios && enabled && config?.configurationPending === true;
  const settings = config?.enabled || config?.paused
    ? { autoUnlock: config.autoUnlock === true, autoLock: config.autoLock === true, zone: config.zone ?? preference.settings.zone }
    : purpose === 'enroll' && offer?.paired ? { ...preference.settings, autoLock: false, autoUnlock: false }
    : preference.settings;
  const selected = !bluetooth.demo && choice ? choice : settings;
  const method = methods.find(option => option.autoUnlock === settings.autoUnlock && option.autoLock === settings.autoLock);
  const operation = settings.autoUnlock ? '自动解锁' : '自动闭锁';
  const automatic = settings.autoUnlock || settings.autoLock;
  const verifyDisable = !paused && !pending && (automatic || needsSettings);
  const zoneLabel = zones.find(([value]) => value === settings.zone)?.[1];
  const zonePending = enabled && config?.zonePending === true;

  function updateSettings(changes: Partial<KeySettings>) {
    setPreference(previous => ({ ...previous, settings: { ...previous.settings, ...changes } }));
  }

  function editMethod() {
    setNotice('');
    choose(settings);
    show('method');
  }

  async function saveZone(zone: KeySettings['zone']) {
    if (busy || zone === settings.zone) return;
    setBusy(true);
    setNotice('');
    try {
      if (bluetooth.keyLive && (!bluetooth.delegated || enabled)) await bluetooth.setKeyZone(zone);
      updateSettings({ zone });
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '无法保存感应区设置。');
    } finally { setBusy(false); }
  }

  async function apply(mode: KeyMode, enroll = false, rescan = false) {
    if (busy) return;
    setBusy(true);
    setNotice('');
    try {
      if (enroll) await bluetooth.enrollKey({ ...mode, zone: settings.zone }, offer);
      else await bluetooth.connectKey(mode, rescan);
      updateSettings({ autoUnlock: mode.autoUnlock, autoLock: mode.autoLock });
      show(undefined);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : enroll ? '无法开通蓝牙钥匙。' : '车辆未确认解闭锁方式。');
    } finally { setBusy(false); }
  }

  function startConnection(rescan = false) {
    if (busy) return;
    show('pair');
    void apply(settings, false, rescan);
  }

  async function disable() {
    if (busy) return;
    setBusy(true);
    let carConfirmed = !verifyDisable;
    try {
      if (sheet !== 'remove' && verifyDisable && bluetooth.keySession) {
        try { carConfirmed = await bluetooth.connectKey({ autoUnlock: false, autoLock: false }) === true; }
        catch { /* Remove this phone's key even when the vehicle cannot be reached. */ }
      }
      await bluetooth.disableKey(sheet === 'remove');
      show(undefined);
      const local = sheet === 'remove' ? '已删除本机钥匙。' : bluetooth.delegated ? '已暂停本机钥匙并保留记录。' :
        paused ? '已移除本机直连钥匙，未变更车端设置。' : carConfirmed ? '' : '已停用本机蓝牙钥匙。';
      setNotice(sheet === 'remove' || carConfirmed ? local : local + '车辆未确认关闭自动解闭锁，请核实车门状态。');
    } catch (error) { setNotice(error instanceof Error ? error.message : '无法停用本机蓝牙钥匙。'); }
    finally { setBusy(false); }
  }

  function toggle() {
    if (bluetooth.demo) setPreference(previous => ({ ...previous, enabled: !enabled }));
    else if (enabled) { setNotice(''); show('disable'); }
    else editMethod();
  }

  function close() {
    if (busy) return;
    setNotice('');
    show(undefined);
  }

  const toggleKey = <Switch checked={enabled} disabled={!canConfigure || busy || loading} label="蓝牙钥匙" action={toggle} />;
  if (compact && bluetooth.demo) return <div className="demo-key-options">
    <div>蓝牙钥匙{toggleKey}</div>
    <fieldset disabled={!enabled}><legend>解闭锁方式</legend>
      <div className="seg" role="group" aria-label="解闭锁方式">
        {methods.map(({ autoUnlock, autoLock, label }) =>
          <button type="button" key={label} aria-pressed={method?.label === label}
            onClick={() => updateSettings({ autoUnlock, autoLock })}>{label}</button>)}
      </div>
    </fieldset>
    <fieldset><legend>感应区设置</legend>
      <Seg label="感应区" options={zones} current={settings.zone} choose={zone => updateSettings({ zone })} />
    </fieldset>
  </div>;
  return <Section className="bluetooth-key-card" title={<>蓝牙钥匙{toggleKey}</>}>
    {pending ? <p className="backend-key-record" role="status">
      本机已保存钥匙，车辆蓝牙未连接。{firstDiscovery ? '首次使用时，请在车旁选择本车蓝牙。' :
        '使用时靠近车辆即可，无需进入车内。'}
    </p> : bluetooth.delegated && <p className="backend-key-record" role="status">{request?.status ??
      (bluetooth.keySession ? '本机已通过车辆蓝牙认证。' : '已保留本机钥匙，等待连接车辆。')}</p>}
    {recovery && !enabled && <Row icon="key" title={recovery.stage === 'transfer' ? '换机申请' : '重新同步钥匙'}
      disabled={busy || loading} onClick={editMethod} />}
    {bluetooth.delegated && enabled && config?.validUntil &&
      <p className="control-help">本机授权至 {new Date(config.validUntil).toLocaleString('zh-CN', {
        month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
      })}。可连到后端时会尝试续期。过期后可在原机续用。</p>}
    {needsSettings && <Hint kind="warn" icon="alert"><span role="status">
      {bluetooth.keySession ? '钥匙已认证。' : '已保留本机钥匙。'}
      {bluetooth.configurationIssue === 'rejected' ? '车辆拒绝了自动解闭锁设置。' : '自动解闭锁设置尚未得到车辆确认。'}
      请核实车门状态，重新同步前不要依赖自动解闭锁。
    </span></Hint>}
    {needsSettings && <Row icon="bluetooth" title="重新同步设置" disabled={busy} onClick={() => startConnection()} />}
    {(bluetooth.delegated || ios || pending) && enabled && !firstDiscovery && !bluetooth.keySession && !needsSettings &&
      <Row icon="bluetooth" title="连接本车蓝牙" disabled={busy} onClick={() => startConnection()} />}
    {paused && !bluetooth.delegated && <>
      <Hint>已暂停本机直连钥匙。可联网重新开通。</Hint>
      <Row icon="key" title="移除已暂停的钥匙" disabled={busy} onClick={() => show('disable')} />
    </>}
    {firstDiscovery && <Row icon="bluetooth" title="手动选择本车蓝牙" disabled={busy} onClick={() => startConnection(ios)} />}
    {ios && enabled && !firstDiscovery && !bluetooth.keySession && <button type="button" className="link key-rescan"
      disabled={busy} onClick={() => startConnection(true)}>重新扫描附近设备</button>}
    {enabled && diagnosticAvailable && <BluetoothKeyWarning android={android} operation={automatic ? operation : '蓝牙钥匙'}
      waitingForRuntime={!bluetooth.demo && !needsSettings && (automatic || pending) && config?.running === false} />}
    <Row icon="key" title="解闭锁方式" label="解闭锁方式" right={canConfigure ? method?.label : undefined}
      sub={needsSettings ? '待车辆确认' : undefined} disabled={!canConfigure || busy || loading || (bluetooth.demo && !enabled)} onClick={editMethod} />
    <Row icon="signal" title="感应区设置" label="感应区设置" right={zonePending ? zoneLabel + ' · 待生效' : zoneLabel}
      disabled={busy || paused} onClick={() => { setNotice(''); show('zone'); }} />
    {notice && !sheet && <Hint kind="warn" icon="alert"><span role="status">{notice}</span></Hint>}
    {!canConfigure && bluetooth.shared && bluetooth.keyIssue && <Hint kind="warn" icon="alert">{bluetooth.keyIssue}</Hint>}
    {sheet === 'disable' && <Sheet title={bluetooth.delegated ? '暂停本机蓝牙钥匙？' : '关闭蓝牙钥匙'} className={sheetClass} close={close} showClose>
      <p className="control-help">{bluetooth.delegated ? '本机将停止连接并保留钥匙记录。以后可以用同一部手机续用。暂停不会撤销车端授权。' :
        pending ? '将移除本机已保存的钥匙，并停止等待车辆连接。' :
        bluetooth.keySession && verifyDisable ? '将尝试关闭自动解闭锁，并移除本机钥匙。' : '将移除本机的蓝牙钥匙。'}</p>
      {needsSettings && <Hint kind="warn" icon="alert">车辆还未确认自动解闭锁设置，请手动核对车门状态。</Hint>}
      {busy && ios && stage && <ConnectionProgress bluetooth={bluetooth} />}
      <button type="button" className="btn accent" disabled={busy} onClick={() => void disable()}>
        {bluetooth.delegated ? busy ? '正在暂停…' : '暂停本机钥匙' : busy ? '正在关闭…' : '关闭蓝牙钥匙'}
      </button>
      {bluetooth.delegated && enabled && model.vehicle?.backendAccess?.keyRecovery === 'manual-v1' &&
        <button type="button" className="btn secondary" disabled={busy} onClick={() => { setNotice(''); show('remove'); }}>删除本机钥匙…</button>}
      {notice && <p className="control-help" role="status">{notice}</p>}
    </Sheet>}
    {sheet === 'remove' && <Sheet title="删除这部手机上的钥匙？" close={close} showClose={!busy}>
      <p className="control-help">删除后本机将无法使用这把钥匙。重新获取钥匙需要联网。配对和行程记录将保留。</p>
      <Hint kind="warn" icon="alert">删除不会撤销其他设备的权限。请先备好其他解锁方式，并核实车辆自动解闭锁设置。</Hint>
      <button type="button" className="btn danger" disabled={busy} onClick={() => void disable()}>
        {busy ? '正在删除…' : '确认删除本机钥匙'}
      </button>
      {notice && <p className="control-help" role="status">{notice}</p>}
    </Sheet>}
    {sheet === 'pair' && <Sheet title={candidates.length ? '选择车辆蓝牙' : '连接车辆蓝牙'} className={sheetClass}
      close={close} showClose={!busy} swipeToClose={!busy}>
      {busy && (ios ? <ConnectionProgress bluetooth={bluetooth} /> :
        <p className="control-help" role="status">正在查找本车蓝牙，请保持手机靠近车辆。</p>)}
      {notice && <p className="key-connection-notice" role="status">{notice}</p>}
      {!busy && (bluetooth.delegated || ios) && <p className="control-help key-retry-help">重新连接会沿用本机钥匙，无需再次申请。</p>}
      {busy ? <button type="button" className="btn secondary" onClick={bluetooth.cancelKeyConnection}>取消连接</button>
        : <button type="button" className="btn accent" onClick={() => void apply(settings, false, ios && firstDiscovery)}>重新连接</button>}
      {!busy && ios && !firstDiscovery && <button type="button" className="link key-rescan"
        onClick={() => startConnection(true)}>重新扫描附近设备</button>}
    </Sheet>}
    {sheet === 'method' && <Sheet title="解闭锁方式" className={sheetClass} close={close} showClose>
      <div role="group" aria-label="选择解闭锁方式">
        {methods.map(option => <label key={option.label} className="bluetooth-key-setting">
          <strong>{option.label}</strong>
          <input type="radio" name={methodGroup} aria-label={option.label} disabled={busy}
            checked={option.autoUnlock === selected.autoUnlock && option.autoLock === selected.autoLock}
            onChange={() => {
              const { autoUnlock, autoLock } = option;
              if (bluetooth.demo) updateSettings({ autoUnlock, autoLock });
              else choose({ autoUnlock, autoLock });
            }} />
        </label>)}
      </div>
      {!bluetooth.demo && choice && <>
        {!bluetooth.delegated && needsAuthorization && <p className="control-help">联网即可获取钥匙，无需靠近车辆。</p>}
        {request && <Hint kind={purpose === 'enroll' ? 'warn' : undefined} icon={purpose === 'enroll' ? 'alert' : 'key'}>
          {request.confirm}{offer?.paired && ' 请保持应用在前台，直到手机保存授权。'}
        </Hint>}
        {busy && ios && stage && <ConnectionProgress bluetooth={bluetooth} />}
        <button type="button" className="btn accent" disabled={busy} onClick={() => void apply(choice, needsAuthorization)}>
          {busy ? progressLabel : methodLabel}
        </button>
        {busy && <button type="button" className="btn secondary" onClick={bluetooth.cancelKeyConnection}>取消</button>}
        {notice && <p className="control-help" role="status">{notice}</p>}
        {notice && needsAuthorization && !busy && recheck &&
          <button type="button" className="btn secondary" onClick={() => { show(undefined); recheck(); }}>重新检查本机钥匙</button>}
        {enabled && !pending && !bluetooth.delegated && notice && !busy && <button type="button" className="btn secondary" onClick={() => void apply(choice, true)}>重新同步钥匙</button>}
      </>}
    </Sheet>}
    {sheet === 'zone' && <Sheet title="感应区设置" close={close} showClose>
      <Seg label="感应区" options={zones} current={settings.zone} disabled={busy} choose={zone => void saveZone(zone)} />
      {notice && <p className="control-help" role="status">{notice}</p>}
    </Sheet>}
  </Section>;
}
