import { readSetting } from '../../data/localDatabase';
import { PreparationSchedules } from './PreparationSchedules';
import { loadPreparationPresets } from './PreparationPresets';
import { TimePicker } from '../../ui/Picker';
import { useEffect, useState } from 'react';
import { AppBar, Section, stamp, Switch, value } from '../../ui/components';
import { Icon } from '../../ui/Icon';
import { useModelContext } from '../context';
import { ManualTripCard } from '../records/ManualTripCard';
import { ControlNotice } from './commands';
import { CabinMap, chargeLabels, useCabinDraft, useVehicleControls } from './controls';
import { BatteryPreheat } from './BatteryPreheat';
import { useChargingConfig } from './chargeSchedules';
import { repeatLabel, WeekdaySelector } from './WeekdaySelector';
import { FanSlider, TemperatureSlider } from './ClimateSliders';
import { climatePresetIcon, manualClimateModes } from '../../data/cloud/climatePresets';
import { chargeControlReady, permitsChargeControl } from '../../data/cloud/chargeControl';
import type { ChargeControl } from '../../data/cloud/chargeControl';
import { amapVehicleScope, useAmapWeather } from './amapServices';
import { mapPoint } from './navigationDestination';

const chargeActions = {
  stopCharge: { title: '结束充电', icon: 'plug' },
  unlockChargeConnector: { title: '解锁充电枪', icon: 'unlock' },
} as const;

export function ClimatePage() {
  const m = useModelContext();
  return <ClimateControls key={m.profileScope + ':' + m.vehicleId} />;
}
function ClimateControls() {
  const model = useModelContext();
  const location = !model.simulated && !model.expired && model.canSee('location') ? model.current.location : null;
  const point = location && location.coordinate !== 'unknown' ? mapPoint(location) : null;
  const weather = useAmapWeather(point, amapVehicleScope(model.profileScope, model.vehicle), model.canResolveVehicleAddress);
  const c = useVehicleControls();
  const cabin = useCabinDraft();
  const settings = c.climate;
  const [schedule, setSchedule] = useState<ReturnType<typeof loadPreparationPresets>>();
  const [draft, setDraft] = useState<Partial<typeof settings>>({});
  const [chosenPreset, setChosenPreset] = useState<(typeof c.availablePresets)[number]>();
  const [power, setPower] = useState<boolean>();
  const [confirmedPreset, setConfirmedPreset] = useState<(typeof c.availablePresets)[number]>();
  const presetValues = confirmedPreset?.[2];
  const { climateTemp, climateFan } = model.current;
  const presetStillMatches = c.climateOn === true && presetValues !== undefined &&
    (climateTemp == null || climateTemp === presetValues.temp) && (climateFan == null || climateFan === presetValues.fan);
  // Live telemetry reports individual settings, but has no preset identifier.
  const activePreset = model.simulated ? settings.preset : presetStillMatches ? confirmedPreset?.[0] : undefined;
  useEffect(() => {
    if (!presetStillMatches && confirmedPreset) setConfirmedPreset(undefined);
  }, [confirmedPreset, presetStillMatches]);
  const values = { ...settings, ...chosenPreset?.[2], ...draft };
  const writable = model.cabin.action(170);
  const blocked = !!c.reason('climate');
  const temperature = model.vehicle?.hvac?.temperature ?? { min: 16, max: 32 };
  const fan = model.vehicle?.hvac?.fan ?? { min: 1, max: 7 };
  const reportedMode = c.climateOn ? (model.simulated ? settings.mode : model.current.climateMode) : null;
  const edited = Object.keys(draft).length > 0;
  const climateDirty = writable && (edited || !!chosenPreset || power !== undefined && power !== c.climateOn);
  const dirty = climateDirty || cabin.commands.length > 0;
  const displayPower = power ?? (chosenPreset || edited ? true : c.climateOn);
  const displayPreset = chosenPreset?.[0] ?? (!edited && displayPower ? activePreset : undefined);
  function edit<K extends keyof typeof settings>(key: K, value: (typeof settings)[K]) {
    const next = { ...chosenPreset && { temp: chosenPreset[2].temp, fan: chosenPreset[2].fan }, ...draft, [key]: value };
    setChosenPreset(undefined);
    setPower(undefined);
    if ((key === 'mode' ? reportedMode : settings[key]) === value) delete next[key];
    setDraft(next);
  }
  const target = draft.temp ?? chosenPreset?.[2].temp ?? c.targetTemp;
  const auto = model.cabin.fanControl === 'auto';
  const manual = model.cabin.fanControl === 'manual';
  const manualFan = manual && fan.min < fan.max;
  function apply() {
    const commands = [...cabin.commands];
    if (climateDirty) {
      const description = [values.temp + '℃', auto ? '自动空调' : manualClimateModes.find(m => m[0] === values.mode)?.[1],
        manualFan && '风量 ' + values.fan + ' 档'].filter(Boolean).join(' · ');
      const climate = chosenPreset ? c.presetCommand(chosenPreset) : power !== undefined ? c.powerCommand(power) : c.climateCommand(draft, description);
      commands.unshift({ ...climate, onComplete: () => {
        if (!model.simulated) setConfirmedPreset(chosenPreset);
        setDraft({}); setPower(undefined); setChosenPreset(undefined);
      } });
    }
    c.askSettings(commands);
  }
  function openSchedule() {
    const key = 'preparation-presets:' + model.profileScope + ':' + model.vehicleId;
    setSchedule(loadPreparationPresets(readSetting(key, null), model.vehicle));
  }
  const scheduleAllowed = model.cabin.action(361);
  const hasCabin = c.hasComfort || model.cabin.fridge('front') || model.cabin.fridge('rear');
  const inside = <span className="climate-inside num">{model.current.inside == null ? '—' : model.current.inside}<small>℃</small></span>;
  return <><AppBar back="/home" className="climate-bar" title={<>
    <span className="sr-only">{model.name} · 空调</span>
    {weather ? <span className="climate-readings">
      <span>{inside}<span className="sub">车内温度</span></span>
      <span className="climate-weather" aria-label={'室外 ' + weather.temperature + '℃ ' + weather.weather}>
        <span className="climate-inside num">{weather.temperature}<small>℃</small></span>
        <span className="sub">{weather.weather}{weather.cached && <time dateTime={new Date(weather.at).toISOString()}>
          {' · ' + new Date(weather.at).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit' })}
        </time>}</span>
      </span>
    </span> : inside}
  </>} sub={weather ? undefined : '车内温度'} action={scheduleAllowed && <button className="climate-schedule" disabled={!!c.reason('prepareSchedule')}
    onClick={openSchedule}>预约备车</button>} />
    <div className="page no-nav climate-page">
      <ControlNotice />
      {hasCabin && <section className="climate-cabin" data-rows={model.cabin.rows} data-adjustable={writable || c.cabinWritable}
        data-editing={dirty} aria-label="座舱舒适控制"><CabinMap draft={cabin} /></section>}
      <section className="climate-deck" aria-label="空调设置" data-writable={writable} data-cabin={hasCabin}>
        <TemperatureSlider reading={target} value={values.temp} range={temperature} disabled={blocked}
          onChange={writable ? temp => edit('temp', temp) : undefined} />
        {writable ? <>
          {manualFan && <FanSlider range={fan} value={values.fan} disabled={blocked} onChange={v => edit('fan', v)} />}
          <div className="climate-quick" role="group" aria-label="常用空调控制">
            <button type="button" aria-label="空调电源" aria-pressed={displayPower ?? undefined} disabled={blocked}
              onClick={() => {
                const next = !displayPower;
                setPower(next !== c.climateOn ? next : undefined); setDraft({}); setChosenPreset(undefined);
              }}><i><Icon name="climateFan" size={25} /></i><span>{c.climateOn == null ? '空调状态未知' : '空调'}</span></button>
            {manual && manualClimateModes.map(([mode, label, icon]) => <button type="button" key={mode}
              aria-pressed={displayPower === true && (draft.mode ?? reportedMode) === mode} disabled={blocked} onClick={() => edit('mode', mode)}>
              <i><Icon name={icon} size={25} /></i><span>{label}</span></button>)}
            {c.availablePresets.map(p => <button type="button" key={p[2].mode} aria-pressed={displayPreset === p[0]}
              disabled={blocked} onClick={() => {
                setChosenPreset(chosenPreset === p ? undefined : p); setPower(undefined); setDraft({});
              }}><i><Icon name={climatePresetIcon(p)} size={25} /></i><span>{p[0]}</span></button>)}
          </div>
        </> : <p className="climate-caption">空调{c.climateOn == null ? '状态未知' : c.climateOn ? '已开启' : '已关闭'} · 只读</p>}
        {dirty && <div className="climate-send-dock">
          <button type="button" className="btn secondary climate-send" disabled={!!c.reason() || climateDirty && blocked} onClick={apply}>
            {cabin.commands.length ? '发送座舱设置' : '发送空调设置'}
          </button>
        </div>}
      </section>
    </div>
    {schedule && scheduleAllowed && <PreparationSchedules presets={schedule.presets} selected={schedule.selected} close={() => setSchedule(undefined)} />}
  </>;
}

export function ChargingPage() {
  const model = useModelContext();
  const { current, simulated } = model;
  const c = useVehicleControls();
  const s = c.settings;
  const blocked = !!c.reason('charge');
  const [limit, setLimit] = useState<number | null>(null);
  const [draftSchedule, setSchedule] = useState<{ schedule?: boolean; start?: string; end?: string; days?: number[] }>({});
  const chargingConfig = useChargingConfig();
  const plan = chargingConfig.data;
  const storedLimit = simulated ? s.limit : plan?.percent ?? null;
  const shownLimit = limit ?? storedLimit;
  const health = simulated ? s.health : model.canSee('control') ? current.healthCharging : null;
  const scheduled = simulated ? s.schedule : plan?.enabled ?? null;
  const saved = { schedule: scheduled, start: simulated ? s.start : plan?.beginTime ?? '',
    end: simulated ? s.end : plan?.endTime ?? '', days: simulated ? s.days : plan?.days ?? null };
  const schedule = { ...saved, ...draftSchedule };
  const scheduleDisabled = blocked || scheduled === null || storedLimit === null;
  const scheduleChanged = schedule.schedule !== scheduled || schedule.start !== saved.start || schedule.end !== saved.end ||
    schedule.days?.join(',') !== saved.days?.join(',');
  const scheduleDescription = [schedule.start + '–' + schedule.end, schedule.days && repeatLabel(schedule.days)].filter(Boolean).join(' · ');
  function confirmLimit() {
    if (limit !== null && storedLimit !== null && limit !== storedLimit && !blocked) c.charging({ limit }, '将充电上限设为 ' + limit + '%');
    setLimit(null);
  }
  const radius = 62, circumference = 2 * Math.PI * radius;
  const chargeState = current.charging;
  const temperature = current.batteryTemperature;
  const title = current.chargeStatusCode === 6 && chargeState === 'plugged' ? '充电已暂停' :
    current.chargeStatusCode === 3 ? '充电故障' :
    chargeState === 'unplugged' ? '未连接充电枪' : chargeState === 'plugged' ? '等待充电' : chargeLabels[chargeState];
  const kind: ChargeControl = chargeState === 'charging' ? 'stopCharge' : 'unlockChargeConnector';
  const action = model.vehicle && (simulated || model.client) && model.canSee('control') &&
    permitsChargeControl(model.vehicle, kind) && chargeControlReady(kind, current) ? chargeActions[kind] : null;
  function controlCharging() {
    if (!action) return;
    const stopping = kind === 'stopCharge';
    void c.ask({ kind, title: action.title, icon: action.icon, remote: { kind },
      description: stopping ? '车辆将结束本次充电。' : '解锁后请在 60 秒内拔出充电枪。',
      apply: () => model.setDebug(state => stopping ? { ...state, charging: 'plugged', chargeStopped: true } : { ...state, chargeUnlocked: true }),
      onComplete: stopping ? undefined : () => model.setToast('充电枪已解锁，请在 60 秒内拔枪'),
    });
  }
  return <><AppBar title="充电" back="/home" /><div className="page no-nav charging-settings">
    <ControlNotice />
    <div className="card charging-status"><div className="between"><div><b>{title}</b>
      {current.power !== null && chargeState === 'charging' && <div className="tiny muted">{value(current.power, 1)} kW</div>}</div>
      {action ? <button type="button" className="btn secondary sm charge-status-action" disabled={!!c.reason(kind)}
        onClick={controlCharging}><Icon name={action.icon} size={15} />{action.title}</button> :
        chargeState === 'unplugged' ? <span className="pill">待机</span> :
          chargeState === 'plugged' && <span className="pill warn">已插枪</span>}</div>
      <div className="charge-status-body"><div className="ring"><svg viewBox="0 0 142 142"><circle cx="71" cy="71" r={radius} fill="none" stroke="var(--card-2)" strokeWidth="9" />
        <circle cx="71" cy="71" r={radius} fill="none" stroke="var(--accent)" strokeWidth="9" strokeLinecap="round"
          strokeDasharray={circumference} strokeDashoffset={circumference * (1 - Math.min(100, Math.max(0, current.soc ?? 0)) / 100)} /></svg>
        <div className="center"><b className="num">{value(current.soc)}{current.soc !== null && '%'}</b><span>当前电量</span></div></div>
      <div className="charge-readings">
        <div><span className="metric-label"><Icon name="route" size={14} />纯电续航</span><b className="num">{value(current.electricRange)} <small>km</small></b></div>
        <div><span className="metric-label"><Icon name="thermometer" size={14} />电池最低温</span>
          {temperature ? <><b className="num">{value(temperature.celsius, 1)} <small>°C</small></b>
            {!simulated && <small>{temperature.source === 'ha' ? 'HA 更新' : '车辆上报'} {stamp(temperature.at)}</small>}
            {temperature.heating && <small>上报时加热中</small>}</> :
            <b className="missing-reading">暂无读数</b>}</div>
      </div></div></div>
    <ManualTripCard charging />
    <Section title="充电上限">
      <div className="charge-limit"><input className="slide" type="range" min="50" max="100" step="5" value={shownLimit ?? 50}
        aria-label="充电上限" aria-valuetext={shownLimit === null ? '未知' : shownLimit + '%'} disabled={blocked || storedLimit === null} onChange={e => setLimit(e.target.valueAsNumber)}
        onPointerUp={confirmLimit} onKeyUp={confirmLimit} /><span className="num">{shownLimit === null ? '—' : shownLimit + '%'}</span></div>
      <div className="cRow"><span className="cIC"><Icon name="battery" size={18} /></span><span className="cL">健康充电</span>{health === null ? <span className="muted">—</span> :
        <Switch checked={health} label="健康充电" disabled={blocked} action={() => c.charging({ health: !health }, health ? '关闭健康充电' : '开启健康充电')} />}</div>
    </Section>
    <Section>
      <div className="cRow"><span className="cIC"><Icon name="clock" size={18} /></span><span className="cL">预约充电</span>{scheduled === null ? <span className="muted">—</span> :
        <Switch checked={schedule.schedule === true} label="预约充电" disabled={scheduleDisabled}
          action={() => setSchedule({ ...draftSchedule, schedule: !schedule.schedule })} />}</div>
      {schedule.schedule && <>
        <div className="schedule-grid"><label>开始<TimePicker aria-label="开始" value={schedule.start} disabled={scheduleDisabled} onValue={v => setSchedule({ ...draftSchedule, start: v })} /></label>
          <label>结束<TimePicker aria-label="结束" value={schedule.end} disabled={scheduleDisabled} onValue={v => setSchedule({ ...draftSchedule, end: v })} /></label></div>
        <WeekdaySelector days={schedule.days} label="充电重复日期" disabled={scheduleDisabled} change={days => setSchedule({ ...draftSchedule, days })} />
      </>}
      {(schedule.schedule || scheduleChanged) && <button className="btn secondary sm" disabled={!scheduleChanged || scheduleDisabled ||
        !!schedule.schedule && (!schedule.start || !schedule.end || schedule.days === null)}
        onClick={() => c.charging(schedule.schedule ? draftSchedule : { schedule: false }, schedule.schedule ? '保存预约充电' : '关闭预约充电',
          schedule.schedule ? scheduleDescription : undefined, () => setSchedule({}))}>保存预约</button>}
    </Section>
    <BatteryPreheat />
  </div></>;
}
export function DrivingLock() {
  return <><AppBar title="行驶中的控车限制" back="/home" /><div className="page no-nav">
    <Section title="安全限制"><p>行驶中仍可发送车门解锁和上锁指令。后备箱、车窗、空调、充电与寻车等远程操作需安全停车并挂入 P 挡后执行。</p></Section>
  </div></>;
}
