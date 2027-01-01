import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { focusManager, useQuery, useQueryClient } from '@tanstack/react-query';
import { Capacitor } from '@capacitor/core';
import widgetPalette from '../../data/widgetPalette.json';
import { useMatch, useNavigate, useSearchParams } from 'react-router-dom';
import { Row, Section, Seg, Sheet, Switch, asset, clock, hasLocalCarAssets, stamp, value } from '../../ui/components';
import { Icon } from '../../ui/Icon';
import { useModelContext } from '../context';
import { useVehicleControls } from './controls';
import { NativeWidgetPreview, useWidgetLayouts } from './NativeWidgetPreview';
import { WidgetCarousel } from './WidgetCarousel';
import { WidgetEditor } from './WidgetEditor';
import { widgetBridge } from '../../platform/widgets';
import { markWidgetTiming } from '../../platform/widgetTiming';
import type { WidgetControlRequest } from '../../platform/widgets';
import { hasSurfacePin, removeSurfacePin, saveSurfacePin, surfacePinQueryKey, validOperationPin } from '../../platform/operationAuth';
import type { ControlSurface } from '../../platform/operationAuth';
import { RemoteCommandError } from '../../data/cloud/remote';
import { vehicleCredentialsRejected } from '../../data/cloud/LiveClient';
import { SentryIndicator } from './Sentry';
import { SettingsPage } from '../settings/SettingsPage';
import { DemoRoads } from './DemoRoads';
import { AmapView, homeMapAnchor } from './AmapView';
import { mapPoint } from './mapPoint';
import { widgetMapAnchor, widgetMapSnapshot } from './widgetMap';
import { useAmapKey } from './AmapKey';
import { isPressureReading, tireSummary } from '../../data/tirePressure';
import { isReviewC10 } from '../appearance/c10Review';
import { pressureBar } from './homeSummary';
import { fieldNames, widgetSizeNames, type WidgetField, type WidgetLayouts, type WidgetSize } from './widgetLayout';
import { canPreviewSizes, sizeCaption, useWidgetSizing, widgetSizing, WidgetSizingPanel } from './WidgetSizing';

function widgetVehicleArt(model: ReturnType<typeof useModelContext>) {
  if (!hasLocalCarAssets || model.expired || !model.vehicle) return;
  if (model.simulated) {
    if (model.vehicle.model === 'B10') return 'b10' as const;
    if (model.vehicle.model === 'C10') return 'c10' as const;
  }
  if (model.mode === 'backend' && isReviewC10(__LEAPMORE_C10_REVIEW__, model.backendInfo, model.vehicle)) return 'c10' as const;
}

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
    { id: 'find', icon: 'carHorn', label: '寻车', title: '鸣笛寻车', invoke: commands.find, enabled: !commands.reason('find'), active: false },
  ] as const;
  const rangeLabel = current.rangeLabel === '续航' ? '剩余续航' : current.rangeLabel;
  const power = current.charging === 'charging' && current.power !== null ? value(current.power, 1) + ' kW' : '';
  const pressures = tireSummary(current.tires, model.tireRange);
  const { electricRange, fuelRange } = current;
  const details = {
    ...(current.powertrain === 'reev' && electricRange != null && fuelRange != null &&
      Number.isFinite(electricRange) && Number.isFinite(fuelRange) && electricRange >= 0 && fuelRange >= 0 && {
      electricRange: value(electricRange) + ' km', fuelRange: value(fuelRange) + ' km',
    }),
    vehicleArt: model.showWidgetArt ? widgetVehicleArt(model) : undefined,
    reportTime: model.simulated ? model.debug.updated ? clock(model.debug.updated) : '20:35' :
      current.reportedAt ? stamp(current.reportedAt) : undefined,
    tireBars: pressures.lowest === null ? undefined : Array.from({ length: 4 }, (_, index) => {
      const reading = current.tires[index];
      return pressureBar(isPressureReading(reading) ? reading : null);
    }),
    tireAlert: pressures.alert || undefined,
  };
  return { model, current, commands, controls, range, state, rangeLabel, power, details, pressures };
}
const widgetVehicle = (model: ReturnType<typeof useModelContext>) => model.live ? model.cloudKey : model.mode + ':' + model.vehicleId;
const widgetDirectScope = (model: ReturnType<typeof useModelContext>) =>
  model.live && !model.expired && (model.mode !== 'backend' || model.grants.control) ? model.operationScope : '';

function useSurfacePin(surface: ControlSurface, scope: string) {
  return useQuery({ queryKey: surfacePinQueryKey(surface, scope), queryFn: () => hasSurfacePin(surface, scope), enabled: !!scope });
}

function useWidgetSummary(data: ReturnType<typeof useWidgetData>, direct: boolean, previewMap = false) {
  const { current, range, state, model, commands, controls, rangeLabel, power, details } = data;
  const location = current.location;
  const point = model.booted && model.vehicle && !model.expired && !model.simulated && model.canSee('location')
    && location && location.coordinate !== 'unknown' && ['android', 'ios', 'openharmony'].includes(Capacitor.getPlatform())
    ? mapPoint(location) : null;
  const { data: installed } = useQuery({
    queryKey: ['large-widget-installed'], queryFn: widgetBridge.hasLargeWidget, enabled: !!point,
    refetchInterval: 60000, refetchOnWindowFocus: 'always', retry: false,
  });
  const { appleMaps, ready: mapReady } = useAmapKey(!!point && (!!installed || previewMap));
  const lat = Number(point?.lat.toFixed(4)), lon = Number(point?.lon.toFixed(4));
  const canMap = !!point && (!!installed || previewMap) && mapReady && Number.isFinite(lat) && Number.isFinite(lon);
  const { data: mapImage } = useQuery({
    queryKey: ['widget-map', widgetVehicle(model), lat, lon, appleMaps, model.mapStyle],
    queryFn: () => widgetMapSnapshot(lat, lon, appleMaps, model.mapStyle),
    enabled: canMap, staleTime: 600000, gcTime: 0, retry: 1,
  });
  return model.vehicle && !model.expired ? {
    layouts: model.widgetLayouts,
    vehicle: widgetVehicle(model),
    vehicleName: model.name.trim() || '我的车辆',
    ...details,
    // An unchanged report must not refresh the direct-control time limit.
    ...(Capacitor.getPlatform() === 'ios' && current.reportedAt && {
      reportPeriod: Math.floor(current.reportedAt / 300_000),
    }),
    ...(direct && { directTarget: JSON.stringify([model.profileScope, model.vehicleId, model.vehicle.vin]),
      directActions: {
        lock: controls[0].enabled && commands.locked !== null ? commands.locked ? 'widget-unlock' : 'widget-lock' : '',
        climate: controls[1].enabled && commands.climateOn !== null ? commands.climateOn ? 'widget-climate-off' : 'widget-climate-on' : '',
        trunk: controls[2].enabled && commands.trunk !== null ? commands.trunk ? 'widget-trunk-close' : 'widget-trunk-open' : '',
        find: controls[3].enabled ? 'widget-find' : '',
      } }),
    soc: value(current.soc) + (current.soc !== null ? '%' : ''),
    range: value(range) + ' km', rangeLabel,
    fuel: current.powertrain === 'reev' ? value(current.fuel) + (current.fuel !== null ? '%' : '') : '',
    state, sentry: commands.sentryActive, charging: commands.chargeLabel, chargeStatus: current.charging, power,
    inside: value(current.inside, 1) + '℃', locked: commands.locked === null ? '锁状态未知' : commands.locked ? '已锁' : '未锁',
    odometer: model.canSee('mileage') ? (current.odometer?.toLocaleString('zh-CN', { maximumFractionDigits: 0 }) ?? '—') + ' km' : '',
    ...(canMap && mapImage && { mapImage, mapSource: appleMaps ? 'Apple 地图' : '高德地图',
      ...(Capacitor.getPlatform() === 'ios' && model.mapChoice === 'system' && { mapAutoScheme: model.colorScheme }) }),
    canLocate: model.canSee('location'),
    // The launcher can change appearance while the app is suspended. Only
    // previews and Android RemoteViews need an already resolved palette.
    colorScheme: ['ios', 'openharmony'].includes(Capacitor.getPlatform()) ? model.theme : model.colorScheme,
    climateOn: !!commands.climateOn, trunkOpen: commands.trunk === true,
    lockAction: controls[0].label, climateAction: controls[1].label, trunkAction: controls[2].label, findAction: controls[3].label,
    simulated: model.simulated, canLock: controls[0].enabled, canControl: controls[1].enabled,
    canTrunk: controls[2].enabled, canFind: controls[3].enabled,
  } : null;
}

// Ask the currently mounted publisher to write its latest snapshot, including after a vehicle refresh.
type WidgetSyncRequest = { write?: Promise<boolean> };

export function PublishWidget() {
  const data = useWidgetData();
  const { current, model, commands } = data;
  const pin = useSurfacePin('widget', widgetDirectScope(model));
  const direct = !!model.vehicle?.vin && !!widgetDirectScope(model) && pin.data === true;
  const summary = useWidgetSummary(data, direct);
  const serialized = JSON.stringify(summary);
  // Keep the VIN out of the shared display cache. The iOS bridge stores only a digest.
  const cacheScope = Capacitor.getPlatform() === 'ios' && model.live && summary && model.operationScope
    ? JSON.stringify([model.mode, summary.vehicle, model.operationScope, current.powertrain]) : undefined;
  // During an iOS Keychain retry the shell is ready before the account is.
  // Only a confirmed sign-out, access loss or deselection should clear the car.
  const restoring = model.live && !model.expired && !model.client;
  const ready = model.booted && !restoring && commands.demoControlsReady &&
    (!summary || model.simulated || model.mode === 'ha' || model.controlStateReady || model.scenario === 'offline');
  useEffect(() => {
    if (!ready) return;
    const next = JSON.parse(serialized) as typeof summary;
    const retryable = ['ios', 'openharmony'].includes(Capacitor.getPlatform());
    let generation = 0;
    let timer: number | undefined;
    async function publish(attempt = 0) {
      window.clearTimeout(timer);
      const ticket = ++generation;
      const ok = await (next ? widgetBridge.update(next, cacheScope) : widgetBridge.clear());
      if (ticket === generation && retryable && !ok && attempt < 2) {
        timer = window.setTimeout(() => void publish(attempt + 1), attempt ? 5000 : 1000);
      }
      return ok;
    }
    void publish();
    if (!retryable && Capacitor.getPlatform() !== 'android') return;
    const resync = (event: Event) => {
      const write = publish();
      if (event instanceof CustomEvent && event.detail) (event.detail as WidgetSyncRequest).write = write;
    };
    const stop = retryable ? focusManager.subscribe(active => { if (active) void publish(); }) : undefined;
    window.addEventListener('leapmore-widget-resync', resync);
    return () => {
      ++generation;
      window.clearTimeout(timer);
      stop?.();
      window.removeEventListener('leapmore-widget-resync', resync);
    };
  }, [ready, serialized, cacheScope]);
  return null;
}

function WidgetRefreshButton() {
  const { vehicle, expired, live, current, scenario, refresh, setToast } = useModelContext();
  const [state, setState] = useState<'idle' | 'refreshing' | 'done'>('idle');
  const refreshing = state === 'refreshing';
  useEffect(() => {
    if (state !== 'done') return;
    const timer = window.setTimeout(() => setState('idle'), 1200);
    return () => window.clearTimeout(timer);
  }, [state]);
  async function resync() {
    if (refreshing) return;
    setState('refreshing');
    try {
      const status = Capacitor.getPlatform() === 'android' ? undefined : await widgetBridge.status().catch(() => undefined);
      if (live && vehicle && !expired && status?.shared && status.extensionPresent &&
          (current.range == null || current.soc == null || scenario === 'offline' || scenario === 'stale')) {
        await refresh(true);
      }
      const request: WidgetSyncRequest = {};
      window.dispatchEvent(new CustomEvent('leapmore-widget-resync', { detail: request }));
      const written = await request.write;
      if (status && !status.extensionPresent) setToast('未找到小组件扩展');
      else if (status && !status.shared) setToast('无法访问小组件共享存储');
      else if (written) { setState('done'); return; }
      else setToast('小组件刷新失败，请稍后重试');
    } catch {
      setToast('小组件刷新失败，请稍后重试');
    }
    setState('idle');
  }
  return <button type="button" className="iconbtn widget-refresh" aria-label="刷新小组件"
    disabled={refreshing} aria-busy={refreshing} onClick={() => void resync()}>
    <Icon name={state === 'done' ? 'check' : 'refresh'} size={19} />
  </button>;
}

export function ShortcutControlSettings({ shortcutsTo }: { shortcutsTo?: string }) {
  const scope = widgetDirectScope(useModelContext());
  return <SurfaceControlSettings key={scope} surface="shortcut" scope={scope} shortcutsTo={shortcutsTo} />;
}

function SurfaceControlSettings({ scope, surface, shortcutsTo }: { scope: string; surface: ControlSurface; shortcutsTo?: string }) {
  const model = useModelContext();
  const qc = useQueryClient();
  const widget = surface === 'widget';
  const { data: enabled, isError } = useSurfacePin(surface, scope);
  const support = useQuery({ queryKey: ['widget-direct-available'], queryFn: widgetBridge.directAvailable, enabled: widget && !!scope, staleTime: Infinity });
  const supported = !widget || support.data === true;
  const ios = Capacitor.getPlatform() === 'ios';
  const shortcutTitle = ios ? '控制中心' : '快捷方式';
  const label = widget ? '小组件免密码控车' : shortcutTitle + '免密码控车';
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
  const onWidgetPage = widget || !!shortcutsTo;
  const detail = onWidgetPage ? undefined :
    !scope && model.mode === 'backend' ? '需要后端授权这部手机控制当前车辆。' :
    !scope ? '登录零跑账号并选择车辆后可开启。' :
    isError ? '无法读取控车设置。' :
    ios ? '同时用于本车的控制中心和快捷指令。开启后仍需确认操作。' :
    Capacitor.getPlatform() === 'openharmony' ? '仅对本车绑定的桌面快捷方式生效。开启后仍需确认操作。' : '仅对本车的系统快捷设置磁贴生效。';
  const rows = <>
    <Row list icon="doorLock" title={widget ? '免密码控车' : label} sub={detail}
      right={<Switch checked={enabled === true && supported} label={label}
        disabled={busy || !canEnable} action={() => { setNote(''); if (enabled) void change(false); else setEditing(true); }} />} />
    {shortcutsTo && <Row list icon="gear" title="配置快捷方式" to={shortcutsTo} keepOrigin />}
    {!editing && note && <p className="tiny muted" role="status">{note}</p>}
    {editing && <Sheet title={'开启' + label} swipeToClose={!busy} close={() => {
      if (!busy) { setEditing(false); setPin(''); setNote(''); }
    }} showClose>
      <form onSubmit={event => { event.preventDefault(); if (validOperationPin(pin)) void change(true); }}>
        <p className="confirm-desc">{widget
          ? '验证一次车辆操作密码。开启后，在已解锁的设备上点按桌面按钮即可发送指令，请留意误触。'
          : '验证一次车辆操作密码。开启后，通过本车的' + (ios ? '控制中心或快捷指令' : '快捷方式') + '控车时，确认操作即可发送。'}</p>
        <label className="field">车辆操作密码<input aria-label="车辆操作密码" type="password" inputMode="numeric" autoComplete="off" maxLength={6}
          value={pin} disabled={busy} onChange={event => setPin(event.target.value.replace(/\D/g, ''))} /></label>
        {note && <p className="tiny muted" role="status">{note}</p>}
        <button type="submit" className="btn primary" disabled={busy || !validOperationPin(pin)}>{busy ? '正在验证…' : '验证并开启'}</button>
      </form>
    </Sheet>}
  </>;
  return onWidgetPage ? rows : <Section title={ios ? '控车验证' : shortcutTitle}>{rows}</Section>;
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
    if (model.backendAccessPending || model.live && !model.expired && !model.controlStateReady && model.scenario !== 'offline') return;
    handled.current = true;
    markWidgetTiming('state-ready');
    navigate('/home', { replace: true });
    if (commands.command || commands.step) { model.setToast('请先完成当前控车操作。'); return; }
    // The launcher promises unlock even if the lock state changed since it was opened.
    if (kind === 'unlock') {
      const blocked = commands.reason('lock');
      if (blocked) model.setToast(blocked[0]);
      else if (commands.locked == null) model.setToast('车门锁状态未知，请刷新车况。');
      else if (!commands.locked) model.setToast('车门已解锁');
      else commands.setDoorLock(false);
      return;
    }
    if (intent?.enabled) intent.invoke();
    else if (intent) model.setToast(commands.reason(intent.id)?.[0] ?? '当前状态无法执行该控车操作。');
  }, [model, commands, kind, intent, navigate]);
  return <p className="loading" role="status">正在读取控车权限与车况…</p>;
}

export function WidgetControl({ request }: { request: WidgetControlRequest }) {
  const { controls, model, commands } = useWidgetData();
  const intent = controls.find(control => control.id === request.action);
  const waiting = !model.resumeIssue && (!model.booted || !commands.demoControlsReady || model.backendAccessPending ||
    model.live && !model.expired && (!model.client || !!model.vehicle && !model.controlStateReady && model.scenario !== 'offline'));
  const [showProgress, setShowProgress] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setShowProgress(true), 800);
    return () => clearTimeout(timer);
  }, [waiting]);
  const error = waiting ? '' : model.resumeIssue ? '请打开 LeapMore 恢复登录和车辆授权。' : model.expired || !model.vehicle ? '请打开 LeapMore 登录并同步车况。' :
    request.vehicle !== widgetVehicle(model) ? '桌面卡片里的车辆已切换，请打开 LeapMore 更新卡片。' :
    !intent?.enabled ? commands.reason(intent?.id ?? 'find')?.[0] ?? '当前状态无法执行该控车操作。' : '';
  const started = useRef(false);
  useEffect(() => {
    if (started.current || waiting || error || !intent) return;
    started.current = true;
    markWidgetTiming('state-ready');
    intent.invoke();
  }, [waiting, error, intent]);
  if (started.current || !waiting && !error) return commands.step === 'confirmed' ? <PublishWidget /> : null;
  if (waiting && !showProgress) return null;
  return <Sheet title="桌面控车" close={widgetBridge.closeControl} showClose>
    <p className="confirm-desc" role="status">{error || (!model.booted || model.live && !model.client ? '正在恢复登录会话…' : '正在读取控车权限与车况…')}</p>
  </Sheet>;
}

const widgetSteps = {
  ios: [
    ['编辑主屏幕', '长按主屏幕空白处，轻点「编辑」或左上角的加号，然后选择「添加小组件」。'],
    ['选择 LeapMore', '搜索 LeapMore，左右滑动选择小号、中号或大号。'],
    ['添加小组件', '轻点「添加小组件」，拖到合适的位置后轻点「完成」。'],
  ],
  openharmony: [
    ['打开服务卡片', '在桌面长按 LeapMore 应用图标，选择「服务卡片」。'],
    ['挑选尺寸', '左右滑动选择小号、中号或大号。大号可在允许查看车辆位置时显示地图。'],
    ['添加到桌面', '轻点「添加到桌面」，长按卡片即可移动。返回 App 可调整显示信息和布局。'],
  ],
  android: [
    ['打开小组件列表', '长按桌面空白处，选择「小组件」或「桌面工具」。'],
    ['放置卡片', '找到 LeapMore，长按想要的尺寸，拖到桌面。'],
    ['调整宽度', '五列桌面可直接选 5×2 或 5×4。也可以长按中号或大号卡片，拖动边缘调整宽度。'],
  ],
};

function WidgetLocation({ anchor, active }: { anchor: typeof homeMapAnchor; active: boolean }) {
  const model = useModelContext();
  const location = model.current.location;
  const point = location && location.coordinate !== 'unknown' ? mapPoint(location) : null;
  const demo = model.simulated && !!point;
  const updated = model.scenario === 'offline' ? '缓存位置' : model.scenario === 'stale' ? '数据过期' :
    demo ? '2 分钟前' : location?.at ? stamp(location.at) : '暂无定位';
  return <div className="widget-map">
    {demo ? <DemoRoads /> : active && point && <div className="home-mini-map"><AmapView lat={point.lat} lon={point.lon} height="100%" preview previewAnchor={anchor} /></div>}
    {point && <span className="map-pin" style={{ left: anchor.x * 100 + '%', top: anchor.y * 100 + '%' }}>
      <Icon name="carFill" size={14} /></span>}
    <span className="widget-map-label"><b>{demo ? '世纪公园' : '车辆位置'}<Icon name="chevron" size={10} /></b><small>{updated}</small></span>
  </div>;
}

function widgetReadings({ model, current, commands, details, pressures }: ReturnType<typeof useWidgetData>, large: boolean) {
  const { tireBars, tireAlert } = details;
  return {
    tires: !tireBars ? '暂无数据' : large ? '四轮胎压' : tireAlert ? '胎压异常' : '最低 ' + pressureBar(pressures.lowest) + ' bar',
    doors: commands.locked === null ? '—' : commands.locked ? '已锁' : '未锁',
    temperature: (current.inside ?? '—') + '℃',
    mileage: model.canSee('mileage') ? (current.odometer?.toLocaleString('zh-CN', { maximumFractionDigits: 0 }) ?? '—') + ' km' : '',
  };
}

function WidgetSample({ size, active, sizing, data, fields, columns, summary, layouts }: {
  size: WidgetSize; active: boolean; sizing: ReturnType<typeof widgetSizing>; data: ReturnType<typeof useWidgetData>;
  fields: WidgetField[]; columns: number; summary?: ReturnType<typeof useWidgetSummary>; layouts: WidgetLayouts;
}) {
  const { current, range, state, model, commands, controls, rangeLabel, power, details } = data;
  const { lab, layout, small, large } = sizing;
  const readings = widgetReadings(data, large);
  const theme = lab?.theme ?? model.colorScheme;
  const colors = Object.fromEntries(Object.entries(widgetPalette[theme]).map(([role, color]) => ['--widget-' + role, color]));
  const reev = (lab?.power ?? current.powertrain) === 'reev';
  const sample = !!lab && lab.power !== current.powertrain;
  const caption = sample ? reev ? 'CLTC' : '剩余续航' : rangeLabel;
  const showMap = large && model.canSee('location');
  const full = showMap && lab?.map !== 'side';
  const compact = layout.tier === 0;
  const mapHeight = sizing.height - sizing.bar;
  const anchor = full ? {
    x: sizing.width < 260 ? .78 : widgetMapAnchor.x,
    // Keep the pin in the open area between the summary and the location label.
    y: .5 + (compact ? 9 : 22) / mapHeight,
  } : model.simulated ? { x: .55, y: .38 } : homeMapAnchor;
  const { vehicleArt, reportTime, tireBars, tireAlert } = details;
  const total = sample ? reev ? '782 km' : '341 km' : value(range) + ' km';
  const electric = sample ? '362 km' : details.electricRange;
  const gas = sample ? '420 km' : details.fuelRange;
  const dual = !small && reev && !!electric && !!gas;
  const narrow = sizing.width < 260;
  const bodyWidth = sizing.bodyWidth;
  const distance = (km: string) => {
    const digits = km.replace(/ km$/, '');
    // Match the native single-line scaling on a narrow 2×2, including four-digit ranges.
    const rangeWidth = bodyWidth * .57 - 4 - 16; // telemetry, gap and km
    const fontSize = small ? Math.min(layout.range, Math.max(13, rangeWidth / (.62 * digits.length))) : undefined;
    return <strong className="num" style={{ fontSize: fontSize ? `min(var(--widget-range), ${fontSize}px)` : undefined }}>{digits}<small> km</small></strong>;
  };
  const car = vehicleArt && <img alt="" className="widget-car" src={asset(vehicleArt === 'c10' ? 'c10-widget.png' : 'b10.png')} />;
  const soc = value(current.soc) + (current.soc === null ? '' : '%');
  const fuel = sample ? '38%' : value(current.fuel) + (current.fuel == null ? '' : '%');
  function metric(key: WidgetField) {
    if (key === 'tires' && large && tireBars) return <div key={key} className="widget-pressures" data-alert={tireAlert}>
      <div>{tireAlert ? '胎压异常' : '胎压'} <small>bar</small></div>
      {['左前', '右前', '左后', '右后'].map((position, i) =>
        <span key={position}>{position}<b>{tireBars[i]}</b></span>)}
    </div>;
    const compact = !large && sizing.cellWidth < 79;
    const tiny = compact && sizing.cellWidth < 56;
    const alert = key === 'tires' && tireAlert;
    const distance = readings.mileage.replace(' km', '');
    const text = key === 'tires' ? alert ? '异常' : pressureBar(data.pressures.lowest) : key === 'mileage' ?
      compact ? distance.replace(/,/g, '') : distance : readings[key];
    const unit = key === 'tires' && !alert ? 'bar' : key === 'mileage' ? 'km' : '';
    return <div key={key} className="widget-metric" data-alert={alert || undefined} aria-label={fieldNames[key] + ' ' + readings[key]}>
      {(!tiny || alert) && <span>{fieldNames[key]}</span>}
      <b>{text}{unit && (!compact || tiny) && <small> {unit}</small>}</b>
    </div>;
  }
  // Without a map, fill the left column first. A tyre panel needs about
  // the height of the three single-line readings combined.
  const split = fields[0] === 'tires' ? 1 : fields.at(-1) === 'tires' ? fields.length - 1 : Math.ceil(fields.length / 2);
  const twoColumns = !showMap && fields.length > 1;
  const showFuel = large && reev;
  const available = !model.expired && model.scenario !== 'offline' && model.scenario !== 'stale';
  return <>
      {summary ? <NativeWidgetPreview active={active} space={sizing.space} maxHeight={sizing.previewHeight}
        options={{ size, columns: small ? 2 : columns, width: Math.round(sizing.width), height: Math.round(sizing.height),
          custom: !!lab, fontScale: (lab?.font ?? 100) / 100,
          summary: { ...summary, vehicle: 'preview', layouts, colorScheme: theme,
            ...(sample && { vehicleName: reev ? '增程示例' : '纯电示例', range: total, rangeLabel: caption,
              electricRange: dual ? electric : undefined, fuelRange: dual ? gas : undefined, fuel: reev ? fuel : '' }) } }}
        key={JSON.stringify([model.profileScope, model.vehicleId, summary.canLocate, model.canSee('mileage'), size, columns, theme])} /> :
      <div className="widget-frame" style={sizing.frame}>
      <section className={'widget widget-' + size} style={{ ...colors, ...sizing.style } as CSSProperties}
        data-widget-theme={theme} data-tier={layout.tier} data-art={vehicleArt} data-tight={layout.tight || undefined} aria-label="桌面预览">
        <div className="widget-overview" data-full={full || undefined} data-narrow={narrow || undefined}>
          {full && <WidgetLocation active={active} anchor={anchor} />}
          <div className="widget-info" data-slim={bodyWidth < 190 || undefined} data-condensed={sizing.condensed || undefined}>
            <header className="widget-head">
              <div className="widget-vehicle"><b>{sample ? reev ? '增程示例' : '纯电示例' : model.name}</b></div>
              <div className="widget-state" data-stale={!available || undefined}>
                {commands.sentryActive && <SentryIndicator />}
                {(!small || !commands.sentryActive || state !== '已驻车') && <span className="widget-condition">{state}</span>}
                {!small && !layout.tight && !(layout.tier === 0 && commands.sentryActive) && reportTime &&
                  <time aria-label={'车况上报时间 ' + reportTime}>{reportTime}{layout.tier !== 0 && ' 更新'}</time>}
              </div>
            </header>
            <div className="widget-main widget-summary">
              <div className="widget-range">
                <div className="widget-stat">
                  <span className={dual ? 'sr-only' : undefined}>{caption}</span>
                  {dual && <div className="widget-split">电 {electric.replace(/ km$/, '')} · 油 {gas}</div>}
                  {distance(total)}
                </div>
              </div>
              {!small && bodyWidth >= 232 && car}
              <div className="widget-telemetry" data-fuel={showFuel || undefined}>
                <b className="widget-energy" aria-label={'电量 ' + soc}>
                  <Icon name={sizing.condensed && current.charging === 'charging' ? 'plug' : 'batterybar'}
                    size={small || sizing.condensed ? 16 : 22} />{soc}
                </b>
                {showFuel &&
                  <span className="widget-level fuel" aria-label={'油量 ' + fuel}><Icon name="fuel" size={12} />{fuel}</span>}
                <span className="widget-charge-state" data-status={current.charging}>
                  <Icon name="plug" size={small ? 11 : 13} />{power || commands.chargeLabel}
                </span>
              </div>
            </div>
            {large && (showMap || fields.length > 0) && <div className="widget-details" data-map={showMap || undefined}>
              <div className="widget-readings">{(twoColumns ? fields.slice(0, split) : fields).map(metric)}</div>
              {twoColumns && <div className="widget-readings">{fields.slice(split).map(metric)}</div>}
              {showMap && !full && <WidgetLocation active={active} anchor={anchor} />}
            </div>}
            {!large && fields.length > 0 && <div className="widget-compact">{fields.map(metric)}</div>}
          </div>
        </div>
        <div className="widget-actions" role="group" aria-label="快捷控车">{(small ? controls.slice(0, 2) : controls).map(c =>
          <button key={c.id} className={'widget-action' + (c.active ? ' on' : '')} disabled data-unavailable={!c.enabled || undefined} aria-label={c.title}>
            <i><Icon name={c.icon} size={sizing.icon} /></i><span>{c.label}</span></button>)}</div>
      </section>
      </div>}
      {lab && <small className="widget-caption">{widgetSizeNames[size]} · {sizeCaption(sizing)}</small>}
  </>;
}

export function WidgetPreview() {
  const platform = Capacitor.getPlatform();
  const phone = platform === 'android' || (platform === 'web' && /Android/i.test(navigator.userAgent)) ? 'android' : 'ios';
  const title = platform === 'ios' ? '桌面小组件' : '桌面卡片与快捷方式';
  const [size, setSize] = useState<WidgetSize>('medium');
  const [width, setWidth] = useState<4 | 5>(4);
  const [params] = useSearchParams();
  const guide = useMatch('/widgets/guide');
  const data = useWidgetData();
  const { current, model, details } = data;
  const native = ['android', 'ios', 'openharmony'].includes(platform);
  const summary = useWidgetSummary(data, false, native && !guide && size === 'large');
  const editor = useWidgetLayouts(model.widgetLayouts, model.setWidgetLayouts);
  const fieldsFor = (family: WidgetSize) => editor.layouts[family].fields.filter(key => (key !== 'mileage' || model.canSee('mileage')) &&
    (key !== 'tires' || !!details.tireBars));
  const sizing = useWidgetSizing(size, width, phone === 'android', !!guide, editor.layouts[size], fieldsFor(size).length);
  const { lab, setLab } = sizing;
  const fromMine = params.get('from') === 'mine';
  const scope = widgetDirectScope(model);
  if (guide) return <SettingsPage title="添加到桌面" back="/widgets" className="widget-guide">
    <ol>{widgetSteps[platform === 'openharmony' ? platform : phone].map(([title, text], index) =>
      <li key={title}><span>{index + 1}</span><div><b>{title}</b><p>{text}</p></div></li>)}</ol>
  </SettingsPage>;
  const columns = phone === 'android' ? width : 4;
  const labFor = (family: WidgetSize) => lab && family !== size ?
    { ...lab, width: family === 'small' ? 158 : 320, height: family === 'large' ? 320 : 150 } : lab;
  return <SettingsPage title={title} back={fromMine ? '/mine' : '/home'} className="widget-page"
    action={native && <WidgetRefreshButton />}>
    <figure className="widget-desktop" data-size={size} data-phone={phone} data-columns={size === 'small' ? 2 : columns}
      style={{ '--preview-height': sizing.previewHeight + 'px' } as CSSProperties}>
      <WidgetCarousel size={size} container={sizing.container} choose={family => {
        if (lab) setLab(labFor(family));
        setSize(family);
      }}>
        {family => {
          const fields = fieldsFor(family);
          const sample = family === size ? sizing : widgetSizing(family, columns, phone === 'android',
            editor.layouts[family], fields.length, sizing.space, labFor(family));
          return <WidgetSample size={family} active={family === size} sizing={sample} data={data} fields={fields}
            columns={columns} summary={native ? summary : undefined} layouts={editor.layouts} />;
        }}
      </WidgetCarousel>
    </figure>
    {phone === 'android' && <div className="widget-columns">桌面宽度
      {sizing.small ? <span>2 列</span> :
        <Seg current={width} options={[[4, '4 列'], [5, '5 列']]} choose={setWidth} label="桌面宽度" />}
    </div>}
    <WidgetEditor size={size} editor={editor} readings={widgetReadings(data, sizing.large)} />
    {widgetVehicleArt(model) && <Row list icon="car" title="显示车辆图片"
      right={<Switch checked={model.showWidgetArt} label="显示车辆图片" action={() => model.setShowWidgetArt(!model.showWidgetArt)} />} />}
    {canPreviewSizes && <WidgetSizingPanel showMap={!native && sizing.large && model.canSee('location')} sizing={sizing} theme={model.colorScheme} reev={current.powertrain === 'reev'} />}
    <SurfaceControlSettings key={'widget:' + scope} surface="widget" scope={scope} />
    {(platform === 'android' || platform === 'openharmony') && <ShortcutControlSettings shortcutsTo={'/quick-controls?from=widgets' + (fromMine ? '&entry=mine' : '')} />}
    <Row list icon="layout" title={platform === 'android' ? '手动添加指南' : '添加到桌面'} to="/widgets/guide" keepOrigin />
  </SettingsPage>;
}
