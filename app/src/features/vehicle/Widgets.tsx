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
import { NativeWidgetPreview, WidgetScale } from './NativeWidgetPreview';
import { widgetBridge } from '../../platform/widgets';
import type { WidgetControlRequest } from '../../platform/widgets';
import { hasSurfacePin, removeSurfacePin, saveSurfacePin, surfacePinQueryKey, validOperationPin } from '../../platform/operationAuth';
import type { ControlSurface } from '../../platform/operationAuth';
import { RemoteCommandError } from '../../data/cloud/remote';
import { vehicleCredentialsRejected } from '../../data/cloud/LiveClient';
import { SentryIndicator } from './Sentry';
import { useOpenChildPage } from '../../ui/pageNavigation';
import { SettingsPage } from '../settings/SettingsPage';
import { DemoRoads } from './DemoRoads';
import { AmapView, homeMapAnchor } from './AmapView';
import { mapPoint } from './mapPoint';
import { widgetMapAnchor, widgetMapSnapshot } from './widgetMap';
import { useAmapKey } from './AmapKey';
import { isPressureReading, tireSummary } from '../../data/tirePressure';
import { isReviewC10 } from '../appearance/c10Review';
import { pressureBar } from './homeSummary';
import type { WidgetSize } from './widgetLayout';
import { canPreviewSizes, sizeCaption, useWidgetSizing, WidgetSizingPanel } from './WidgetSizing';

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
  return { model, current, commands, controls, range, state, rangeLabel, power, details };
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
    && location && location.coordinate !== 'unknown' && ['android', 'ios'].includes(Capacitor.getPlatform())
    ? mapPoint(location) : null;
  const { data: installed } = useQuery({
    queryKey: ['large-widget-installed'], queryFn: widgetBridge.hasLargeWidget, enabled: !!point,
    refetchInterval: 60000, refetchOnWindowFocus: 'always', retry: false,
  });
  const { appleMaps, ready: mapReady } = useAmapKey(!!point && (!!installed || previewMap));
  const lat = Number(point?.lat.toFixed(4)), lon = Number(point?.lon.toFixed(4));
  const canMap = !!point && (!!installed || previewMap) && mapReady && Number.isFinite(lat) && Number.isFinite(lon);
  const { data: mapImage } = useQuery({
    queryKey: ['widget-map', widgetVehicle(model), lat, lon, appleMaps, model.colorScheme],
    queryFn: () => widgetMapSnapshot(lat, lon, appleMaps, model.colorScheme === 'dark'),
    enabled: canMap, staleTime: 600000, gcTime: 0, retry: 1,
  });
  return model.vehicle && !model.expired ? {
    upperScale: model.widgetScale,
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
    ...(canMap && mapImage && { mapImage, mapSource: appleMaps ? 'Apple 地图' : '高德地图' }),
    canLocate: model.canSee('location'),
    colorScheme: model.colorScheme, climateOn: !!commands.climateOn, trunkOpen: commands.trunk === true,
    lockAction: controls[0].label, climateAction: controls[1].label, trunkAction: controls[2].label, findAction: controls[3].label,
    simulated: model.simulated, canLock: controls[0].enabled, canControl: controls[1].enabled,
    canTrunk: controls[2].enabled, canFind: controls[3].enabled,
  } : null;
}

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
    const ios = Capacitor.getPlatform() === 'ios';
    let generation = 0;
    let timer: number | undefined;
    async function publish(attempt = 0) {
      window.clearTimeout(timer);
      const ticket = ++generation;
      const ok = await (next ? widgetBridge.update(next, cacheScope) : widgetBridge.clear());
      if (ticket !== generation || !ios) return;
      window.dispatchEvent(new CustomEvent('leapmore-widget-written', { detail: ok }));
      if (!ok && attempt < 2) timer = window.setTimeout(() => void publish(attempt + 1), attempt ? 5000 : 1000);
    }
    void publish();
    if (!ios) return;
    const retry = () => void publish();
    const stop = focusManager.subscribe(active => { if (active) retry(); });
    window.addEventListener('leapmore-widget-resync', retry);
    return () => {
      ++generation;
      window.clearTimeout(timer);
      stop();
      window.removeEventListener('leapmore-widget-resync', retry);
    };
  }, [ready, serialized, cacheScope]);
  return null;
}

function WidgetSyncStatus() {
  const { vehicle, expired, live, mode, current, scenario, refresh } = useModelContext();
  const [refreshing, setRefreshing] = useState(false);
  const [failed, setFailed] = useState(false);
  const query = useQuery({
    queryKey: ['ios-widget-status'], queryFn: widgetBridge.status,
    retry: false, gcTime: 0, refetchOnWindowFocus: 'always',
  });
  const { refetch, data } = query;
  useEffect(() => {
    let timer: number | undefined;
    function written(event: Event) {
      setFailed(!(event as CustomEvent<boolean>).detail);
      window.clearTimeout(timer);
      void refetch();
      // Allow the extension to acknowledge the new timeline asynchronously.
      timer = window.setTimeout(() => void refetch(), 3500);
    }
    window.addEventListener('leapmore-widget-written', written);
    return () => { window.clearTimeout(timer); window.removeEventListener('leapmore-widget-written', written); };
  }, [refetch]);
  async function resync() {
    setRefreshing(true);
    try {
      if (live && vehicle && !expired && data?.shared && data.extensionPresent &&
          (current.range == null || current.soc == null || scenario === 'offline' || scenario === 'stale')) {
        await refresh(true);
      }
      // Use the current subscriber, never a snapshot captured before the refresh.
      window.dispatchEvent(new Event('leapmore-widget-resync'));
      await refetch();
    } finally { setRefreshing(false); }
  }
  const pending = data?.pendingSizes?.map(size => size === 'large' ? '大号' : size === 'medium' ? '中号' : '小号').join('、');
  const note = query.isError ? '无法读取小组件状态，请检查应用与扩展是否为同一版本。' :
    !data ? '正在检查小组件…' :
    !data.extensionPresent ? '此安装包缺少小组件扩展。重新签名时请保留扩展。' :
    !data.shared ? '共享存储不可用。请解锁后重新同步。若仍失败，请确认重签时保留了扩展，主应用和扩展具有相同的 App Group 签名权限。' :
    failed ? '车况写入失败，请检查可用空间后重试。' :
    !vehicle || expired ? '恢复连接并选择车辆后即可同步。' :
    data.issue === 'empty' ? '等待应用同步本车车况。' :
    data.issue ? '共享数据不完整，请重新同步。' :
    data.configurationKnown && !data.configured ? '车况已写入，请将 LeapMore 车辆添加到桌面。' :
    data.read && pending ? '部分尺寸已读取车况，等待' + pending + '小组件刷新。' :
    data.read ? '小组件已读取最近一次车况。' :
    '车况已写入，等待系统刷新卡片。若长时间未更新，请检查应用和扩展的 App Group 是否一致。';
  const energyNote = !vehicle || expired || !data?.shared || !data.extensionPresent || data.issue || failed ? '' :
    mode === 'ha' ? '当前为 HA 历史记录模式。请配对后端或登录零跑账号以获取实时车况。' :
    data.rangeCached || data.socCached ? '本次车况缺少部分读数，小组件暂时显示同一车辆 15 分钟内的缓存。' :
    data.rangeMissing && current.range == null ? '当前车况没有提供续航。请刷新首页车况或重新同步。' :
    data.rangeMissing ? '首页已有续航，等待同步到桌面。' : '';
  return <Section title="小组件同步">
    <Row icon="clock" title="上次写入" right={stamp(data?.updatedAt)} />
    <p className="tiny muted" role="status">{note}</p>
    {energyNote && <p className="tiny muted">{energyNote}</p>}
    <button type="button" className="btn secondary sm" disabled={query.isFetching || refreshing}
      onClick={() => void resync()}>重新同步小组件</button>
  </Section>;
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
  const detail = !scope && model.mode === 'backend' ? '需要后端授权这部手机控制当前车辆。' :
    !scope ? '登录零跑账号并选择车辆后可开启。' :
    isError || widget && support.isError ? '无法读取控车设置。' :
    widget && support.data === false ? '当前系统版本的桌面卡片会打开 App。' :
    widget ? '仅对本车的桌面小、中、大卡片生效。' :
    ios ? '同时用于本车的控制中心和快捷指令。开启后仍需确认操作。' : '仅对本车的系统快捷设置磁贴生效。';
  return <Section title={widget ? '桌面控车' : ios ? '控车验证' : shortcutTitle}>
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
    if (model.backendAccessPending || model.live && !model.expired && !model.controlStateReady && model.scenario !== 'offline') return;
    handled.current = true;
    navigate('/home', { replace: true });
    if (commands.command || commands.step) return;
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
    else if (intent) model.setToast('当前状态无法执行该控车操作。');
  }, [model, commands, kind, intent, navigate]);
  return <p className="loading">正在打开车辆…</p>;
}

export function WidgetControl({ request }: { request: WidgetControlRequest }) {
  const { controls, model, commands } = useWidgetData();
  const intent = controls.find(control => control.id === request.action);
  const waiting = !model.booted || !commands.demoControlsReady || model.backendAccessPending || model.live && !!model.vehicle && !model.expired &&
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

const widgetSteps = {
  ios: [
    ['编辑主屏幕', '长按主屏幕空白处，轻点「编辑」或左上角的加号，然后选择「添加小组件」。'],
    ['选择 LeapMore', '搜索 LeapMore，左右滑动选择小号、中号或大号。'],
    ['添加小组件', '轻点「添加小组件」，拖到合适的位置后轻点「完成」。'],
  ],
  android: [
    ['打开小组件列表', '长按桌面空白处，选择「小组件」或「桌面工具」。'],
    ['放置卡片', '找到 LeapMore，长按想要的尺寸，拖到桌面。'],
    ['调整宽度', '五列桌面可直接选 5×2 或 5×4。也可以长按中号或大号卡片，拖动边缘调整宽度。'],
  ],
};

function WidgetLocation({ anchor }: { anchor: typeof homeMapAnchor }) {
  const model = useModelContext();
  const location = model.current.location;
  const point = location && location.coordinate !== 'unknown' ? mapPoint(location) : null;
  const demo = model.simulated && !!point;
  const updated = model.scenario === 'offline' ? '缓存位置' : model.scenario === 'stale' ? '数据过期' :
    demo ? '2 分钟前' : location?.at ? stamp(location.at) : '暂无定位';
  return <div className="widget-map">
    {demo ? <DemoRoads /> : point && <div className="home-mini-map"><AmapView lat={point.lat} lon={point.lon} height="100%" preview previewAnchor={anchor} /></div>}
    {point && <span className="map-pin" style={{ left: anchor.x * 100 + '%', top: anchor.y * 100 + '%' }}>
      <Icon name="carFill" size={14} /></span>}
    <span className="widget-map-label"><b>{demo ? '世纪公园' : '车辆位置'}<Icon name="chevron" size={10} /></b><small>{updated}</small></span>
  </div>;
}

export function WidgetPreview() {
  const platform = Capacitor.getPlatform();
  const phone = platform === 'android' || (platform === 'web' && /Android/i.test(navigator.userAgent)) ? 'android' : 'ios';
  const title = platform === 'ios' ? '桌面小组件' : '桌面卡片与快捷方式';
  const [size, setSize] = useState<WidgetSize>('medium');
  const openChild = useOpenChildPage();
  const qc = useQueryClient();
  async function pin() {
    if (!await widgetBridge.pin(size, size === 'small' ? 2 : width)) return openChild('/widgets/guide');
    // Recheck placement after the system's confirmation sheet closes.
    window.setTimeout(() => void qc.invalidateQueries({ queryKey: ['large-widget-installed'] }), 4000);
  }
  const [width, setWidth] = useState<4 | 5>(4);
  const [params] = useSearchParams();
  const guide = useMatch('/widgets/guide');
  const data = useWidgetData();
  const { current, range, state, model, commands, controls, rangeLabel, power, details } = data;
  const native = ['android', 'ios', 'openharmony'].includes(platform);
  const summary = useWidgetSummary(data, false, native && !guide && size === 'large');
  const [scale, setScale] = useState(model.widgetScale);
  const sizing = useWidgetSizing(size, width, phone === 'android', !!guide);
  const { lab, setLab, layout, small, large } = sizing;
  const theme = lab?.theme ?? model.colorScheme;
  const colors = Object.fromEntries(Object.entries(widgetPalette[theme]).map(([role, color]) => ['--widget-' + role, color]));
  const fromMine = params.get('from') === 'mine';
  const scope = widgetDirectScope(model);
  if (guide) return <SettingsPage title="添加到桌面" back="/widgets" className="widget-guide">
    <ol>{widgetSteps[phone].map(([title, text], index) =>
      <li key={title}><span>{index + 1}</span><div><b>{title}</b><p>{text}</p></div></li>)}</ol>
  </SettingsPage>;
  const columns = phone === 'android' ? width : 4;
  const reev = (lab?.power ?? current.powertrain) === 'reev';
  const sample = !!lab && lab.power !== current.powertrain;
  const caption = sample ? reev ? 'CLTC' : '剩余续航' : rangeLabel;
  const showMap = large && model.canSee('location');
  const full = showMap && lab?.map !== 'side';
  const compact = layout.tier === 0;
  const mapHeight = sizing.height - layout.actionHeight - (compact ? 3 : 8);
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
  const bodyWidth = sizing.width - layout.contentSide * 2;
  const distance = (km: string) => {
    const digits = km.replace(/ km$/, '');
    // Match the native single-line scaling on a narrow 2×2, including four-digit ranges.
    const rangeWidth = bodyWidth * .57 - 4 - 16; // telemetry, gap and km
    const fontSize = small ? Math.min(layout.range, Math.max(13, rangeWidth / (.62 * digits.length))) : undefined;
    return <strong className="num" style={{ fontSize }}>{digits}<small> km</small></strong>;
  };
  const car = vehicleArt && <img alt="" className="widget-car" src={asset(vehicleArt === 'c10' ? 'c10-widget.png' : 'b10.png')} />;
  const soc = value(current.soc) + (current.soc === null ? '' : '%');
  const fuel = sample ? '38%' : value(current.fuel) + (current.fuel == null ? '' : '%');
  const showFuel = large && reev;
  const available = !model.expired && model.scenario !== 'offline' && model.scenario !== 'stale';
  return <SettingsPage title={title} back={fromMine ? '/mine' : '/home'} className="widget-page">
    <figure className="widget-desktop" data-phone={phone} data-columns={size === 'small' ? 2 : columns}>
      <div className="widget-space" ref={sizing.container}>
      {native && summary ? <NativeWidgetPreview space={sizing.space}
        options={{ size, columns: small ? 2 : columns, width: Math.round(sizing.width), height: Math.round(sizing.height),
          custom: !!lab, fontScale: (lab?.font ?? 100) / 100,
          summary: { ...summary, vehicle: 'preview', upperScale: scale, colorScheme: theme,
            ...(sample && { vehicleName: reev ? '增程示例' : '纯电示例', range: total, rangeLabel: caption,
              electricRange: dual ? electric : undefined, fuelRange: dual ? gas : undefined, fuel: reev ? fuel : '' }) } }}
        key={JSON.stringify([model.profileScope, model.vehicleId, summary.canLocate, model.canSee('mileage'), size, columns])} /> :
      <div className="widget-frame" style={sizing.frame}>
      <section className={'widget widget-' + size} style={{ ...colors, ...sizing.style } as CSSProperties}
        data-widget-theme={theme} data-tier={layout.tier} data-art={vehicleArt} data-tight={layout.tight || undefined} aria-label="桌面预览">
        <div className="widget-overview" data-full={full || undefined} data-narrow={narrow || undefined}>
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
                <Icon name="batterybar" size={small ? 16 : 22} />{soc}
              </b>
              {showFuel &&
                <span className="widget-level fuel" aria-label={'油量 ' + fuel}><Icon name="fuel" size={12} />{fuel}</span>}
              <span className="widget-charge-state" data-status={current.charging}>
                <Icon name="plug" size={small ? 11 : 13} />{power || commands.chargeLabel}
              </span>
            </div>
          </div>
          {large && <div className="widget-details">
            <div className="widget-readings">
              {tireBars && <div className="widget-pressures" data-alert={tireAlert}>
                <div>{tireAlert ? '胎压异常' : '胎压'} <small>bar</small></div>
                {['左前', '右前', '左后', '右后'].map((position, i) =>
                  <span key={position}>{position}<b>{tireBars[i]}</b></span>)}
              </div>}
              <dl className="widget-metrics">
                <div><dt>车门</dt><dd>{commands.locked === null ? '—' : commands.locked ? '已锁' : '未锁'}</dd></div>
                <div><dt>车内温度</dt><dd>{current.inside ?? '—'} <small>°C</small></dd></div>
                {model.canSee('mileage') && <div><dt>总里程</dt><dd>
                  {current.odometer?.toLocaleString('zh-CN', { maximumFractionDigits: 0 }) ?? '—'} <small>km</small>
                </dd></div>}
              </dl>
            </div>
            {showMap && <WidgetLocation anchor={anchor} />}
          </div>}
        </div>
        <div className="widget-actions" role="group" aria-label="快捷控车">{(small ? controls.slice(0, 2) : controls).map(c =>
          <button key={c.id} className={'widget-action' + (c.active ? ' on' : '')} disabled data-unavailable={!c.enabled || undefined} aria-label={c.title}>
            <i><Icon name={c.icon} size={layout.icon} /></i><span>{c.label}</span></button>)}</div>
      </section>
      </div>}</div>
      <figcaption>{lab ? sizeCaption(sizing) : 'LeapMore'}</figcaption>
    </figure>
    <div className="widget-picker" role="group" aria-label="卡片尺寸">
      {([['small','小号','2×2'], ['medium','中号',columns + '×2'], ['large','大号',columns + '×4']] as const).map(([id, label, dimensions]) =>
        <button type="button" key={id} aria-pressed={size === id} onClick={() => {
          if (lab && size !== id) setLab({ ...lab, width: id === 'small' ? 158 : 320, height: id === 'large' ? 320 : 150 });
          setSize(id);
        }}>{label}<small>{dimensions}</small></button>)}
    </div>
    {phone === 'android' && size !== 'small' && <div className="widget-columns">桌面宽度
      <Seg current={width} options={[[4, '4 列'], [5, '5 列']]} choose={setWidth} label="桌面宽度" /></div>}
    {native && <WidgetScale scale={scale} change={setScale} save={model.setWidgetScale} />}
    {widgetVehicleArt(model) && <Row list icon="car" title="显示车辆图片" sub="中号和大号空间充足时显示"
      right={<Switch checked={model.showWidgetArt} label="显示车辆图片" action={() => model.setShowWidgetArt(!model.showWidgetArt)} />} />}
    {canPreviewSizes && <WidgetSizingPanel showMap={!native && showMap} sizing={sizing} theme={model.colorScheme} reev={current.powertrain === 'reev'} />}
    {platform === 'android' && <button type="button" className="btn accent widget-pin" onClick={pin}>
      添加 {size === 'small' ? '2×2' : columns + (large ? '×4' : '×2')} 到桌面
    </button>}
    {platform === 'ios' && <WidgetSyncStatus />}
    <SurfaceControlSettings key={'widget:' + scope} surface="widget" scope={scope} />
    {platform === 'android' && <ShortcutControlSettings shortcutsTo={'/quick-controls?from=widgets' + (fromMine ? '&entry=mine' : '')} />}
    <Row list icon="layout" title={platform === 'android' ? '手动添加指南' : '添加到桌面'} to="/widgets/guide" keepOrigin />
  </SettingsPage>;
}
