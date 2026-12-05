import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Capacitor } from '@capacitor/core';
import widgetPalette from '../../data/widgetPalette.json';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { AppBar, Row, Section, Seg, Sheet, Switch, asset, value } from '../../ui/components';
import { Icon } from '../../ui/Icon';
import { useModelContext } from '../context';
import { ControlNotice } from './commands';
import { chargeLabels, useVehicleControls } from './controls';
import { widgetBridge } from '../../platform/widgets';
import type { WidgetControlRequest } from '../../platform/widgets';
import { hasSurfacePin, removeSurfacePin, saveSurfacePin, surfacePinQueryKey, validOperationPin } from '../../platform/operationAuth';
import type { ControlSurface } from '../../platform/operationAuth';
import { RemoteCommandError } from '../../data/cloud/remote';
import { vehicleCredentialsRejected } from '../../data/cloud/LiveClient';
import { SentryIndicator } from './Sentry';

type WidgetSize = 'small' | 'medium' | 'large';
function useWidgetData() {
  const model = useModelContext();
  const commands = useVehicleControls();
  const current = model.current;
  const range = current.range;
  const state = model.expired ? '会话失效' : model.scenario === 'offline' ? (model.simulated ? '离线' : '车况读取失败') : current.driving ? '行驶中' :
    model.scenario === 'stale' ? '数据过期' : current.driving === false ? '已驻车' : '状态未知';
  const controls = [
    { id: 'lock', icon: commands.locked === false ? 'lock' : 'unlock', label: commands.locked === false ? '上锁' : '解锁', title: commands.lockTitle, invoke: commands.lock, enabled: !commands.reason('lock'), active: commands.locked === false },
    { id: 'climate', icon: 'fan', label: '空调', title: commands.climateTitle, invoke: commands.toggleClimate, enabled: !commands.reason('climate'), active: commands.climateOn },
    { id: 'trunk', icon: commands.trunk ? 'tailgateOpen' : 'tailgate', label: '后备箱', title: commands.trunkTitle, invoke: commands.toggleTrunk, enabled: !commands.reason('trunk'), active: commands.trunk === true },
    { id: 'find', icon: 'find', label: '寻车', title: '鸣笛寻车', invoke: commands.find, enabled: !commands.reason('find'), active: false },
  ] as const;
  return { model, current, commands, controls, range, state };
}
const widgetVehicle = (model: ReturnType<typeof useModelContext>) => model.mode === 'cloud' ? model.cloudKey : model.mode + ':' + model.vehicleId;
const widgetDirectScope = (model: ReturnType<typeof useModelContext>) =>
  model.mode === 'cloud' && !model.expired ? model.operationScope : '';

function useSurfacePin(surface: ControlSurface, scope: string) {
  return useQuery({ queryKey: surfacePinQueryKey(surface, scope), queryFn: () => hasSurfacePin(surface, scope), enabled: !!scope });
}

export function PublishWidget() {
  const { current, range, state, model, commands, controls } = useWidgetData();
  const pin = useSurfacePin('widget', widgetDirectScope(model));
  const direct = !!model.vehicle?.vin && !!widgetDirectScope(model) && pin.data === true;
  const summary = model.vehicle && !model.expired ? {
    vehicle: widgetVehicle(model),
    vehicleName: model.name,
    ...(direct && { directTarget: JSON.stringify([model.profileScope, model.vehicleId, model.vehicle.vin]),
      directActions: {
        lock: controls[0].enabled && commands.locked !== null ? commands.locked ? 'widget-unlock' : 'widget-lock' : '',
        climate: controls[1].enabled && commands.climateOn !== null ? commands.climateOn ? 'widget-climate-off' : 'widget-climate-on' : '',
        trunk: controls[2].enabled && commands.trunk !== null ? commands.trunk ? 'widget-trunk-close' : 'widget-trunk-open' : '',
        find: controls[3].enabled ? 'widget-find' : '',
      } }),
    soc: value(current.soc) + (current.soc !== null ? '%' : ''),
    range: value(range) + ' km', rangeLabel: current.rangeLabel,
    fuel: current.powertrain === 'reev' ? value(current.fuel) + (current.fuel !== null ? '%' : '') : '',
    state, sentry: commands.sentryActive, charging: chargeLabels[current.charging], chargeStatus: current.charging, power: current.power === null ? '' : value(current.power, 1) + ' kW',
    inside: value(current.inside, 1) + '℃', locked: commands.locked === null ? '锁状态未知' : commands.locked ? '已锁' : '未锁',
    odometer: model.canSee('mileage') ? value(current.odometer) + ' km' : '',
    colorScheme: model.colorScheme, climateOn: !!commands.climateOn, trunkOpen: commands.trunk === true,
    lockAction: controls[0].label, climateAction: controls[1].label, trunkAction: controls[2].label, findAction: controls[3].label,
    simulated: model.simulated, canLock: controls[0].enabled, canControl: controls[1].enabled,
    canTrunk: controls[2].enabled, canFind: controls[3].enabled,
  } : null;
  const serialized = JSON.stringify(summary);
  const ready = model.booted && commands.demoControlsReady && (!summary || model.simulated || model.mode === 'ha' || model.controlStateReady || model.scenario === 'offline');
  useEffect(() => {
    if (!ready) return;
    const next = JSON.parse(serialized) as typeof summary;
    if (next) void widgetBridge.update(next); else void widgetBridge.clear();
  }, [ready, serialized]);
  return null;
}

function SurfaceControlSettings({ scope, surface, shortcutsTo }: { scope: string; surface: ControlSurface; shortcutsTo?: string }) {
  const model = useModelContext();
  const qc = useQueryClient();
  const widget = surface === 'widget';
  const { data: enabled, isError } = useSurfacePin(surface, scope);
  const support = useQuery({ queryKey: ['widget-direct-available'], queryFn: widgetBridge.directAvailable, enabled: widget && !!scope, staleTime: Infinity });
  const supported = !widget || support.data === true;
  const label = widget ? '小组件免密码控车' : '快捷方式免密码控车';
  const [editing, setEditing] = useState(false);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const active = useRef<AbortController>();
  const canEnable = !!scope && supported && enabled !== undefined && !isError;
  useEffect(() => () => { active.current?.abort(); }, []);
  async function change(save: boolean) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setNote('');
    try {
      if (save) {
        const verify = async (force: boolean) => {
          const client = await model.controlClient(force);
          controller.signal.throwIfAborted();
          await client.verifyOperationPin(model.vehicleId, model.vehicle!.vin, pin, controller.signal);
        };
        await verify(false).catch(error => {
          controller.signal.throwIfAborted();
          if (vehicleCredentialsRejected(error)) return verify(true);
          throw error;
        });
        controller.signal.throwIfAborted();
        await saveSurfacePin(surface, scope, pin);
      } else await removeSurfacePin(surface, scope);
      qc.setQueryData(surfacePinQueryKey(surface, scope), save);
      setPin('');
      setEditing(false);
    } catch (error) {
      if (!controller.signal.aborted) setNote(error instanceof RemoteCommandError || vehicleCredentialsRejected(error)
        ? error.message : '无法更新控车设置，请重试。');
    } finally {
      active.current = undefined;
      setBusy(false);
    }
  }
  const detail = !scope ? '登录零跑账号并选择车辆后可开启。' :
    isError || widget && support.isError ? '无法读取控车设置。' :
    widget && support.data === false ? '当前系统版本的桌面卡片会打开 App。' :
    widget ? '仅对本车的桌面小、中、大卡片生效。' :
    Capacitor.getPlatform() === 'ios' ? '仅对本车的快捷指令和控制中心生效。' : '仅对本车的系统快捷设置磁贴生效。';
  return <Section title={widget ? '桌面控车' : '快捷方式'}>
    <Row icon="doorLock" title={widget ? '免密码控车' : label} sub={detail}
      right={<Switch checked={enabled === true && supported} label={label}
        disabled={busy || !canEnable} action={() => { setNote(''); if (enabled) void change(false); else setEditing(true); }} />} />
    {shortcutsTo && <Row icon="gear" title="配置快捷方式" to={shortcutsTo} />}
    {!editing && note && <p className="tiny muted" role="status">{note}</p>}
    {editing && <Sheet title={'开启' + label} swipeToClose={!busy} close={() => {
      if (!busy) { setEditing(false); setPin(''); setNote(''); }
    }} showClose>
      <form onSubmit={event => { event.preventDefault(); if (validOperationPin(pin)) void change(true); }}>
        <p className="confirm-desc">{widget
          ? '验证一次车辆操作密码。开启后，在已解锁的设备上点按桌面按钮即可发送指令，请留意误触。'
          : '验证一次车辆操作密码。开启后，通过本车的快捷方式控车时，确认操作即可发送。'}</p>
        <label className="field">车辆操作密码<input aria-label="车辆操作密码" type="password" inputMode="numeric" autoComplete="off" maxLength={6}
          value={pin} disabled={busy} onChange={event => setPin(event.target.value.replace(/\D/g, ''))} /></label>
        {note && <p className="tiny muted" role="status">{note}</p>}
        <button type="submit" className="btn primary" disabled={busy || !validOperationPin(pin)}>{busy ? '正在验证…' : '验证并开启'}</button>
      </form>
    </Sheet>}
  </Section>;
}

export function WidgetAction() {
  const { controls, model, commands } = useWidgetData();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const handled = useRef(false);
  const kind = params.get('action');
  const intent = controls.find(c => c.id === kind);
  useEffect(() => {
    if (handled.current || !model.booted || !model.vehicle || !commands.demoControlsReady) return;
    if (model.mode === 'cloud' && !model.expired && !model.controlStateReady && model.scenario !== 'offline') return;
    handled.current = true;
    navigate('/home', { replace: true });
    if (intent?.enabled) intent.invoke();
    else if (intent) model.setToast('当前状态无法执行该控车操作。');
  }, [model, commands.demoControlsReady, intent, navigate]);
  return <p className="loading">正在打开车辆…</p>;
}

export function WidgetControl({ request }: { request: WidgetControlRequest }) {
  const { controls, model, commands } = useWidgetData();
  const intent = controls.find(control => control.id === request.action);
  const waiting = !model.booted || !commands.demoControlsReady || model.mode === 'cloud' && !!model.vehicle && !model.expired &&
    !model.controlStateReady && model.scenario !== 'offline';
  const [showProgress, setShowProgress] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setShowProgress(true), 800);
    return () => clearTimeout(timer);
  }, [waiting]);
  const error = waiting ? '' : model.expired || !model.vehicle ? '请打开 LeapMore 登录并同步车况。' :
    request.vehicle !== widgetVehicle(model) ? '桌面卡片里的车辆已切换，请打开 LeapMore 更新卡片。' :
    !intent?.enabled ? commands.reason(intent?.id ?? 'find')?.[0] ?? '当前状态无法执行该控车操作。' : '';
  const started = useRef(false);
  useEffect(() => {
    if (started.current || waiting || error || !intent) return;
    started.current = true;
    intent.invoke();
  }, [waiting, error, intent]);
  if (started.current || !waiting && !error) return commands.step === 'confirmed' ? <PublishWidget /> : null;
  if (waiting && !showProgress) return null;
  return <Sheet title="桌面控车" close={widgetBridge.closeControl} showClose>
    <p className="confirm-desc" role="status">{error || '正在读取车况…'}</p>
  </Sheet>;
}

export function WidgetPreview() {
  const [size, setSize] = useState<WidgetSize>('medium');
  const [params] = useSearchParams();
  const { current, range, state, model, commands, controls } = useWidgetData();
  const colors = Object.fromEntries(Object.entries(widgetPalette[model.colorScheme]).map(([role, color]) => ['--widget-' + role, color]));
  const logo = <img className="widget-logo" src={asset('leaplink-icon-simple.png')} alt="" />;
  const charge = <span className="widget-charge-state" data-status={current.charging}><Icon name={current.charging === 'charging' ? 'bolt' : 'plug'} size={12} /><span>{current.power === null ? chargeLabels[current.charging] : value(current.power, 1) + ' kW'}</span></span>;
  const meter = (v: number | null, label: string, icon: 'battery' | 'fuel') => <div className={'widget-level ' + icon}>
    <span><Icon name={icon} size={15} />{label}</span><div className="widget-meter"><i style={{ width: (v ?? 0) + '%' }} /></div><b>{value(v)}{v !== null && '%'}</b></div>;
  const fromMine = params.get('from') === 'mine';
  const scope = widgetDirectScope(model);
  const platform = Capacitor.getPlatform();
  return <><AppBar title="桌面卡片与快捷方式" back={fromMine ? '/mine' : '/home'} /><div className="page no-nav widget-page">
    <Seg current={size} options={[[ 'small', '小 · 2×2'], ['medium', '中 · 4×2'], ['large', '大 · 4×4']]} choose={setSize} label="卡片尺寸" />
    <ControlNotice />
    <div className="widget-desktop"><section className={'widget widget-' + size} style={colors as CSSProperties} aria-label="桌面预览">
      <div className="widget-overview">
        <header className="widget-head">
          <div className="widget-vehicle"><b>{model.name}</b>
            <div className="widget-state">{commands.sentryActive && <SentryIndicator />}<span>{state}</span></div>
          </div>{logo}
        </header>
        <div className="widget-range">
          <div className="widget-stat"><span>{current.rangeLabel}</span><strong className="num">{value(range)}<small> km</small></strong></div>
          <div className="widget-telemetry">{size !== 'large' && <span className="widget-energy" aria-label={'电量 ' + value(current.soc) + (current.soc === null ? '' : '%')}>
            <Icon name="battery" size={13} /><b>{value(current.soc)}{current.soc !== null && '%'}</b>
          </span>}{charge}</div>
        </div>
        {size === 'large' && <>
          <div className="widget-levels">{meter(current.soc, '电量', 'battery')}{current.powertrain === 'reev' && meter(current.fuel, '油量', 'fuel')}</div>
          <div className="widget-metrics">{([
            ['车门', commands.locked === null ? '—' : commands.locked ? '已锁' : '未锁', 'lock'],
            ['车内温度', value(current.inside, 1) + '℃', 'thermometer'],
            ...(model.canSee('mileage') ? [['总里程', value(current.odometer) + ' km', 'gauge']] as const : []),
          ] as const).map(([name, v, icon]) => <div className="widget-metric" key={name}>
            <span><Icon name={icon} size={13} />{name}</span><b>{v}</b></div>)}</div>
        </>}
      </div>
      <div className="widget-actions" role="group" aria-label="快捷控车">{(size === 'small' ? controls.slice(0, 2) : controls).map(c =>
        <button key={c.id} className={'widget-action' + (c.active ? ' on' : '')} disabled={!c.enabled} onClick={c.invoke} aria-label={c.title}>
          <Icon name={c.icon} /><span>{c.label}</span></button>)}</div>
    </section><div className="widget-caption">LeapMore</div></div>
    <SurfaceControlSettings key={'widget:' + scope} surface="widget" scope={scope} />
    {(platform === 'ios' || platform === 'android') &&
      <SurfaceControlSettings key={'shortcut:' + scope} surface="shortcut" scope={scope} shortcutsTo={'/quick-controls?from=widgets' + (fromMine ? '&entry=mine' : '')} />}
  </div></>;
}
