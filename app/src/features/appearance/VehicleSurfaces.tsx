import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Home } from '../vehicle/Home';
import { Tires } from '../vehicle/Tires';
import type { TireProjection, TireView } from './tireView';
import { AppearancePage } from './pages';
import type { AppearancePanel } from './pages';
import { useHomeTileButtons, useVehicleVisual, VehicleModel } from './VehicleModel';
import type { Face, ModelStatus } from './VehicleModel';

export function VehicleSurfaces({ view, nightSky }: { view: 'home' | 'appearance' | null; nightSky: boolean }) {
  const [paused, setPaused] = useState(false);
  const [status, setStatus] = useState<ModelStatus>('loading');
  const [panel, setPanel] = useState<AppearancePanel>('settings');
  const [tiresOpen, setTiresOpen] = useState(false);
  const [wheels, setWheels] = useState<TireProjection | null>();
  const [tireFrame, setTireFrame] = useState<TireView>();
  const tireArea = useRef<HTMLDivElement>(null);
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
  const showingTires = atHome && tiresOpen;
  const cameraActive = showingTires && !basicState && status === 'full';
  const schematic = showingTires && (!cameraActive || wheels === null);
  const imported = visual.files.usesModel;
  useEffect(() => {
    if (view !== 'appearance') setPaused(false);
    if (!atHome) setTiresOpen(false);
  }, [view, atHome]);
  useLayoutEffect(() => {
    if (!cameraActive) {
      setWheels(undefined);
      setTireFrame(undefined);
    }
  }, [cameraActive]);
  useLayoutEffect(() => {
    const container = root.current, target = scene.current;
    const slot = view === 'home' ? homeSlot.current : view === 'appearance' ? appearanceSlot.current : null;
    const diagram = cameraActive && tireArea.current;
    if (!container || !target || !slot) return;
    function position() {
      const outer = container!.getBoundingClientRect();
      const box = slot!.getBoundingClientRect();
      const top = box.top - outer.top;
      target!.style.setProperty('--scene-top', top + 'px');
      Object.assign(target!.style, { top: top + 'px', left: box.left - outer.left + 'px', width: box.width + 'px', height: box.height + 'px' });
      if (diagram) {
        // The iframe includes the extended sky. Local three.js canvases start at the slot.
        const y = imported ? box.top : outer.top;
        const rect = diagram.getBoundingClientRect();
        if (!rect.height) return;
        const next = { top: rect.top - y, bottom: rect.bottom - y };
        setTireFrame(prev => prev && prev.top === next.top && prev.bottom === next.bottom ? prev : next);
      }
    }
    position();
    const observer = new ResizeObserver(position);
    observer.observe(slot);
    if (diagram) observer.observe(diagram);
    // Insets change hero padding and height together, leaving the content box unchanged.
    if (slot.parentElement) observer.observe(slot.parentElement, { box: 'border-box' });
    observer.observe(container);
    return () => observer.disconnect();
  }, [view, basicState, cameraActive, imported]);

  return <div className="vehicle-surfaces" data-view={view} data-night-sky={nightSky || undefined}
    style={atHome && visual.scale > 100 ? { '--model-extra': visual.scale - 100 + 'px' } as CSSProperties : undefined}
    data-icons={iconsOnly || undefined} ref={root} hidden={!view}>
    <div hidden={!atHome}><Home active={atHome} modelSlot={homeSlot} basicState={basicState}
      driveReview={__LEAPMORE_DRIVE_REVIEW__ ? visual : undefined}
      toggleTires={() => setTiresOpen(open => !open)}
      tires={showingTires && <Tires area={tireArea} wheels={schematic ? null : wheels} />} /></div>
    <div className="appearance-route" hidden={view !== 'appearance'}>
      {view === 'appearance' && <AppearancePage active show={panel} setShow={setPanel} visual={visual} setPaused={setPaused} modelStatus={status} modelSlot={appearanceSlot} focusFace={focusFace} />}
    </div>
    <div className="vehicle-scene" ref={scene} hidden={basicState} data-schematic={schematic || undefined}
      data-tire-view={showingTires || undefined} aria-hidden={showingTires || undefined}>
      <VehicleModel visual={visual} home={atHome} editingWrap={view === 'appearance' && panel === 'wrap'} onStatus={setStatus}
        tireView={cameraActive ? tireFrame : undefined} onTireProjection={setWheels} />
    </div>
  </div>;
}
