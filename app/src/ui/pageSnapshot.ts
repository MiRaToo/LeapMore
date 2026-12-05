export function capturePage(root: HTMLElement, viewport: HTMLElement, className: string) {
  const page = root.cloneNode(true) as HTMLElement;
  page.querySelectorAll('dialog, iframe, video, .app-toast, .swipe-back-snapshot, .tab-swipe-snapshot, .vehicle-surfaces[hidden], .energy-screen[hidden]').forEach(node => node.remove());
  page.inert = true;
  page.setAttribute('aria-hidden', 'true');
  page.classList.add(className);
  return { page, scrollTop: viewport.scrollTop };
}
