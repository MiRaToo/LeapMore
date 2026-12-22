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
    <span aria-hidden="true" className="pull-indicator"><Icon name="refresh" size={17} /></span>
    <span className="sr-only" role="status">{pending && '正在' + label}</span>
  </div>;
}

export function beginRefreshPull(viewport: HTMLElement) {
  const button = viewport.querySelector<HTMLButtonElement>('button[data-pull-refresh]:enabled');
  const indicator = button?.parentElement?.querySelector('.pull-indicator');
  if (!button || !(indicator instanceof HTMLElement)) return;
  const reveal = 48, threshold = 84;
  let ready = false;
  return {
    move(distance: number) {
      ready = distance >= threshold;
      indicator.dataset.pull = ready ? 'ready' : 'dragging';
      const progress = Math.min(1, Math.max(0, (distance - reveal) / (threshold - reveal)));
      indicator.style.opacity = String(progress);
      indicator.style.setProperty('--pull-angle', `${(progress - 1) * 135}deg`);
    },
    finish(released: boolean) {
      delete indicator.dataset.pull;
      indicator.style.removeProperty('opacity');
      indicator.style.removeProperty('--pull-angle');
      if (released && ready && button.isConnected && !button.disabled && viewport.contains(button)) button.click();
    },
  };
}
