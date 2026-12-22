import { failureFacts } from '../../data/serviceFailure.ts';
import { viewerDiagnosticStep } from '../../data/modelDiagnostics.ts';
import type { Vehicle } from '../../data/types.ts';
import type { PictureSource } from '../../data/vehiclePicture.ts';

export function canUseBackendPreview(vehicle: Pick<Vehicle, 'id' | 'vin' | 'backendAccess'> | undefined, selectedId: string) {
  return !!selectedId && vehicle?.id === selectedId && !!vehicle.vin &&
    vehicle.backendAccess?.media === true && vehicle.backendAccess.historyOnly === false;
}

// An error from the backend can precede the next vehicle list refresh.
// Don't consult cached images or try another endpoint after an access denial.
export function mayReadPicture(error: unknown) {
  if (!error) return true;
  if (error instanceof Error && error.name === 'AbortError') return false;
  if (typeof error === 'object' && 'code' in error &&
      ['forbidden', 'unauthorized', 'ha_auth', 'studio_auth', 'upstream_auth', 'vehicle_unavailable', 'history_only', 'expired', 'rate_limited'].includes(String(error.code))) return false;
  const { kind, httpStatus } = failureFacts(error);
  return !['auth', 'vehicleAuth', 'forbidden', 'signature', 'permission', 'mismatch', 'rate'].includes(kind) &&
    httpStatus !== 401 && httpStatus !== 403 && httpStatus !== 429;
}

export type ViewerPhase = 'loading' | 'full' | 'unavailable' | 'timeout';

export function viewerEvent(data: Parameters<typeof viewerDiagnosticStep>[0], backendPreview: boolean) {
  const step = viewerDiagnosticStep(data);
  let phase: ViewerPhase | undefined;
  if (step === 'ready') phase = 'full';
  // Keep a slow backend viewer alive after its 25 s first-frame warning.
  if (data.t === 'err' && step !== 'simplified' && !(backendPreview && step === 'firstTimeout')) phase = 'unavailable';
  if (data.t === 'runtime-error' && backendPreview) phase = 'unavailable';
  return { step, phase };
}

export function fallbackSource(error: unknown, phase: ViewerPhase, preference: PictureSource,
  selectedImage: string | undefined, failed: readonly string[]): PictureSource | undefined {
  if ((!error && phase !== 'unavailable' && phase !== 'timeout') || !mayReadPicture(error)) return;
  return preference === 'market' && selectedImage && !failed.includes(selectedImage) ? 'market' : 'auto';
}

// Only count time spent with the viewer visible. A late first frame or full
// model callback can extend the deadline once, but neither means ready.
export function viewerWait(expire: () => void, now = () => performance.now()) {
  let remaining = 40_000;
  let started: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let advanced = false;
  let expired = false;
  function pause() {
    if (started === undefined) return;
    clearTimeout(timer);
    remaining -= now() - started;
    started = undefined;
  }
  function resume() {
    if (expired || started !== undefined) return;
    started = now();
    timer = setTimeout(() => {
      expired = true;
      started = undefined;
      expire();
    }, Math.max(0, remaining));
  }
  return {
    pause, resume,
    progress() {
      if (started === undefined || advanced) return;
      advanced = true;
      pause();
      if (remaining > 0) remaining = Math.max(remaining, 20_000);
      resume();
    },
  };
}
