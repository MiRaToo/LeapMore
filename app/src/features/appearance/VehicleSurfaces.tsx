import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Home } from '../vehicle/Home';
import { AppearancePage } from './pages';
import type { AppearancePanel } from './pages';
import { useHomeTileButtons, useVehicleVisual, VehicleModel } from './VehicleModel';
import type { Face, ModelStatus } from './VehicleModel';

export function VehicleSurfaces({ view, nightSky }: { view: 'home' | 'appearance' | null; nightSky: boolean }) {
  const [paused, setPaused] = useState(false);
  const [status, setStatus] = useState<ModelStatus>('loading');
  const [panel, setPanel] = useState<AppearancePanel>('settings');
  const { iconsOnly } = useHomeTileButtons();
  const visual = useVehicleVisual(paused, !!view);
  const root = useRef<HTMLDivElement>(null);
  const homeSlot = useRef<HTMLDivElement>(null);
  const appearanceSlot = useRef<HTMLDivElement>(null);
  const scene = useRef<HTMLDivElement>(null);
  function focusFace(face: Face) {
    scene.current?.querySelector('iframe')?.contentWindow?.postMessage({ t: 'wrap-face', face }, visual.cloud.data?.webId ? '*' : location.origin);
  }
  const atHome = view === 'home';
  const basicState = atHome && visual.mediaDenied && !visual.picture && !visual.files.usesModel;
  useEffect(() => { if (atHome) setPaused(false); }, [atHome]);
  useLayoutEffect(() => {
    const container = root.current, target = scene.current;
    const slot = view === 'home' ? homeSlot.current : view === 'appearance' ? appearanceSlot.current : null;
    if (!container || !target || !slot) return;
    function position() {
      const outer = container!.getBoundingClientRect();
      const box = slot!.getBoundingClientRect();
      const top = box.top - outer.top;
      target!.style.setProperty('--scene-top', top + 'px');
      Object.assign(target!.style, { top: top + 'px', left: box.left - outer.left + 'px', width: box.width + 'px', height: box.height + 'px' });
    }
    position();
    const observer = new ResizeObserver(position);
    observer.observe(slot);
    // Insets change hero padding and height together, leaving the content box unchanged.
    if (slot.parentElement) observer.observe(slot.parentElement, { box: 'border-box' });
    observer.observe(container);
    return () => observer.disconnect();
  }, [view, basicState]);

  return <div className="vehicle-surfaces" data-view={view} data-night-sky={nightSky || undefined}
    data-icons={iconsOnly || undefined} ref={root} hidden={!view}>
    <div hidden={!atHome}><Home active={atHome} modelSlot={homeSlot} basicState={basicState}
      modelToggle={visual.reviewC10 && <button type="button" className="prototype-toggle"
        aria-label={visual.mode === '3d' ? '切换 2D 车图' : '切换 3D 车模'}
        onClick={() => { setPaused(false); visual.setMode(visual.mode === '3d' ? '2d' : '3d'); }}>
        <span>{visual.mode === '3d' ? '2D' : '3D'}</span>
      </button>} /></div>
    <div className="appearance-route" hidden={view !== 'appearance'}>
      {view === 'appearance' && <AppearancePage active show={panel} setShow={setPanel} visual={visual} setPaused={setPaused} modelStatus={status} modelSlot={appearanceSlot} focusFace={focusFace} />}
    </div>
    <div className="vehicle-scene" ref={scene} hidden={basicState}>
      <VehicleModel visual={visual} home={atHome} editingWrap={view === 'appearance' && panel === 'wrap'} onStatus={setStatus} />
    </div>
  </div>;
}
