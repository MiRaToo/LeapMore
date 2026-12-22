import { memo, useEffect, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import { Capacitor } from '@capacitor/core';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { useModelContext, useVehicleRefreshing } from '../context';
import { ControlNotice } from './commands';
import { VehicleShortcuts, useVehicleControls } from './controls';
import { HomeFleet } from './HomeFleet';
import { VehicleControl } from './VehicleControl';
import { clock, stamp, value } from '../../ui/components';
import { ChildPageLink } from '../../ui/pageNavigation';
import { Icon } from '../../ui/Icon';
import { PullToRefresh } from '../../ui/PullToRefresh';
import { ChargePool, chargeLevel } from './ChargeDisplay';
import { homePlace, isToday, pressureBar } from './homeSummary';
import { mapPoint, positionAge } from './Location';
import { ParkingPhoto } from './ParkingPhoto';
import { VehicleMap, homeMapAnchor } from './AmapView';
import { amapVehicleScope, placeDistance, useAmapAddress } from './amapServices';
import { useChargingConfig, usePreheatSchedules } from './chargeSchedules';
import { SentryIndicator } from './Sentry';

import { HomeClimate } from './HomeClimate';
import { tireSummary } from '../../data/tirePressure';

function Battery({ percent, charging }: { percent: number | null; charging: boolean }) {
  return <span aria-hidden="true" className="home-battery" data-charging={charging || undefined}>
    <i style={{ width: chargeLevel(percent) + '%' }} />
    {charging && <Icon name="bolt" size={10} />}
  </span>;
}

const RangeSummary = memo(function RangeSummary({ range, soc, reev, fuel, charging }: {
  range: number | null; soc: number | null; reev: boolean; fuel: number | null; charging: boolean;
}) {
  return <Link className="home-range" to="/charging" aria-description="查看充电管理">
    <span className="energy-val"><span className="sr-only">续航</span>{value(range)}<i>km</i></span>
    <span className="soc-line">
      <Battery percent={soc} charging={charging} />
      <span><span className="sr-only">电量</span>{value(soc)}{soc !== null && '%'}</span>
    </span>
    {reev && <span className="fuel-line">
      <Icon name="fuelDrop" size={16} />
      <span><span className="sr-only">油量</span>{value(fuel)}{fuel !== null && '%'}</span>
    </span>}
  </Link>;
});

function RefreshVehicle({ active }: { active: boolean }) {
  const { refresh } = useModelContext();
  const refreshing = useVehicleRefreshing();
  return <PullToRefresh enabled={active} label="刷新车况" refreshing={refreshing} onRefresh={() => refresh(true)} />;
}

const HomeMap = memo(function HomeMap({ active, lat, lon, illustrated }: { active: boolean; lat: number; lon: number; illustrated: boolean }) {
  const { pathname } = useLocation();
  const keep = pathname === '/location' || active || Capacitor.getPlatform() === 'android' && ['/home', '/records', '/energy', '/mine'].includes(pathname);
  const [retained, setRetained] = useState(false);
  useEffect(() => {
    if (active || !keep) setRetained(active && keep);
  }, [active, keep]);
  if (!active && !(keep && retained)) return null;
  return <div className="home-mini-map"><VehicleMap active={active} lat={lat} lon={lon} height="100%" preview illustrated={illustrated} /></div>;
});

export function Home({ active, modelSlot, basicState, tires, toggleTires }: {
  active: boolean; modelSlot: RefObject<HTMLDivElement>; basicState: boolean;
  tires: ReactNode; toggleTires: () => void;
}) {
  const model = useModelContext();
  const c = useVehicleControls();
  const chargePlan = useChargingConfig(active);
  const { schedules: preheat } = usePreheatSchedules(active);
  const scheduled = model.canSee('control') && ((model.simulated ? c.settings.schedule : chargePlan.data?.enabled) || preheat.data?.some(plan => plan.enabled));
  const v = model.current;
  const [params, updateParams] = useSearchParams();
  function controls(open: boolean) {
    const next = new URLSearchParams(params);
    if (open) next.set('panel', 'control');
    else next.delete('panel');
    updateParams(next, { replace: true });
  }
  const pressure = tireSummary(model.current.tires, model.tireRange);
  const [picture, showPicture] = useState(false);
  useEffect(() => {
    if (!active) showPicture(false);
  }, [active]);
  const point = v.location && v.location.coordinate !== 'unknown' ? mapPoint(v.location) : null;
  const { data: locationAddress } = useAmapAddress(model.canResolveVehicleAddress ? point : null,
    active && model.canSee('location') && !model.simulated, amapVehicleScope(model.profileScope, model.vehicle));
  const nearby = point && model.canSee('location') && model.favorites.find(fav => fav.point && placeDistance(point, fav.point) <= 50);
  const mapTitle = nearby ? nearby.name : model.simulated && point ? '世纪公园' : homePlace(locationAddress);
  const level = chargeLevel(v.soc);
  const reev = v.powertrain === 'reev';
  const showPreviousState = !model.simulated && (model.scenario === 'offline' || model.scenario === 'stale');
  const updateTime = model.simulated ? (model.debug.updated ? clock(model.debug.updated) : '20:35') :
    isToday(v.at, Date.now()) ? clock(v.at) : stamp(v.at);
  const demoOffline = model.simulated && model.scenario === 'offline';
  const demoStale = model.simulated && model.scenario === 'stale';
  const stateLabel = demoOffline ? '车辆离线' : model.scenario === 'offline' ? '连接中断' : demoStale ? '数据可能过期' : v.driving == null ? '状态未知' : v.driving ? '行驶中' : '已驻车';
  const backend = model.mode === 'backend';
  const updateLabel = backend && model.scenario === 'stale' ? (v.reportedAt ? '上报延迟 · ' + updateTime : '上报时间未知') :
    backend && !v.at ? (model.cloudDiagnostics.stateStatus === 'pending' ? '正在读取车况' : '暂无车况') :
    demoOffline ? '缓存车况' : demoStale ? '38 分钟前' :
    showPreviousState ? (v.at ? '上次车况 · ' + updateTime : '暂无车况') : v.at || model.simulated ? '更新于 ' + updateTime : '暂无车况';
  const recoveryLabel = '正在重新读取车况' + (v.at ? ' · 上次更新 ' + updateTime : '');
  return <div className="home">
    <RefreshVehicle active={active} />
    <div className="hero" data-reev={reev || undefined} data-basic-state={basicState || undefined} data-tires={!!tires || undefined}>
      <header className="hero-top">
        <div className="hero-title">
          <HomeFleet key={model.profileScope + ':' + model.vehicleId} active={active} />
          {c.sentryActive && <span className="hero-sentry"><SentryIndicator /></span>}
          {model.scenario === 'pending' && <span className="pending-lock pill pending">待车端确认</span>}
        </div>
        <button type="button" className="hero-tire" aria-expanded={!!tires} aria-controls={tires ? 'home-tires' : undefined}
          aria-label={pressure.lowest === null ? '胎压，暂未上报' : '最低胎压 ' + pressureBar(pressure.lowest) + ' bar'}
          data-pressure-alert={pressure.alert || undefined} aria-description={pressure.alert ? '胎压异常' : undefined}
          onClick={toggleTires}>
          <Icon name="tirePressure" size={19} /><span>{pressureBar(pressure.lowest)} bar</span>
        </button>
      </header>
      <div className="hero-metrics">
        <RangeSummary range={v.range} soc={v.soc} reev={reev} fuel={v.fuel} charging={v.charging === 'charging'} />
        <div className="sub" role="status">
          <span className="hero-state" data-warn={model.scenario === 'stale' || model.scenario === 'offline' || undefined}>
            {stateLabel}
            <span className="lock-state" data-unlocked={c.locked === false || undefined}>
              {c.locked !== null && <Icon name={c.locked ? 'doorLock' : 'doorUnlock'} size={14} />}
              <span className={c.locked === null ? undefined : 'sr-only'}>{c.locked === null ? '锁状态未知' : c.locked ? '车门已锁' : '车门未锁'}</span>
            </span>
          </span>
          <span className="hero-charge">{c.chargeLabel === '状态未知' ? '插枪未知' : c.chargeLabel}</span>
          <span>{model.stateRecovering ? recoveryLabel : updateLabel}</span>
        </div>
      </div>
      <div className="home-model-slot" ref={modelSlot} aria-hidden="true" />
      {tires}
      {basicState && !tires && <section className="card backend-readings" aria-label="基础车况">
        <div className="backend-readings-head"><b>基础车况</b><ChildPageLink className="link" to="/vehicle-access">车图未授权</ChildPageLink></div>
        <dl>
          <div><dt>车窗</dt><dd>{v.windowOpen == null ? '—' : v.windowOpen ? '未关' : '已关'}</dd></div>
          <div><dt>后备箱</dt><dd>{v.trunkOpen == null ? '—' : v.trunkOpen ? '开启' : '已关'}</dd></div>
          <div><dt>空调</dt><dd>{v.climateOn == null ? '—' : v.climateOn ? '开启' : '关闭'}</dd></div>
          <div><dt>车内温度</dt><dd>{v.inside == null ? '—' : value(v.inside, 1) + '°C'}</dd></div>
        </dl>
      </section>}
      <VehicleShortcuts visible={active} />
    </div>
    <div className="home-cards">
      {!(model.stateRecovering && model.scenario === 'offline') && <ControlNotice />}
      <div className="grid2">
        <HomeClimate active={active} />
        {model.canSee('location') ? <div className="card map-card">
          <Link to="/location" className="home-map-link" aria-label="查看车辆位置">
            {point ? <HomeMap active={active} lat={point.lat} lon={point.lon}
              illustrated={model.simulated} /> : active && <div className="map-bg" />}
            <span className="map-top tile-title" title={locationAddress}><span className="map-title">{mapTitle}</span></span>
            <span className="map-time">{v.location ? positionAge(model, v.location.at) : '暂无定位'}</span>
            {point && <span className="map-pin" aria-hidden="true" style={{ left: 100 * homeMapAnchor.x + '%', top: 100 * homeMapAnchor.y + '%' }}><Icon name="carFill" size={19} /></span>}
          </Link>
          <div className="map-pills tile-actions"><button className="map-pill" aria-label="驻车照片" onClick={() => showPicture(true)}><span><Icon name="camera" size={18} />照片</span></button>
            {model.cabin.action(120) && <button className="map-pill" aria-label="鸣笛寻车" disabled={!!c.reason('find')} onClick={c.find}><span><Icon name="carHorn" size={18} />寻车</span></button>}
          </div></div> :
          <div className="card grant-card"><div className="confirm-ic"><Icon name="locate" /></div><b>车辆定位未授权</b>
            <ChildPageLink className="link" to="/vehicle-access">查看车辆授权</ChildPageLink>{model.cabin.action(120) && <button className="map-pill" disabled={!!c.reason('find')} onClick={c.find}>鸣笛寻车</button>}</div>}
      </div>
      <div className="home-entries" role="group" aria-label="车辆工具">
        <Link className="entry charge-pool" to="/charging" data-live={v.charging === 'charging'}
          data-fill={!level ? 'empty' : level === 100 ? 'full' : 'partial'}
          data-scheduled={scheduled || undefined} aria-description={scheduled ? '已开启充电或电池预热预约' : undefined}>
          <ChargePool level={level} />
          <Icon name="plug" size={23} /><span className="entry-title">充电管理</span>
        </Link>
        <button type="button" className="entry control-entry" aria-haspopup="dialog" onClick={() => controls(true)}>
          <Icon name="climatePresets" size={23} /><span className="entry-title">车辆控制</span>
        </button>
      </div>
      {model.mode === 'ha' && <div className="home-caption"><Link className="link" to="/login">登录零跑查看实时车况</Link></div>}
    </div>
    {active && params.get('panel') === 'control' && <VehicleControl close={() => controls(false)} />}
    {active && picture && <ParkingPhoto key={model.profileScope + ':' + model.vehicleId} close={() => showPicture(false)} />}
  </div>;
}
