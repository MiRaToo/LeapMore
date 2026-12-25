import { useEffect, useRef } from 'react';
import {
  ACESFilmicToneMapping, DataTexture, DirectionalLight, Group, HemisphereLight, LinearFilter, Mesh,
  MeshBasicMaterial, PerspectiveCamera, PlaneGeometry, PMREMGenerator, Scene, Vector3, WebGLRenderer,
} from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { applyLocalPaint, disposeLocalScene, parseLocalScene, sceneBounds } from './importedScene';
import { frameImported, importedWheels, projectImportedWheels } from './importedTireView';
import { importedRoad, importedRollers } from './importedDrive';
import type { TireProjection, TireView } from './tireView';

export { disposeLocalScene, parseLocalScene } from './importedScene';

type Props = {
  format: 'fbx' | 'glb';
  bytes: ArrayBuffer;
  config?: string;
  paint: string;
  background: string;
  home: boolean;
  visible: boolean;
  quality: string;
  motionLevel: number;
  tireView?: TireView;
  onTireProjection?: (position: TireProjection | null) => void;
  onReady: () => void;
  onError: () => void;
};

// A soft contact shadow follows the car and leaves the background transparent.
// No shadow maps, remote environment maps, or additional render passes per turn.
function contactShadow(size: Vector3) {
  const width = 128, height = 64;
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const u = (x + .5) / width * 2 - 1, v = (y + .5) / height * 2 - 1;
    const falloff = u ** 4 + v ** 4;
    pixels[(y * width + x) * 4 + 3] = Math.round(152 * Math.exp(-5.8 * falloff));
  }
  const map = new DataTexture(pixels, width, height);
  map.magFilter = map.minFilter = LinearFilter;
  map.needsUpdate = true;
  const material = new MeshBasicMaterial({ map, transparent: true, depthWrite: false, toneMapped: false });
  const shadow = new Mesh(new PlaneGeometry(size.x * 1.38, size.z * 1.52), material);
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = -.003;
  return shadow;
}

function studio(renderer: WebGLRenderer, scene: Scene) {
  const key = new DirectionalLight(0xfff8ed, 1.6);
  const rim = new DirectionalLight(0xe3efff, 1.9);
  key.position.set(-4, 7, 3);
  rim.position.set(3, 4, -5);
  const hdr = renderer.extensions.has('EXT_color_buffer_float');
  scene.add(key, rim, new HemisphereLight(0xf5f9ff, 0xc4c7d0, hdr ? .62 : 1.9));
  if (!hdr) return;
  const room = new RoomEnvironment();
  const pmrem = new PMREMGenerator(renderer);
  try {
    const target = pmrem.fromScene(room, .03, .1, 100, { size: 128 });
    scene.environment = target.texture;
    scene.environmentIntensity = .82;
    return target;
  } finally {
    room.dispose();
    pmrem.dispose();
  }
}

export function ImportedModel(props: Props) {
  const { bytes, format, config, visible, home, paint, quality, tireView } = props;
  const canvas = useRef<HTMLCanvasElement>(null);
  const latest = useRef(props);
  const redraw = useRef<() => void>(() => {});
  const pointer = useRef<{ id: number; x: number } | null>(null);
  const rotation = useRef(0);
  const turningLocked = useRef(false);
  const reported = useRef('');
  latest.current = props;

  useEffect(() => {
    const surface = canvas.current;
    if (!visible || !surface) return;
    const scene = new Scene();
    const camera = new PerspectiveCamera(24, 1, .05, 80);
    let car: Group;
    let size: Vector3;
    let renderer: WebGLRenderer | undefined;
    let environment: ReturnType<typeof studio>;
    let observer: ResizeObserver | undefined;
    let frameId = 0, ready = false, disposed = false;
    let applied: string | undefined;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    let wheels: Vector3[] | null | undefined;
    let view: TireView | undefined, previousFrame: number | undefined;
    let progress = 0;
    let road: ReturnType<typeof importedRoad> | undefined;
    let rollers: ReturnType<typeof importedRollers> = [];
    let distance = 0, speed = 0, lastDrive = 0;
    rotation.current = 0;
    turningLocked.current = false;
    reported.current = '';
    pointer.current = null;

    function cleanup() {
      if (disposed) return;
      disposed = true;
      cancelAnimationFrame(frameId);
      observer?.disconnect();
      reduced?.removeEventListener?.('change', visibilityChanged);
      document.removeEventListener('visibilitychange', visibilityChanged);
      surface?.removeEventListener('webglcontextlost', fail);
      redraw.current = () => {};
      disposeLocalScene(scene);
      environment?.dispose();
      renderer?.dispose();
      // A quality/model change can reuse the canvas. Only release a detached context.
      if (!surface?.isConnected) renderer?.forceContextLoss();
    }
    function fail() {
      if (disposed) return;
      cleanup();
      latest.current.onError();
    }
    function render(now: number) {
      frameId = 0;
      if (!surface || !renderer || disposed || document.hidden) return;
      const { clientWidth: width, clientHeight: height } = surface;
      if (!width || !height) return;
      try {
        const options = latest.current;
        const driving = options.home && options.motionLevel > 0 && !reduced?.matches && !options.tireView && !progress;
        if (driving && lastDrive && now - lastDrive < 1000 / (options.quality === 'power' ? 15 : 30) - 1) {
          schedule();
          return;
        }
        const ratio = Math.min(window.devicePixelRatio || 1, options.quality === 'high' ? 2 : 1.25);
        if (surface.width !== Math.floor(width * ratio) || surface.height !== Math.floor(height * ratio)) {
          renderer.setDrawingBufferSize(width, height, ratio);
        }
        if (applied !== options.paint) {
          applyLocalPaint(car, options.paint);
          applied = options.paint;
        }
        const request = options.tireView;
        if ((request || driving) && wheels === undefined) {
          car.rotation.y = 0;
          wheels = importedWheels(car, size);
        }
        if (driving && !road) {
          car.rotation.y = 0;
          car.updateMatrixWorld(true);
          rollers = importedRollers(car, wheels ?? null);
          road = importedRoad(size.z);
          car.add(road);
        }
        if (road) road.visible = driving;
        if (driving && road) {
          const dt = lastDrive ? Math.min(.08, (now - lastDrive) / 1000) : 0;
          lastDrive = now;
          speed += (options.motionLevel * .09 - speed) * (1 - Math.exp(-dt * 6));
          distance += speed * dt;
          for (const roll of rollers) roll(distance);
          road.material.uniforms.offset.value = distance % 2.4;
          road.material.uniforms.dark.value = ['night', 'aurora', 'blueprint'].includes(options.background);
          schedule();
        } else {
          lastDrive = speed = 0;
        }
        const span = request ? request.bottom - request.top : 0;
        const target = wheels && Number.isFinite(span) && span > 0 ? 1 : 0;
        if (target) view = request;
        // Reverse on the same curve without overwriting the user's orbit.
        const step = !ready || reduced?.matches ? 1 : (now - (previousFrame ?? now)) / 460;
        progress = target ? Math.min(1, progress + step) : Math.max(0, progress - step);
        previousFrame = progress === target ? undefined : now;
        turningLocked.current = progress > 0;
        car.rotation.y = frameImported(camera, size, width, height, options.home, rotation.current, view, progress);
        renderer.render(scene, camera);
        if (progress !== target || (!progress && !request && options.motionLevel && !driving && options.home && !reduced?.matches)) schedule();
        else if (request && options.onTireProjection) {
          const key = [width, height, request.top, request.bottom].join('/');
          if (reported.current !== key) {
            reported.current = key;
            options.onTireProjection(target && wheels ? projectImportedWheels(camera, car, wheels, height, request) : null);
          }
        }
        if (!ready) {
          ready = true;
          latest.current.onReady();
        }
      } catch {
        fail();
      }
    }
    function schedule() {
      if (!disposed && !frameId && !document.hidden) frameId = requestAnimationFrame(render);
    }
    function visibilityChanged() {
      previousFrame = undefined;
      lastDrive = 0;
      schedule();
    }

    // Defer parsing through the first effect cleanup in development StrictMode.
    void Promise.resolve().then(async () => {
      if (disposed) return;
      car = await parseLocalScene(format, bytes, config);
      if (disposed) {
        disposeLocalScene(car);
        return;
      }
      scene.add(car);
      size = sceneBounds(car).getSize(new Vector3());
      car.add(contactShadow(size));
      renderer = new WebGLRenderer({ canvas: surface, alpha: true, antialias: true, powerPreference: 'low-power' });
      renderer.setClearColor(0, 0);
      renderer.toneMapping = ACESFilmicToneMapping;
      environment = studio(renderer, scene);
      surface.addEventListener('webglcontextlost', fail);
      document.addEventListener('visibilitychange', visibilityChanged);
      reduced?.addEventListener?.('change', visibilityChanged);
      observer = new ResizeObserver(schedule);
      observer.observe(surface);
      redraw.current = schedule;
      schedule();
    }).catch(fail);
    return cleanup;
  }, [bytes, config, format, visible]);

  useEffect(() => redraw.current(), [home, quality, paint, props.motionLevel, props.background]);
  useEffect(() => {
    pointer.current = null;
    if (!tireView) reported.current = '';
    redraw.current();
  }, [home, tireView?.top, tireView?.bottom]);

  function turn(by: number) {
    if (turningLocked.current || latest.current.tireView) return;
    rotation.current = by ? (rotation.current + by) % (2 * Math.PI) : 0;
    redraw.current();
  }
  if (!visible) return null;
  const scenery = ['spring', 'summer', 'autumn', 'winter', 'studio', 'aurora'].includes(props.background)
    ? props.background : undefined;
  return <>
    <div className="imported-backdrop" aria-hidden="true" data-scene={scenery}
      style={scenery ? { backgroundImage: 'url(' + import.meta.env.BASE_URL + 'viewer/hd-' + scenery + '.webp)' } : undefined} />
    <canvas className="imported-model" ref={canvas} aria-hidden="true"
      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }} />
    {!tireView && <div className={'model-orbit' + (home ? ' home-model-orbit' : '')} role="group" tabIndex={0}
      style={{ touchAction: 'pan-y pinch-zoom', ...(!home && { insetInline: '20px' }) }}
      aria-label={home ? '旋转首页车模' : '旋转 3D 车模'} aria-description="水平拖动或使用左右方向键旋转，双击或按 Home 键复位。"
      onPointerDown={event => {
        if (turningLocked.current || event.button !== 0 || !event.isPrimary || event.clientX < 24 || event.clientX > window.innerWidth - 24) return;
        pointer.current = { id: event.pointerId, x: event.clientX };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={event => {
        const point = pointer.current;
        if (!point || point.id !== event.pointerId) return;
        const dx = event.clientX - point.x;
        if (dx) turn(dx * 2 * Math.PI / Math.max(1, event.currentTarget.clientWidth));
        point.x = event.clientX;
      }}
      onLostPointerCapture={event => { if (pointer.current?.id === event.pointerId) pointer.current = null; }}
      onPointerCancel={event => { if (pointer.current?.id === event.pointerId) pointer.current = null; }}
      onDoubleClick={() => turn(0)}
      onKeyDown={event => {
        if (event.key === 'ArrowLeft') turn(-.25);
        else if (event.key === 'ArrowRight') turn(.25);
        else if (event.key === 'Home') turn(0);
        else return;
        event.preventDefault();
      }} />}
  </>;
}
