import { Capacitor, registerPlugin } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';
import { useLayoutEffect, useRef } from 'react';
import type { RefObject } from 'react';

const name = 'LeapGlassNavigation';
const bridge = registerPlugin<{
  update(options: { visible: false } | {
    visible: true; x: number; y: number; width: number; height: number; viewportWidth: number;
    dark: boolean; iconMasks?: string[]; iconFrames: number[]; lensFrame: number[]; focusFrame?: number[];
    selected: number; highlighted: number; moving: boolean; reduceMotion: boolean;
    systemTabBar: boolean;
  }): Promise<{ system?: boolean }>;
  addListener(event: 'systemTabSelected', listener: (data: { index: number }) => void): Promise<PluginListenerHandle>;
}>(name);

const iconMasks = new Map<string, Promise<string>>();

function iconMask(svg: SVGSVGElement) {
  const key = svg.outerHTML;
  const cached = iconMasks.get(key);
  if (cached) return cached;
  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute('color', '#000');
  const mask = new Promise<string>((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 96;
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Canvas unavailable');
        context.drawImage(image, 0, 0, 96, 96);
        resolve(canvas.toDataURL('image/png').split(',')[1]);
      } catch (error) { reject(error); }
    };
    image.onerror = () => reject(new Error('Navigation icon could not be rendered'));
    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(clone));
  });
  iconMasks.set(key, mask);
  return mask;
}

export function useIosGlassNavigation(navigation: RefObject<HTMLDivElement>, enabled: boolean, dark: boolean, change: (index: number) => void, systemTabBar: boolean) {
  const onChange = useRef(change);
  useLayoutEffect(() => { onChange.current = change; }, [change]);
  useLayoutEffect(() => {
    const bar = navigation.current;
    const indicator = bar?.querySelector('.tab-indicator');
    const screen = bar?.parentElement;
    if (!bar || !indicator || !screen || !enabled
      || Capacitor.getPlatform() !== 'ios' || !Capacitor.isPluginAvailable(name)) return;

    const buttons = Array.from(bar.querySelectorAll('button'));
    const icons = buttons.flatMap(button => {
      const svg = button.querySelector('svg');
      return svg ? [svg] : [];
    });
    if (icons.length !== 4) return;
    const viewport = window.visualViewport;
    const media = ['(prefers-reduced-transparency: reduce)', '(prefers-contrast: more)', '(forced-colors: active)'].map(query => matchMedia(query));
    const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
    let frame = 0, revision = 0;
    let previous = '';
    let active = true, pending = false, visible = false, pageHidden = false;
    let listener: PluginListenerHandle | undefined;
    let systemActive = false;
    let masks: string[] | undefined, masksSent = false;
    const hide = () => {
      if (!visible) return;
      visible = false;
      systemActive = false;
      previous = '';
      revision++;
      bar.inert = false;
      bar.removeAttribute('data-native-glass');
      void bridge.update({ visible: false }).catch(error => console.warn('无法隐藏 iOS 原生导航栏', error));
    };
    const paint = () => {
      frame = 0;
      if (!active || (systemTabBar ? !listener : !masks)) return;
      if (pageHidden || document.hidden || document.querySelector('dialog[open], ._dialog_overlay')
        || media.some(list => list.matches) || (viewport && viewport.scale !== 1)) {
        hide();
        return;
      }
      const rect = bar.getBoundingClientRect();
      const height = viewport?.height ?? window.innerHeight;
      const top = rect.top - (viewport?.offsetTop ?? 0);
      if (rect.width <= 0 || rect.height <= 0 || top >= height) {
        hide();
        if (bar.getAnimations().length) schedule();
        return;
      }
      if (pending) return;
      const selected = buttons.findIndex(button => button.getAttribute('aria-current') === 'page');
      const systemKey = JSON.stringify([selected, dark]);
      if (systemActive && previous === systemKey) return;
      const relativeFrame = (element: Element) => {
        const bounds = element.getBoundingClientRect();
        return [bounds.left - rect.left, bounds.top - rect.top, bounds.width, bounds.height];
      };
      const focused = buttons.find(button => button.matches(':focus-visible'));
      const lensTraveling = indicator.getAnimations().some(animation => animation.playState === 'running' || animation.pending);
      const options = {
        visible: true as const, x: rect.left - (viewport?.offsetLeft ?? 0), y: top,
        width: rect.width, height: rect.height, viewportWidth: viewport?.width ?? window.innerWidth,
        lensFrame: relativeFrame(indicator), iconFrames: icons.flatMap(relativeFrame),
        selected,
        highlighted: buttons.findIndex(button => button.dataset.highlighted === 'true'),
        moving: bar.hasAttribute('data-dragging') || screen.classList.contains('tab-swipe-dragging') || lensTraveling,
        reduceMotion: reduceMotion.matches,
        focusFrame: focused && relativeFrame(focused), dark, systemTabBar,
      };
      const key = systemActive ? systemKey : JSON.stringify(options);
      if (key !== previous) {
        previous = key;
        visible = pending = true;
        const version = revision;
        void bridge.update({ ...options, iconMasks: masksSent ? undefined : masks }).then(result => {
          if (systemTabBar && result?.system !== true) {
            active = false;
            hide();
            return;
          }
          const usingSystem = result?.system === true;
          if (!usingSystem) masksSent = true;
          if (active && version === revision) {
            systemActive = usingSystem;
            if (usingSystem) previous = systemKey;
            bar.inert = usingSystem;
            bar.setAttribute('data-native-glass', '');
          }
        }).catch(error => {
          console.warn('无法显示 iOS 原生导航栏，保留网页样式', error);
          active = false;
          hide();
        }).finally(() => {
          pending = false;
          schedule();
        });
      } else if (bar.getAnimations({ subtree: true }).some(animation => animation.playState === 'running' || animation.pending)) {
        schedule();
      }
    };
    function schedule() {
      if (active && !frame) frame = requestAnimationFrame(paint);
    }
    const pageHide = () => { pageHidden = true; hide(); };
    const pageShow = () => { pageHidden = false; schedule(); };
    const observer = new MutationObserver(schedule);
    observer.observe(screen, { attributes: true, attributeFilter: ['class', 'style'] });
    observer.observe(bar, { subtree: true, attributes: true, attributeFilter: ['class', 'style', 'data-dragging', 'data-highlighted', 'aria-current'] });
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
    const resize = new ResizeObserver(schedule);
    resize.observe(bar);
    for (const event of ['transitionrun', 'transitionend', 'transitioncancel', 'focusin', 'focusout']) {
      bar.addEventListener(event, schedule);
    }
    window.addEventListener('pagehide', pageHide);
    window.addEventListener('pageshow', pageShow);
    document.addEventListener('visibilitychange', schedule);
    viewport?.addEventListener('resize', schedule);
    viewport?.addEventListener('scroll', schedule);
    media.forEach(list => list.addEventListener('change', schedule));
    reduceMotion.addEventListener('change', schedule);
    if (systemTabBar) {
      void bridge.addListener('systemTabSelected', ({ index }) => {
        if (systemActive && Number.isInteger(index) && index >= 0 && index < buttons.length) onChange.current(index);
      }).then(handle => {
        if (!active) return handle.remove();
        listener = handle;
        schedule();
      }).catch(error => console.warn('无法连接系统标签栏，保留网页导航样式', error));
    } else {
      void Promise.all(icons.map(iconMask)).then(result => {
        masks = result;
        schedule();
      }).catch(error => console.warn('无法绘制 iOS 原生导航图标，保留网页样式', error));
    }
    return () => {
      active = false;
      cancelAnimationFrame(frame);
      observer.disconnect();
      resize.disconnect();
      for (const event of ['transitionrun', 'transitionend', 'transitioncancel', 'focusin', 'focusout']) {
        bar.removeEventListener(event, schedule);
      }
      window.removeEventListener('pagehide', pageHide);
      window.removeEventListener('pageshow', pageShow);
      document.removeEventListener('visibilitychange', schedule);
      viewport?.removeEventListener('resize', schedule);
      viewport?.removeEventListener('scroll', schedule);
      media.forEach(list => list.removeEventListener('change', schedule));
      reduceMotion.removeEventListener('change', schedule);
      void listener?.remove().catch(error => console.warn('无法移除系统标签栏监听', error));
      hide();
    };
  }, [navigation, enabled, dark, systemTabBar]);
}
