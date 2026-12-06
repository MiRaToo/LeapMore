import { Fragment, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent, ReactNode } from 'react';
import { useIosGlassNavigation } from './useIosGlassNavigation';
import { WebGlassRefraction } from './WebGlassRefraction';

export function SlidingSelector({ options, optionLabels, selected, change, label, nav, experimentalGlass = false, concealed = false, dark = false }: {
  options: ReactNode[]; optionLabels?: readonly string[]; selected: number; change: (index: number) => void; label: string; nav?: boolean; concealed?: boolean;
  dark?: boolean; experimentalGlass?: boolean;
}) {
  const rail = useRef<HTMLDivElement>(null);
  useIosGlassNavigation(rail, !!nav && experimentalGlass && !concealed, dark, change, experimentalGlass);
  const pointer = useRef<{ id: number; x: number; y: number; left: number; width: number; dragging: boolean } | null>(null);
  const [preview, setPreview] = useState<number | null>(null);
  const suppress = useRef(false);
  const clamp = (index: number) => Math.max(0, Math.min(options.length - 1, index));
  const wrap = (index: number) => (index + options.length) % options.length;
  const visual = nav && !concealed ? preview ?? selected : selected;
  function cancel() {
    pointer.current = null;
    setPreview(null);
  }
  function move(event: PointerEvent<HTMLDivElement>) {
    const press = pointer.current;
    if (!nav || !press || press.id !== event.pointerId) return;
    const dx = Math.abs(event.clientX - press.x), dy = Math.abs(event.clientY - press.y);
    if (!press.dragging) {
      if (dy > dx && dy >= 8) { suppress.current = true; cancel(); return; }
      if (dx < 7) return;
      press.dragging = true;
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    setPreview(clamp((event.clientX - press.left) / press.width - .5));
  }
  return <div ref={rail} className={(nav ? 'tabbar' : 'record-tabs') + ' sliding-selector' + (experimentalGlass ? ' nav-glass nav-glass-experimental' : '') + (concealed ? ' nav-concealed' : '')}
    role={nav ? 'navigation' : 'tablist'} aria-label={label} aria-hidden={concealed || undefined} data-dragging={preview !== null || undefined}
    style={{ '--selection-count': options.length } as CSSProperties}
    onPointerDown={event => {
      if (!event.isPrimary || event.button !== 0 || concealed) return;
      const cell = event.currentTarget.querySelector('button')!.getBoundingClientRect();
      pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY, left: cell.left, width: cell.width, dragging: false };
      suppress.current = false;
    }}
    onPointerMove={move}
    onPointerCancel={event => { if (pointer.current?.id === event.pointerId) cancel(); }}
    onLostPointerCapture={event => { if (event.target === event.currentTarget && pointer.current?.id === event.pointerId) cancel(); }}
    onPointerUp={event => {
      const press = pointer.current;
      if (!press || press.id !== event.pointerId) return;
      const dx = event.clientX - press.x, dy = event.clientY - press.y;
      cancel();
      if (!press.dragging && (Math.abs(dx) < 36 || Math.abs(dx) < Math.abs(dy))) return;
      suppress.current = true;
      if (!concealed) change(nav ? clamp(Math.floor((event.clientX - press.left) / press.width)) : clamp(selected + Math.sign(dx)));
    }}
    onKeyDown={event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const index = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : wrap(selected + (event.key === 'ArrowRight' ? 1 : -1));
      change(index);
      event.currentTarget.querySelectorAll('button')[index]?.focus({ preventScroll: true });
    }}>
    {nav && experimentalGlass && <WebGlassRefraction bar={rail} dark={dark} />}
    {nav && <span className="tab-indicator" aria-hidden style={{ transform: `translateX(${preview === null ? `var(--nav-swipe-position, ${visual * 100}%)` : `${visual * 100}%`})` }} />}
    {options.map((text, i) => <Fragment key={i}>
      {!nav && i > 0 && <span className="record-tab-divider" aria-hidden="true">｜</span>}
      <button type="button" className={nav ? 'tab' : undefined} role={nav ? undefined : 'tab'}
      id={nav ? undefined : 'record-tab-' + i} aria-controls={nav ? undefined : 'record-panel'}
      aria-label={optionLabels?.[i]}
      data-highlighted={nav ? i === Math.round(visual) : undefined}
      aria-current={nav && i === selected ? 'page' : undefined} aria-selected={nav ? undefined : i === selected}
      tabIndex={!concealed && (nav || selected === i) ? 0 : -1} onClick={event => {
        if (!suppress.current || event.detail === 0) change(i);
        suppress.current = false;
      }}>{text}{experimentalGlass && <span aria-hidden="true">{optionLabels?.[i]}</span>}</button></Fragment>)}
  </div>;
}
