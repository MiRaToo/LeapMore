import { useId, useState } from 'react';
import type { CSSProperties, RefObject } from 'react';
import { isPressureReading } from '../../data/tirePressure';
import type { TireProjection } from '../appearance/tireView';
import { Icon } from '../../ui/Icon';
import { Sheet, value } from '../../ui/components';
import { useModelContext } from '../context';
import './tires.css';

const positions = ['左前', '右前', '左后', '右后'];
const labels = { normal: '', low: '偏低', high: '偏高', missing: '未上报' };
type PressureState = keyof typeof labels;

function pressureState(reading: number | null, min: number, max: number): PressureState {
  return reading == null ? 'missing' : reading < min ? 'low' : reading > max ? 'high' : 'normal';
}

function PressureStatus({ states, preview = false }: { states: PressureState[]; preview?: boolean }) {
  const outside = states.filter(s => s === 'low' || s === 'high').length;
  const missing = states.filter(s => s === 'missing').length;
  const state = outside ? (states.includes('high') ? 'high' : 'low') : missing ? 'missing' : 'normal';
  const message = outside ? outside + (preview ? ' 个轮胎将触发提醒' : ' 个轮胎超出范围') :
    missing === positions.length ? '暂无胎压数据' : missing ? '胎压未完整上报' : '均在提醒范围内';
  return <span className="pressure-status" data-pressure-state={state} role="status">
    <Icon name={outside ? 'alert' : missing ? 'info' : 'check'} size={15} />{message}
  </span>;
}

function TopView({ states }: { states: PressureState[] }) {
  const id = useId();
  return <svg className="tire-car" viewBox="0 0 128 240" role="img" aria-label="车辆顶视图，车头朝上">
    <defs>
      <linearGradient id={id + '-body'}>
        <stop stopColor="#889baa" /><stop offset=".09" stopColor="#d6e0e9" />
        <stop offset=".25" stopColor="#f6f9fc" /><stop offset=".65" stopColor="#e7eef5" />
        <stop offset=".9" stopColor="#c2cedb" /><stop offset="1" stopColor="#8597aa" />
      </linearGradient>
      <linearGradient id={id + '-glass'} x2=".48" y2="1">
        <stop stopColor="#637d94" /><stop offset=".44" stopColor="#2d4357" /><stop offset="1" stopColor="#172b3f" />
      </linearGradient>
    </defs>
    {states.map((state, index) => <g key={index} className="tire-wheel" data-pressure-state={state}
      transform={'translate(' + (index % 2 ? 111 : 17) + ' ' + (index < 2 ? 60 : 180) + ')'}>
      <rect x="-5" y="-16" width="10" height="32" rx="4" fill="currentColor" />
    </g>)}
    <g strokeLinejoin="round" strokeLinecap="round">
      <path fill="#44596b" d="M22 74Q10 75 6 84Q5 89 12 87L22 84M106 74Q118 75 122 84Q123 89 116 87L106 84"/>
      <path fill={`url(#${id}-body)`} stroke="#8296a9" strokeWidth="1.4"
        d="M64 6Q90 6 99 15Q108 24 109 48L111 188Q111 220 102 227Q95 234 64 234Q33 234 26 227Q17 220 17 188L19 48Q20 24 29 15Q38 6 64 6Z"/>
      <path d="M27 31Q29 16 64 16Q99 16 101 31L88 22H40Z" fill="#53697d"/>
      <path d="M28 26 39 20Q64 16 89 20L100 26" fill="none" stroke="#ecfcff" strokeWidth="3"/>
      <path d="M32 35 38 56M96 35 90 56M26 91V164M102 91V164" stroke="#8296aa" opacity=".55" fill="none"/>
      <path fill={`url(#${id}-glass)`} d="M26 70Q64 48 102 70L92 100Q64 94 36 100ZM36 174Q64 179 92 174L98 201Q64 210 30 201Z"/>
      <path fill="#33485d" d="M25 79 33 104V165L25 187ZM103 79 95 104V165L103 187Z"/>
      <rect x="37" y="102" width="54" height="68" rx="8" fill={`url(#${id}-glass)`}/>
      <path d="M39 107Q39 104 46 104H89L39 142Z" fill="#c1daeb" opacity=".16"/>
      <path d="M34 108V159M94 108V159M30 208Q64 214 98 208" stroke="#fff" strokeWidth="2" fill="none"/>
      <path d="M26 213 36 219Q64 223 92 219L102 213" stroke="#944b53" strokeWidth="4" fill="none"/>
      <path d="M27 212 37 218Q64 222 91 218L101 212" stroke="#ff9291" strokeWidth="2" fill="none"/>
    </g>
  </svg>;
}

function PressureField({ title, amount, invalid, update }: {
  title: string; amount: string; invalid: boolean; update: (next: string) => void;
}) {
  const id = useId();
  const number = Number(amount);
  const adjust = (delta: number) => update(String(Math.max(1, Math.round(number) + delta)));
  return <div className="pressure-field">
    <label htmlFor={id}>{title}</label>
    <div className="pressure-stepper">
      <button type="button" aria-label={'降低' + title} disabled={number <= 1} onClick={() => adjust(-1)}><Icon name="minus" size={17} /></button>
      <input id={id} type="number" aria-label={title + '（kPa）'} aria-invalid={invalid}
        inputMode="numeric" min={1} step={1} value={amount} onChange={e => update(e.currentTarget.value)} />
      <small>kPa</small>
      <button type="button" aria-label={'提高' + title} disabled={number >= Number.MAX_SAFE_INTEGER} onClick={() => adjust(1)}><Icon name="plus" size={17} /></button>
    </div>
  </div>;
}

export function Tires({ area, wheels }: {
  area: RefObject<HTMLDivElement>; wheels: TireProjection | null | undefined;
}) {
  const { current, tireRange, setTireRange } = useModelContext();
  const [draft, setDraft] = useState<{ min: string; max: string }>();
  const readings = positions.map((_, index) => {
    const reading = current.tires[index];
    return isPressureReading(reading) ? reading : null;
  });
  const states = readings.map(n => pressureState(n, tireRange.min, tireRange.max));
  const min = Number(draft?.min), max = Number(draft?.max);
  const lowValid = Number.isSafeInteger(min) && min > 0;
  const highValid = Number.isSafeInteger(max) && max > 0;
  const valid = lowValid && highValid && min < max;
  const changed = min !== tireRange.min || max !== tireRange.max;
  const close = () => setDraft(undefined);
  // null means use the schematic. While the camera moves, keep the labels hidden.
  const axes = wheels && {
    '--axle-left': 100 * wheels.left + '%', '--axle-right': 100 * wheels.right + '%',
    '--axle-front': 100 * wheels.front + '%', '--axle-rear': 100 * wheels.rear + '%',
  } as CSSProperties;
  const range = tireRange.min + '–' + tireRange.max + ' kPa';
  return <section className="tire-overview" id="home-tires" aria-label="四轮胎压">
    <div className="sr-only"><PressureStatus states={states} /></div>
    <div className="tire-diagram" ref={area} style={axes || undefined}
      data-view={wheels === null ? 'diagram' : wheels ? 'model' : 'moving'}>
      {wheels === null && <TopView states={states} />}
      {positions.map((label, index) => {
        const reading = readings[index], state = states[index];
        const alert = state === 'low' || state === 'high';
        return <div className={'tire tire-point tire-' + index} key={label} data-pressure-state={state}
          data-pressure-alert={alert || undefined} role="group" aria-label={label + '轮，' + (reading == null ?
            '未上报' : value(reading) + ' kPa' + (alert ? '，' + labels[state] : ''))}>
          <div className="tire-reading" aria-hidden="true">
            {reading == null ? <span className="tire-unknown">未上报</span> :
              <b className="num">{value(reading)}<span>kPa</span></b>}
            {alert && <small>{labels[state]}</small>}
          </div>
        </div>;
      })}
    </div>
    <button type="button" className="tire-footer" aria-label="设置范围" aria-description={range} aria-haspopup="dialog"
      onClick={() => setDraft({ min: String(tireRange.min), max: String(tireRange.max) })}>
      提醒范围<small>{range}</small><Icon name="edit" size={14} /></button>
    {draft && <Sheet title="胎压提醒范围" close={close} back={close} showClose>
      <form className="tire-range" onSubmit={e => {
        e.preventDefault();
        if (valid && changed) { setTireRange({ min, max }); setDraft(undefined); }
      }}>
        <PressureField title="最低胎压" amount={draft.min} invalid={!lowValid || highValid && min >= max}
          update={next => setDraft({ ...draft, min: next })} />
        <PressureField title="最高胎压" amount={draft.max} invalid={!highValid || lowValid && min >= max}
          update={next => setDraft({ ...draft, max: next })} />
        {valid ? <PressureStatus states={readings.map(n => pressureState(n, min, max))} preview /> :
          <span className="pressure-status" data-pressure-state="high" role="status">
            <Icon name="alert" size={15} />{lowValid && highValid ? '最低胎压需小于最高胎压。' : '请输入大于零的整数。'}
          </span>}
        <p className="tiny muted">以车辆铭牌标注的冷胎压力为准。</p>
        <button type="submit" className="btn ink-button" disabled={!valid || !changed}>保存范围</button>
      </form>
    </Sheet>}
  </section>;
}
