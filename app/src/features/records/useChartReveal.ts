import { createContext, useContext, useLayoutEffect, useRef } from 'react';

export const MotionRefresh = createContext(0);
const pending = new WeakMap<Element, () => void>();
let observer: IntersectionObserver | undefined;

export function whenVisible(node: Element, play: () => Animation[]) {
  let animations: Animation[] = [];
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  function start() {
    pending.delete(node);
    observer?.unobserve(node);
    node.removeAttribute('data-motion-wait');
    if (!reduced.matches) animations = play();
  }
  if (reduced.matches || !window.IntersectionObserver) start();
  else {
    observer ??= new IntersectionObserver(entries => {
      for (const entry of entries) if (entry.isIntersecting) pending.get(entry.target)?.();
    }, { threshold: .16 });
    node.setAttribute('data-motion-wait', '');
    pending.set(node, start);
    observer.observe(node);
  }
  return () => {
    pending.delete(node);
    observer?.unobserve(node);
    node.removeAttribute('data-motion-wait');
    animations.forEach(animation => animation.cancel());
  };
}

const ease = 'cubic-bezier(.23,1,.32,1)';
function draw(root: Element) {
  const animations: Animation[] = [];
  function marks(selector: string) {
    return root.matches(selector) ? [root] : Array.from(root.querySelectorAll(selector));
  }
  marks('[data-grow]').forEach((bar, index, bars) => {
    const axis = 'scale' + bar.getAttribute('data-grow');
    const delay = 26 + index * Math.min(16, 132 / Math.max(1, bars.length - 1));
    // Leave the final opacity to the selected day / missing data styling.
    animations.push(bar.animate([
      { transform: axis + '(.018)', opacity: .16, easing: ease },
      { transform: axis + '(1.035)', offset: .75, easing: 'ease-in-out' },
      { transform: axis + '(1)' },
    ], { duration: 310, delay, fill: 'backwards' }));
  });
  const lines = marks('[data-trace]');
  for (const line of lines) {
    animations.push(line.animate([{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }],
      { duration: 330, delay: 36, easing: ease, fill: 'backwards' }));
  }
  marks('[data-land]').forEach((mark, index, all) => {
    const delay = lines.length ? 82 + 200 * index / Math.max(1, all.length - 1) : 45;
    animations.push(mark.animate([
      { opacity: 0, scale: '.90', easing: ease },
      { opacity: 1, scale: '1.06', offset: .65, easing: 'ease-in-out' },
      { opacity: 1, scale: '1' },
    ], { duration: lines.length ? 155 : 280, delay, fill: 'backwards' }));
  });
  return animations;
}

// Compare the plotted series, independently of pointer selection and React renders.
export function useChartReveal<T extends Element>(series: string | null) {
  const ref = useRef<T>(null);
  const refresh = useContext(MotionRefresh);
  useLayoutEffect(() => {
    const root = ref.current;
    if (root && series !== null) return whenVisible(root, () => draw(root));
  }, [series, refresh]);
  return ref;
}
