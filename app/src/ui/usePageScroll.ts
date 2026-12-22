import { useLayoutEffect, useState } from 'react';
import type { RefObject } from 'react';
import { beginRefreshPull } from './PullToRefresh';

const reservedGestures = 'dialog, input, textarea, select, [role=slider], [data-dragging], .sliding-selector, ' +
  '.amap-drag, .appearance-controls, .model-orbit, .fan-btn, .trip-metrics-handle, .drive-grid, .energy-plot, .energy-card.editing';

export function usePageScroll(ref: RefObject<HTMLDivElement>, page: string, { hideNavigation, rebound, restoredTop, restoredHidden }: {
  hideNavigation: boolean; rebound: boolean; restoredTop?: number; restoredHidden?: boolean;
}) {
  const [hidden, setHidden] = useState(false);
  useLayoutEffect(() => {
    const viewport = ref.current;
    const content = viewport?.firstElementChild as HTMLElement | null;
    setHidden(hideNavigation && !!restoredHidden && !!restoredTop);
    const refreshable = page === '/home' || page === '/energy' || page.split('?')[0] === '/records';
    if (!viewport || !content || !hideNavigation && !rebound && !refreshable) return;
    // Restoring history must not count as a downward swipe and collapse the dock.
    let last = restoredTop ?? viewport.scrollTop, run = 0;
    let touch: { id: number; x: number; y: number; anchor: number } | null = null;
    let pull = 0;
    let refresh: ReturnType<typeof beginRefreshPull>;
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    function finishPull(released = false) {
      refresh?.finish(released);
      refresh = undefined;
      touch = null;
      pull = 0;
      content!.classList.remove('scroll-pulling');
      content!.style.removeProperty('--page-pull');
    }
    function resetPull() { finishPull(); }
    function follow(distance: number) {
      // Keep the same resistance at both scroll boundaries, with or without a refresh action.
      pull = distance / (3 + Math.abs(distance) / 36);
      content!.classList.add('scroll-pulling');
      content!.style.setProperty('--page-pull', `0 ${pull}px`);
    }
    function scroll() {
      const top = Math.max(0, viewport!.scrollTop);
      const delta = top - last;
      const bottom = Math.max(0, viewport!.scrollHeight - viewport!.clientHeight);
      const clampedToBottom = last > bottom + 1 && top >= bottom - 1;
      last = top;
      if (top < 12) { run = 0; setHidden(false); return; }
      // Reclaiming the dock space can clamp the scroll position without an upward gesture.
      if (clampedToBottom) { run = 0; return; }
      if (!delta) return;
      run = Math.sign(run) === Math.sign(delta) ? run + delta : delta;
      if (run > 35 && top > 60) { setHidden(true); run = 0; }
      if (run < -18) { setHidden(false); run = 0; }
    }
    function start(event: TouchEvent) {
      if (event.touches.length !== 1 || !(event.target instanceof Element) || event.target.closest(reservedGestures) ||
        document.querySelector('dialog[open]')) {
        resetPull(); return;
      }
      // Never turn a scroll that merely reached the top into a refresh.
      refresh = refreshable && viewport!.scrollTop <= 1 ? beginRefreshPull(viewport!) : undefined;
      if (!refresh && (motion.matches || !rebound)) return;
      const point = event.touches[0];
      touch = { id: point.identifier, x: point.clientX, y: point.clientY, anchor: point.clientY };
    }
    function move(event: TouchEvent) {
      if (!touch || event.touches.length !== 1) { if (touch) resetPull(); return; }
      const point = event.touches[0];
      const dy = point.clientY - touch.y;
      if (point.identifier !== touch.id || Math.abs(point.clientX - touch.x) > Math.max(8, Math.abs(dy))) { resetPull(); return; }
      if ((event.target as Element).closest('[data-dragging]') || event.defaultPrevented) { resetPull(); return; }
      if (refresh) {
        if (dy < -6 || viewport!.scrollTop > 1) {
          refresh.finish(false);
          refresh = undefined;
          if (pull) follow(0);
        } else {
          if (dy > 6 && event.cancelable) event.preventDefault();
          if (!motion.matches && (dy > 0 || pull)) follow(Math.max(0, dy));
          refresh.move(Math.max(0, dy));
          return;
        }
      }
      if (!rebound || motion.matches) return;
      const distance = point.clientY - touch.anchor;
      const canPull = distance > 0 && viewport!.scrollTop <= 1 || distance < 0 &&
        viewport!.scrollHeight - viewport!.clientHeight - viewport!.scrollTop <= 1;
      if (!canPull) {
        touch.anchor = point.clientY;
        if (!pull) return;
      }
      follow(canPull ? distance : 0);
    }
    function end(event: TouchEvent) {
      finishPull(!event.touches.length && event.changedTouches[0]?.identifier === touch?.id &&
        !event.defaultPrevented && !document.hidden && viewport!.scrollTop <= 1 && !document.querySelector('dialog[open]'));
    }
    if (hideNavigation) viewport.addEventListener('scroll', scroll, { passive: true });
    if (rebound || refreshable) {
      viewport.addEventListener('touchstart', start, { passive: true });
      viewport.addEventListener('touchmove', move, { passive: !refreshable });
      viewport.addEventListener('touchend', end, { passive: true });
      viewport.addEventListener('touchcancel', resetPull, { passive: true });
      window.addEventListener('blur', resetPull);
      document.addEventListener('visibilitychange', resetPull);
    }
    return () => {
      resetPull();
      viewport.removeEventListener('scroll', scroll);
      viewport.removeEventListener('touchstart', start);
      viewport.removeEventListener('touchmove', move);
      viewport.removeEventListener('touchend', end);
      viewport.removeEventListener('touchcancel', resetPull);
      window.removeEventListener('blur', resetPull);
      document.removeEventListener('visibilitychange', resetPull);
    };
  }, [ref, page, hideNavigation, rebound, restoredTop, restoredHidden]);
  return hideNavigation && hidden;
}
