import { useEffect, useRef } from 'react';

export function useCardReorder<Card extends string>(editing: boolean, move: (from: Card, to: Card) => void) {
  const page = useRef<HTMLDivElement>(null);
  const reorder = useRef(move);
  reorder.current = move;

  useEffect(() => {
    const panel = page.current;
    if (!editing || !panel) return;
    const viewport = panel.closest<HTMLElement>('.app-view');
    const reduce = matchMedia('(prefers-reduced-motion: reduce)');
    const animations = new Map<HTMLElement, Animation>();
    type Press = {
      card: HTMLElement; id: number; x: number; y: number; timer: number;
      slots: { card: HTMLElement; rect: DOMRect }[]; from: number; to: number;
      scrollTop: number; baseX: number; baseY: number;
      lastX: number; lastTime: number; tilt: number;
    };
    let press: Press | undefined;
    let frame = 0;
    let position = { x: 0, y: 0 };

    function animateOffset(card: HTMLElement, x: number, y: number, release?: Press) {
      if (reduce.matches || Math.abs(x) + Math.abs(y) < 0.5 && !release?.tilt) return;
      const slot = release?.slots[release.from].rect;
      const origin = release && slot ? (release.x - slot.left) + 'px ' + (release.y - slot.top) + 'px' : 'center';
      const animation = card.animate([
        { transformOrigin: origin, transform: 'translate3d(' + x + 'px,' + y + 'px,0) rotate(' + (release?.tilt ?? 0) + 'deg)' },
        { transformOrigin: origin, transform: 'translate3d(0,0,0)' }
      ], { duration: release ? 330 : 220, easing: release ? 'cubic-bezier(.2,1.28,.35,1)' : 'cubic-bezier(.2,.8,.24,1)' });
      animations.set(card, animation);
      animation.onfinish = () => { if (animations.get(card) === animation) animations.delete(card); };
    }

    // Preview the insertion with grid order. Measure only on a slot change, not every frame.
    function preview(p: Press, to: number) {
      if (to === p.to) return;
      const before = p.slots.map(({ card }) => card.getBoundingClientRect());
      p.to = to;
      p.slots.forEach(({ card }, i) => {
        animations.get(card)?.cancel();
        animations.delete(card);
        card.style.order = String(i === p.from ? 2 * to + Math.sign(to - p.from) : 2 * i);
      });
      p.card.style.transform = '';
      const after = p.slots.map(({ card }) => card.getBoundingClientRect());
      p.baseX = after[p.from].left - p.slots[p.from].rect.left;
      p.baseY = after[p.from].top - p.slots[p.from].rect.top + (viewport?.scrollTop ?? 0) - p.scrollTop;
      p.slots.forEach(({ card }, i) => {
        if (i !== p.from) animateOffset(card, before[i].left - after[i].left, before[i].top - after[i].top);
      });
    }

    function clear() {
      cancelAnimationFrame(frame);
      frame = 0;
      if (!press) return;
      clearTimeout(press.timer);
      press.slots.forEach(({ card }) => { card.style.order = ''; });
      press.card.removeAttribute('data-dragging');
      press.card.style.transform = '';
      press.card.style.transformOrigin = '';
      press = undefined;
    }
    function start(origin: EventTarget | null, id: number, x: number, y: number) {
      if (press || !(origin instanceof Element) || origin.closest('button, a, input')) return;
      const card = origin.closest<HTMLElement>('[data-energy-card]');
      const grid = card?.parentElement;
      if (!card || !grid) return;
      const timer = window.setTimeout(() => {
        if (!press) return;
        animations.forEach(animation => animation.cancel());
        animations.clear();
        const cards = Array.from(grid.querySelectorAll<HTMLElement>('[data-energy-card]'));
        press.from = press.to = cards.indexOf(card);
        if (press.from < 0) return clear();
        press.slots = cards.map(card => ({ card, rect: card.getBoundingClientRect() }));
        const rect = press.slots[press.from].rect;
        press.scrollTop = viewport?.scrollTop ?? 0;
        card.style.transformOrigin = (x - rect.left) + 'px ' + (y - rect.top) + 'px';
        card.dataset.dragging = '';
        position = { x, y };
        press.lastTime = performance.now();
      }, 240);
      press = { card, id, x, y, timer, slots: [], from: -1, to: -1, scrollTop: 0, baseX: 0, baseY: 0, lastX: x, lastTime: 0, tilt: 0 };
    }

    function follow(p: Press, x: number, y: number) {
      // Hit-test the original slots so moving neighbours never retrigger a swap.
      const dy = (viewport?.scrollTop ?? 0) - p.scrollTop;
      const to = p.slots.findIndex(({ rect }) => x >= rect.left - 5 && x <= rect.right + 5 &&
        y + dy >= rect.top - 6 && y + dy <= rect.bottom + 6);
      if (to !== -1) preview(p, to);
      else if (x < 0 || x > innerWidth || y < 0 || y > innerHeight) preview(p, p.from);
      const dx = x - p.x - p.baseX;
      const offset = y - p.y + (viewport?.scrollTop ?? 0) - p.scrollTop - p.baseY;
      p.card.style.transform = 'translate3d(' + dx + 'px,' + offset + 'px,0) rotate(' + p.tilt + 'deg)';
    }

    function tick(now: number) {
      frame = 0;
      if (!press || press.from < 0) return;
      if (viewport) {
        const { top, bottom } = viewport.getBoundingClientRect();
        const step = position.y < top + 55 ? -Math.min(12, (top + 55 - position.y) / 5) :
          position.y > bottom - 55 ? Math.min(12, (position.y - bottom + 55) / 5) : 0;
        const before = viewport.scrollTop;
        if (step) viewport.scrollTop += step;
        if (viewport.scrollTop !== before) frame = requestAnimationFrame(tick);
      }
      // Keep the grab point under the finger. Only the lean trails horizontal motion.
      const dt = Math.max(8, now - press.lastTime);
      const velocity = (position.x - press.lastX) / dt;
      const lean = reduce.matches ? 0 : Math.max(-6, Math.min(6, velocity * 10));
      press.lastTime = now;
      press.lastX = position.x;
      press.tilt += (lean - press.tilt) * (1 - Math.exp(-Math.min(dt, 40) / 75));
      if (Math.abs(press.tilt) < 0.04) press.tilt = 0;
      if (!frame && press.tilt) frame = requestAnimationFrame(tick);
      follow(press, position.x, position.y);
    }
    function movePress(id: number, x: number, y: number) {
      if (press?.id !== id) return false;
      if (press.from < 0) {
        if (Math.hypot(x - press.x, y - press.y) > 9) clear();
        return false;
      }
      position = { x, y };
      if (!frame) frame = requestAnimationFrame(tick);
      return true;
    }
    function end(id: number, x: number, y: number) {
      if (press?.id !== id) return false;
      if (press.from < 0) { clear(); return false; }
      const p = press;
      follow(p, x, y);
      const to = p.slots[p.to].card.dataset.energyCard as Card;
      const from = p.card.dataset.energyCard as Card;
      const dx = x - p.x - p.baseX;
      const dy = y - p.y + (viewport?.scrollTop ?? 0) - p.scrollTop - p.baseY;
      clear();
      if (from !== to) reorder.current(from, to);
      animateOffset(p.card, dx, dy, p);
      return true;
    }
    function touchStart(event: TouchEvent) {
      if (event.touches.length !== 1) { clear(); return; }
      const point = event.changedTouches[0];
      start(event.target, point.identifier, point.clientX, point.clientY);
    }
    function touchMove(event: TouchEvent) {
      const point = event.changedTouches[0];
      if (point && movePress(point.identifier, point.clientX, point.clientY) && event.cancelable) event.preventDefault();
    }
    function touchEnd(event: TouchEvent) {
      const point = event.changedTouches[0];
      if (point && end(point.identifier, point.clientX, point.clientY) && event.cancelable) event.preventDefault();
    }
    function mouseStart(event: PointerEvent) {
      if (event.pointerType !== 'touch' && event.isPrimary && event.button === 0) start(event.target, event.pointerId, event.clientX, event.clientY);
    }
    function mouseMove(event: PointerEvent) {
      if (event.pointerType !== 'touch') movePress(event.pointerId, event.clientX, event.clientY);
    }
    function mouseEnd(event: PointerEvent) {
      if (event.pointerType !== 'touch') end(event.pointerId, event.clientX, event.clientY);
    }
    function eventCancel(event: PointerEvent) { if (event.pointerType !== 'touch') clear(); }
    panel.addEventListener('touchstart', touchStart, { passive: true });
    panel.addEventListener('touchmove', touchMove, { passive: false });
    panel.addEventListener('touchend', touchEnd, { passive: false });
    panel.addEventListener('touchcancel', clear);
    panel.addEventListener('pointerdown', mouseStart);
    window.addEventListener('pointermove', mouseMove);
    window.addEventListener('pointerup', mouseEnd);
    window.addEventListener('pointercancel', eventCancel);
    window.addEventListener('blur', clear);
    return () => {
      clear();
      animations.forEach(animation => animation.cancel());
      panel.removeEventListener('touchstart', touchStart);
      panel.removeEventListener('touchmove', touchMove);
      panel.removeEventListener('touchend', touchEnd);
      panel.removeEventListener('touchcancel', clear);
      panel.removeEventListener('pointerdown', mouseStart);
      window.removeEventListener('pointermove', mouseMove);
      window.removeEventListener('pointerup', mouseEnd);
      window.removeEventListener('pointercancel', eventCancel);
      window.removeEventListener('blur', clear);
    };
  }, [editing]);
  return page;
}
