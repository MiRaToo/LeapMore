import { Capacitor } from '@capacitor/core';
import { useLayoutEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { capturePage } from './pageSnapshot';

const protectedControls = 'input, select, textarea, dialog, [role="slider"], [contenteditable], [data-no-swipe-back], .amap-view, .sample-timeline, .energy-plot, .model-orbit, .paint-picker, .wrap-editor, .trip-metrics-handle';
const excluded = `a, button:not(.location-favorites button), label, [role="button"], ${protectedControls}`;
const modalOpen = () => !!document.querySelector('dialog[open]');

export function visibleBackLink(root: ParentNode = document) {
  if (document.hidden || modalOpen()) return;
  const links = Array.from(root.querySelectorAll<HTMLAnchorElement>('a[data-page-back]')).filter(link =>
    !link.closest('[hidden], [inert], [aria-hidden="true"]') && link.getClientRects().length > 0
    && getComputedStyle(link).visibility === 'visible');
  return links.length === 1 ? links[0] : undefined;
}

type Snapshot = { page: HTMLElement; scrollTop: number; from: string; to: string; scope: string };
type TouchOrigin = { id: number; x: number; y: number };
type Drag = { touch?: TouchOrigin; dx: number; width: number; active: boolean; link: HTMLAnchorElement; href: string };

export function useSwipeBack(screen: RefObject<HTMLDivElement>, view: RefObject<HTMLDivElement>, route: string, scope: string, enabled: boolean) {
  const snapshot = useRef<Snapshot>();
  useLayoutEffect(() => {
    if (!screen.current || !view.current) return;
    const root = screen.current, front = view.current;
    if (snapshot.current?.to !== '#' + route || snapshot.current.scope !== scope) snapshot.current = undefined;
    let drag: Drag | undefined;
    let settling = false;
    let preview: HTMLElement | undefined;
    let animation: Animation | undefined;
    let resetTimer: number | undefined;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');

    function reset() {
      drag = undefined;
      settling = false;
      animation?.cancel();
      animation = undefined;
      window.clearTimeout(resetTimer);
      if (preview) {
        preview.remove();
        preview = undefined;
      }
      front.style.removeProperty('transform');
      root.classList.remove('swipe-back-previewing');
    }

    function capture(event: MouseEvent) {
      if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || !(event.target instanceof Element) || modalOpen()) return;
      const link = event.target.closest<HTMLAnchorElement>('a[href^="#/"]');
      if (!link || link.target || link.hasAttribute('download') || link.hasAttribute('data-page-back')) return;
      const href = link.hash;
      if (href === '#' + route || reduced.matches) return;
      // A DOM snapshot avoids mounting a second copy of a data-driven route.
      snapshot.current = { ...capturePage(root, front, 'swipe-back-snapshot'), from: '#' + route, to: href, scope };
    }

    function begin(touch?: TouchOrigin) {
      if (drag || settling) return;
      const link = visibleBackLink(root);
      const href = link?.getAttribute('href');
      if (link && href) drag = { touch, dx: 0, width: front.clientWidth, active: false, link, href };
      return drag;
    }

    function start(event: TouchEvent) {
      if (event.touches.length !== 1) { if (drag?.touch) reset(); return; }
      if (!(event.target instanceof Element) || event.target.closest(excluded)) return;
      const point = event.touches[0];
      const bounds = front.getBoundingClientRect();
      // Leave the system/legacy edge recognizers room to work independently.
      if (point.clientX - bounds.left < 32 || bounds.right - point.clientX < 32) return;
      begin({ id: point.identifier, x: point.clientX, y: point.clientY });
    }

    function canReturn(gesture: Drag) {
      return visibleBackLink(root) === gesture.link && gesture.link.getAttribute('href') === gesture.href;
    }

    function update(gesture: Drag, dx: number) {
      if (!gesture.active) {
        if (!canReturn(gesture)) { reset(); return; }
        gesture.active = true;
        const saved = snapshot.current;
        if (!reduced.matches && saved?.from === gesture.href) {
          preview = saved.page;
          root.append(preview);
          preview.querySelector<HTMLElement>('.app-view')?.scrollTo(0, saved.scrollTop);
        }
        if (!reduced.matches) root.classList.add('swipe-back-previewing');
      }
      gesture.dx = Math.max(0, Math.min(dx, gesture.width));
      if (!reduced.matches) front.style.transform = `translateX(${preview ? gesture.dx : Math.min(gesture.dx * .27, 56)}px)`;
    }

    function move(event: TouchEvent) {
      const gesture = drag, origin = gesture?.touch;
      if (!gesture || !origin) return;
      if (event.touches.length !== 1 || modalOpen()) { reset(); return; }
      const point = event.touches[0];
      if (point.identifier !== origin.id) return;
      const dx = point.clientX - origin.x, dy = Math.abs(point.clientY - origin.y);
      if (!gesture.active) {
        if (Math.max(Math.abs(dx), dy) < 12) return;
        if (dx < dy * 1.5 || dx < 12 || !event.cancelable || !canReturn(gesture)) { reset(); return; }
      }
      if (event.cancelable) event.preventDefault();
      update(gesture, dx);
    }

    function complete(ended: Drag, shouldReturn: boolean) {
      drag = undefined;
      const commit = shouldReturn && canReturn(ended);
      if (!preview) { reset(); if (commit) ended.link.click(); return; }
      settling = true;
      animation = front.animate([
        { transform: `translateX(${ended.dx}px)` },
        { transform: `translateX(${commit ? ended.width : 0}px)` },
      ], { duration: 160, easing: 'cubic-bezier(.23, 1, .32, 1)', fill: 'forwards' });
      animation.onfinish = () => {
        if (!commit || !canReturn(ended)) { reset(); return; }
        resetTimer = window.setTimeout(reset, 500);
        ended.link.click();
      };
    }

    function finish(event: TouchEvent) {
      const ended = drag, origin = ended?.touch;
      if (!ended || !origin) return;
      const point = Array.from(event.changedTouches).find(touch => touch.identifier === origin.id);
      const dx = point ? point.clientX - origin.x : 0;
      complete(ended, event.type === 'touchend' && !!point && ended.active
        && dx >= Math.min(112, ended.width * .28) && dx >= Math.abs(point.clientY - origin.y) * 1.5);
    }

    function nativeEdge(event: Event) {
      if (!('edgePhase' in event) || !('distance' in event)
        || typeof event.distance !== 'number' || !Number.isFinite(event.distance)) return;
      if (event.edgePhase === 'began') {
        if ('originX' in event && 'originY' in event && typeof event.originX === 'number' && typeof event.originY === 'number') {
          const viewport = window.visualViewport;
          const x = event.originX * (viewport?.width ?? window.innerWidth) + (viewport?.offsetLeft ?? 0);
          const y = event.originY * (viewport?.height ?? window.innerHeight) + (viewport?.offsetTop ?? 0);
          if (document.elementFromPoint(x, y)?.closest(protectedControls)) return;
        }
        const gesture = begin();
        if (gesture) update(gesture, event.distance);
      } else if (drag && !drag.touch) {
        if (!canReturn(drag)) { reset(); return; }
        if (event.edgePhase === 'moved') update(drag, event.distance);
        if (event.edgePhase === 'committed' || event.edgePhase === 'cancelled') complete(drag, event.edgePhase === 'committed');
      }
    }

    const onVisibilityChange = () => { if (document.hidden) reset(); };
    root.addEventListener('click', capture, true);
    const observer = enabled ? new MutationObserver(() => { if ((drag || settling) && modalOpen()) reset(); }) : undefined;
    observer?.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
    if (enabled) {
      if (Capacitor.getPlatform() === 'ios') window.addEventListener('leapmore:edgeback', nativeEdge);
      front.addEventListener('touchstart', start, { passive: true });
      front.addEventListener('touchmove', move, { passive: false });
      front.addEventListener('touchend', finish, { passive: true });
      front.addEventListener('touchcancel', finish, { passive: true });
    }
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('resize', reset);
    return () => {
      reset();
      observer?.disconnect();
      root.removeEventListener('click', capture, true);
      front.removeEventListener('touchstart', start);
      front.removeEventListener('touchmove', move);
      front.removeEventListener('touchend', finish);
      front.removeEventListener('touchcancel', finish);
      window.removeEventListener('leapmore:edgeback', nativeEdge);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('resize', reset);
    };
  }, [screen, view, route, scope, enabled]);
}
