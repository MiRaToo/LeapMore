import { useMemo, useRef, useState } from 'react';
import { Seg } from '../../ui/components';
import { useDemoPlug, useVehicleControls } from '../vehicle/controls';
import { useModelContext } from '../context';
import { demoWindows } from './modelParts';
import { plateBackground, validPlate, type Plate } from './plate';
import { usePlateTexture } from './usePlateTexture';
import { photoData } from './localPhoto';
import './modelSettings.css';

type PlateProps = { value: Plate | null; save: (value: Plate | null) => Promise<void> };
const styles = { blue: '蓝牌', green: '绿牌', image: '自定义底图' };

export function PlateSetting({ value, save }: PlateProps) {
  const [open, setOpen] = useState(false);
  const details = useRef<HTMLDetailsElement>(null);
  return <details ref={details} className="model-option" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>车牌<span>{value ? styles[value.kind] : '原厂铭牌'}</span></summary>
    {open && <PlateEditor value={value} save={async next => {
      await save(next);
      if (details.current) details.current.open = false;
    }} />}
  </details>;
}

function PlateEditor({ value, save }: PlateProps) {
  const [kind, setKind] = useState<Plate['kind']>(value?.kind ?? 'green');
  const [text, setText] = useState(value?.text ?? '');
  const [source, setSource] = useState<HTMLImageElement>();
  const [crop, setCrop] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const image = useMemo(() => source ? plateBackground(source, crop)
    : value?.kind === 'image' ? value.image : '', [source, crop, value]);
  const draft = useMemo<Plate>(() => kind === 'image' ? { kind, image, text } : { kind, text }, [kind, image, text]);
  const preview = usePlateTexture(draft);
  async function select(image: File) {
    setBusy(true);
    setError('');
    try {
      const img = new Image();
      img.src = await photoData(image);
      await img.decode();
      setSource(img);
      setCrop(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : '无法打开图片，请重新选择。');
    } finally { setBusy(false); }
  }
  async function commit(next: Plate | null) {
    if (busy) return;
    setBusy(true);
    try { await save(next); }
    catch { setError('车牌保存失败，请检查本机剩余空间。'); }
    finally { setBusy(false); }
  }
  return <form className="plate-editor" onSubmit={event => {
    event.preventDefault();
    if (validPlate(draft)) void commit(draft);
  }}>
    <Seg label="车牌样式" options={[['blue', '蓝牌'], ['green', '绿牌'], ['image', '自定义底图']]} current={kind}
      disabled={busy} choose={next => { setKind(next); setError(''); }} />
    {preview && <img className="model-plate-preview" src={preview} alt="车牌预览" />}
    {kind === 'image' && <>
      <input hidden type="file" ref={file} accept="image/*" aria-label="导入车牌底图" onChange={event => {
        const selected = event.target.files?.[0];
        event.target.value = '';
        if (selected) void select(selected);
      }} />
      <button type="button" className="btn secondary sm" disabled={busy} onClick={() => file.current?.click()}>
        {image ? '更换底图' : '选择底图'}
      </button>
      {source && <Seg label="图片适配" options={[[0, '完整显示'], [1, '居中铺满']]}
        current={crop ? 1 : 0} choose={next => setCrop(next === 1)} />}
    </>}
    <div className="model-plate-input">
      <input value={text} onChange={event => setText(event.target.value)} autoComplete="off"
        autoCapitalize="off" autoCorrect="off" spellCheck={false} aria-label="车牌文字"
        placeholder={kind === 'image' ? '输入文字，留空仅显示底图' : '输入任意文字'} />
      <button disabled={busy || !preview} type="submit" className="btn primary sm">保存</button>
    </div>
    {error && <p role="alert" className="tiny">{error}</p>}
    <div className="plate-footer"><span className="tiny muted">仅保存在本机，按车辆设置</span>
      {value && <button type="button" className="link" disabled={busy} onClick={() => void commit(null)}>恢复原厂铭牌</button>}
    </div>
  </form>;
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
      <div className="model-toggles model-effects">
        {effects.map(([field, label]) => <button key={field} aria-pressed={!!settings[field]} onClick={() => {
          if ((field === 'trunk' || field === 'demoBonnet') && !settings[field]) park();
          simulateParts({ [field]: !settings[field] });
        }}>{label}</button>)}
      </div>
      <b>充电枪</b>
      <Seg label="模拟充电枪状态" options={[['unplugged', '未插枪'], ['plugged', '已插枪'], ['charging', '充电中'], ['done', '已充满']]}
        current={plug.state === 'stopped' ? 'plugged' : plug.state} choose={next => {
          if (next !== 'unplugged') park();
          plug.choose(next);
        }} />
    </div>
  </details>;
}
