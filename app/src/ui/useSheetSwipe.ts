import { useLayoutEffect, useRef } from 'react';
import type { PointerEvent, RefObject } from 'react';

export function useSheetSwipe(sheet: RefObject<HTMLElement>, close: (() => void) | undefined) {
  const drag = useRef<{ id: number; y: number; dy: number; lastY: number; lastAt: number; speed: number }>();
  const settling = useRef<Animation>();
  const onClose = useRef(close);
  useLayoutEffect(() => { onClose.current = close; }, [close]);
  useLayoutEffect(() => () => {
    settling.current?.cancel();
    settling.current = undefined;
    drag.current = undefined;
    sheet.current?.style.removeProperty('translate');
  }, [sheet, !!close]);

  function finish(event: PointerEvent<HTMLDivElement>) {
    const gesture = drag.current, panel = sheet.current;
    if (!gesture || gesture.id !== event.pointerId || !panel || !close) return;
    drag.current = undefined;
    const distance = Math.max(0, event.clientY - gesture.y);
    const fast = event.timeStamp - gesture.lastAt < 90 && gesture.speed >= .65;
    const dismiss = event.type === 'pointerup' && (distance >= 88 || distance >= 32 && fast);
    if (matchMedia('(prefers-reduced-motion: reduce)').matches || !gesture.dy) {
      panel.style.removeProperty('translate');
      if (dismiss) onClose.current?.();
      return;
    }
    const animation = panel.animate([{ translate: `0 ${gesture.dy}px` }, { translate: `0 ${dismiss ? panel.offsetHeight : 0}px` }],
      { duration: 180, easing: 'cubic-bezier(.23, 1, .32, 1)', fill: 'forwards' });
    settling.current = animation;
    animation.onfinish = () => {
      settling.current = undefined;
      panel.style.removeProperty('translate');
      animation.cancel();
      if (dismiss) onClose.current?.();
    };
  }

  return {
    onPointerDown(event: PointerEvent<HTMLDivElement>) {
      if (!close || !event.isPrimary || event.button !== 0 || settling.current) return;
      drag.current = { id: event.pointerId, y: event.clientY, dy: 0, lastY: event.clientY, lastAt: event.timeStamp, speed: 0 };
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove(event: PointerEvent<HTMLDivElement>) {
      const gesture = drag.current;
      if (!gesture || gesture.id !== event.pointerId || !sheet.current) return;
      const elapsed = event.timeStamp - gesture.lastAt;
      if (elapsed > 0) gesture.speed = (event.clientY - gesture.lastY) / elapsed;
      gesture.lastY = event.clientY;
      gesture.lastAt = event.timeStamp;
      gesture.dy = Math.max(0, Math.min(event.clientY - gesture.y, sheet.current.offsetHeight));
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches) sheet.current.style.translate = `0 ${gesture.dy}px`;
    },
    onPointerUp: finish,
    onPointerCancel: finish,
    onLostPointerCapture: finish,
  };
}
