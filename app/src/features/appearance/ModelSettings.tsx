import { useState } from 'react';
import { useDemoPlug, useVehicleControls } from '../vehicle/controls';
import { useModelContext } from '../context';
import { demoWindows, normalizePlate, validPlate } from './modelParts';
import './modelSettings.css';

export function PlateSetting({ value, save }: { value: string; save: (value: string) => void }) {
  const [draft, setDraft] = useState(value);
  const plate = normalizePlate(draft);
  const valid = validPlate(plate);
  return <details className="model-option" onToggle={event => { if (!event.currentTarget.open) setDraft(value); }}>
    <summary>车牌<span>{value ? value.slice(0, 2) + ' · •••' + value.slice(-2) : '原厂铭牌'}</span></summary>
    <form onSubmit={event => {
      event.preventDefault();
      if (!valid) return;
      save(plate);
      setDraft(plate);
      event.currentTarget.closest('details')?.removeAttribute('open');
    }}>
      <p className="tiny muted">仅保存在本机，用于当前车辆的 3D 车模。可填写虚拟车牌。</p>
      <div className="model-plate-input">
        <input value={draft} onChange={event => setDraft(event.target.value)} maxLength={12} autoComplete="off"
          spellCheck={false} aria-label="车牌号码" placeholder="如 京AD12345" />
        <button disabled={!valid || value === plate} type="submit" className="btn primary sm">保存</button>
      </div>
      {plate && !valid && <p className="tiny muted">请输入 7 位或 8 位车牌，首位为省份简称，第二位为字母。</p>}
      {value && <button type="button" className="link" onClick={() => { setDraft(''); save(''); }}>恢复原厂铭牌</button>}
    </form>
  </details>;
}

const corners = ['左前', '右前', '左后', '右后'];
export function DemoParts() {
  const { settings, simulateParts, demoControlsReady } = useVehicleControls();
  const model = useModelContext();
  const plug = useDemoPlug();
  if (!simulateParts || !demoControlsReady) return null;
  const windows = demoWindows(settings);
  const doors = settings.demoDoors ?? [false, false, false, false];
  function park() {
    if (model.simulated && model.debug.driving) model.setDebug(s => ({ ...s, driving: false }));
  }
  const effects = [['trunk', '后备箱'], ['mirrorHeat', '后视镜加热'], ['demoDefrost', '风挡除霜'],
    ['demoBonnet', '前机盖'], ['demoLowBeam', '近光灯']] as const;
  return <details className="model-option">
    <summary>模拟车况<span>仅演示</span></summary>
    <div className="model-demo">
      <div className="tiny muted">仅改变演示车辆。实车只显示车辆已上报的状态。</div>
      <b>车门</b>
      <div className="model-toggles">{corners.map((corner, i) =>
        <button key={corner} aria-label={corner + '门'} aria-pressed={doors[i]} onClick={() => {
          if (!doors[i]) park();
          simulateParts({ demoDoors: doors.map((open, j) => j === i ? !open : open) });
        }}>{corner}</button>)}</div>
      <b>车窗开度</b>
      {windows.map((percent, i) => <label key={i}>{corners[i]}
        <input type="range" min={0} max={100} step={5} value={percent} aria-label={corners[i] + '车窗开度'} onChange={event => {
          const next = windows.map((amount, j) => j === i ? Number(event.target.value) : amount);
          const max = Math.max(...next);
          simulateParts({ demoWindows: next, window: max === 0 ? 'closed' : max <= 20 ? 'vent' : max <= 70 ? 'half' : 'full' });
        }} /><output>{percent}%</output>
      </label>)}
      <div className="model-toggles">
        {effects.map(([field, label]) => <button key={field} aria-pressed={!!settings[field]} onClick={() => {
          if ((field === 'trunk' || field === 'demoBonnet') && !settings[field]) park();
          simulateParts({ [field]: !settings[field] });
        }}>{label}</button>)}
        <button aria-pressed={plug.state !== 'unplugged'} onClick={() => {
          if (plug.state === 'unplugged') park();
          plug.choose(plug.state === 'unplugged' ? 'plugged' : 'unplugged');
        }}>充电枪</button>
      </div>
    </div>
  </details>;
}
