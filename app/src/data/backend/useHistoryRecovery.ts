import { useLayoutEffect, useRef, useState } from 'react';
import { BackendError, loadBackend, requestBackend, type BackendConnection } from '../ha/backend';
import type { Vehicle } from '../types';
import { backendVehicles } from './protocol';

// Retry only an unresolved vehicle match. A new render or a live vehicle frame
// must not restart the clock. One slow request never starts a second timer.
const delays = [8_000, 30_000, 90_000, 300_000];
export function useHistoryRecovery(identity: object | null, deadline: number, check: (signal: AbortSignal) => Promise<unknown>) {
  const latest = useRef(check);
  useLayoutEffect(() => { latest.current = check; });
  const [working, setWorking] = useState<{ identity: object; signal: AbortSignal }>();
  useLayoutEffect(() => {
    if (!identity) return;
    let disposed = false, pageHidden = false, attempt = 0, started = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pending: AbortController | undefined;
    const available = () => !disposed && !pageHidden && !document.hidden && navigator.onLine !== false && Date.now() < deadline;
    function schedule(waking = false) {
      clearTimeout(timer);
      if (!available()) { pending?.abort(); return; }
      if (pending) return;
      const delay = waking ? Math.max(1_000, started + 5_000 - Date.now()) : delays[Math.min(attempt, delays.length - 1)];
      if (Date.now() + delay < deadline) timer = setTimeout(run, delay);
    }
    async function run() {
      if (pending || !available()) return;
      const request = pending = new AbortController();
      started = Date.now();
      setWorking({ identity: identity!, signal: request.signal });
      try {
        await latest.current(request.signal);
      } catch {
        // Explicit denials are persisted by the guard. Connectivity errors
        // and incomplete responses leave data hidden and back off normally.
      } finally {
        pending = undefined;
        if (!disposed) {
          setWorking(undefined);
          if (!request.signal.aborted) attempt++;
          schedule(request.signal.aborted);
        }
      }
    }
    const wake = () => schedule(true);
    const hide = () => { pageHidden = true; schedule(); };
    const show = () => { pageHidden = false; wake(); };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', show);
    window.addEventListener('online', wake);
    window.addEventListener('offline', wake);
    schedule();
    return () => {
      disposed = true;
      clearTimeout(timer);
      pending?.abort();
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', show);
      window.removeEventListener('online', wake);
      window.removeEventListener('offline', wake);
    };
  }, [identity, deadline]);
  return !!identity && working?.identity === identity && !working.signal.aborted;
}

// A saved grant alone cannot restore history after a mismatch. Reread secure
// storage so a delayed retry cannot use the previous pairing after logout.
export async function recoveryVehicles(link: BackendConnection & { recordKey?: string }, signal: AbortSignal) {
  const saved = await loadBackend(link.recordKey);
  signal.throwIfAborted();
  if (!saved || saved.accountScope !== link.accountScope || saved.deviceId !== link.deviceId || saved.url !== link.url ||
      saved.kind !== link.kind || saved.token !== link.token || saved.authHeader !== link.authHeader ||
      saved.studioToken !== link.studioToken) {
    throw new DOMException('记录连接已更改', 'AbortError');
  }
  const cars = backendVehicles(await requestBackend<Vehicle[]>(saved, 'vehicles', {}, signal));
  if (cars.some(car => link.recordKey !== undefined
    ? car.grants?.control || car.backendAccess?.historyOnly === false
    : car.backendAccess?.historyOnly)) throw new BackendError('forbidden');
  return cars;
}
