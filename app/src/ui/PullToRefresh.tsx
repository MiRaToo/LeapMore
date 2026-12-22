import { useRef, useState } from 'react';
import { Icon } from './Icon';
import './pullToRefresh.css';

// The active page owns the operation. The scroll viewport drives its indicator
// directly so moving a finger never re-renders the vehicle or the record list.
export function PullToRefresh({ enabled, refreshing, onRefresh, label }: {
  enabled: boolean; refreshing: boolean; onRefresh: () => Promise<unknown> | void; label: string;
}) {
  const running = useRef(false);
  const [pending, setPending] = useState(false);
  async function refresh() {
    if (!enabled || running.current || refreshing) return;
    running.current = true;
    setPending(true);
    try { await onRefresh(); }
    finally { running.current = false; setPending(false); }
  }
  if (!enabled) return null;
  return <div className="pull-refresh" data-pending={pending || undefined}>
    <button type="button" className="sr-only" data-pull-refresh aria-label={label}
      aria-busy={pending || refreshing} disabled={pending || refreshing} onClick={() => void refresh()}>{label}</button>
    <span aria-hidden="true" className="pull-indicator"><Icon name="refresh" size={19} /></span>
    <span className="sr-only" role="status">{pending && '正在' + label}</span>
  </div>;
}

export function beginRefreshPull(viewport: HTMLElement) {
  const button = viewport.querySelector<HTMLButtonElement>('button[data-pull-refresh]:enabled');
  const indicator = button?.parentElement?.querySelector('.pull-indicator');
  if (!button || !(indicator instanceof HTMLElement)) return;
  const threshold = 84;
  let ready = false;
  return {
    move(distance: number, reduced: boolean) {
      ready = distance >= threshold;
      indicator.dataset.pull = ready ? 'ready' : 'dragging';
      const progress = Math.min(distance / threshold, 1);
      indicator.style.opacity = String(Math.min(progress * 1.7, 1));
      if (!reduced) {
        const y = 42 * progress + Math.min(12, Math.max(0, distance - threshold) / 6);
        indicator.style.transform = `translate(-50%, ${y - 42}px) rotate(${(progress - 1) * 225}deg)`;
      }
    },
    finish(released: boolean) {
      delete indicator.dataset.pull;
      indicator.style.removeProperty('opacity');
      indicator.style.removeProperty('transform');
      if (released && ready && button.isConnected && !button.disabled && viewport.contains(button)) button.click();
    },
  };
}
