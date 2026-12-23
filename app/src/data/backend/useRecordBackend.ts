import { useCallback, useEffect, useRef, useState } from 'react';
import md5 from 'blueimp-md5';
import { secureGet, secureRemove, secureSet } from '../../platform/secure.ts';
import { BackendError, loadBackend, pairBackend, renewStudioToken, requestBackend, type BackendConnection } from '../ha/backend.ts';
import { historyDenial } from '../ha/historyAccess.ts';
import { normalizedVin } from '../ha/discovery.ts';
import { backendVehicles, shareExpired } from './protocol.ts';
import type { Vehicle } from '../types.ts';

import { updatedList, type RecordConnection } from './recordMatches.ts';
type Link = { owner: string; connection: RecordConnection | null; issue: string; configured: boolean; checkedAt?: number };
// Serialize secure-storage changes across hook remounts and delayed native callbacks.
let pending = Promise.resolve();
function serial<T>(action: () => Promise<T>) {
  const result = pending.then(action);
  pending = result.then(() => {}, () => {});
  return result;
}
const missing = '记录后端未授权当前车辆的里程，请检查车辆和共享权限。';

function vehicleRef(connection: BackendConnection, vin?: string) {
  const matches = connection.vehicles.filter(car => car.grants?.mileage && !shareExpired(car)
    && car.vin.toUpperCase() === vin?.trim().toUpperCase());
  return matches.length === 1 ? matches[0].id : '';
}

async function unlink(connection: BackendConnection) {
  const timer = AbortSignal.timeout(5000);
  await requestBackend(connection, 'devices/revoke', { device_id: connection.deviceId }, timer);
}

// Profile-bound history authorization is intentionally separate from the active controller.
// Only an explicit switch of the controller should change the phone's cloud or Bluetooth login.
export function useRecordBackend(account: string | undefined, vin: string | undefined, enabled: boolean) {
  const key = account ? 'backend-records:' + md5(account) : '';
  const [loaded, setLoaded] = useState<Link>();
  const current = useRef({ key, vin });
  current.current = { key, vin };
  const revision = useRef(0);
  const refreshNumber = useRef(0);
  const visible = loaded?.owner === key ? loaded : null;
  const connection = visible?.connection ?? null;
  const ref = connection ? vehicleRef(connection, vin) : '';
  const selected = ref ? connection?.vehicles.find(car => car.id === ref) : undefined;
  const missingMatch = !ref && connection?.missingMatches?.find(row => row.vin === normalizedVin(vin));
  const deadline = selected?.shared && selected.shareExpiresAt || missingMatch && missingMatch.deadline;
  // Reading saved history is independent of automatic sync. Expire access even
  // on a stationary screen with sync paused, including after a suspended WebView.
  const [, setClock] = useState(Date.now);
  useEffect(() => {
    if (!deadline) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wake = () => {
      clearTimeout(timer);
      const remaining = deadline - Date.now();
      if (remaining <= 0) { setClock(Date.now()); return; }
      timer = setTimeout(wake, Math.min(2_000_000_000, remaining + 1));
    };
    wake();
    document.addEventListener('visibilitychange', wake);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', wake); };
  }, [deadline]);

  useEffect(() => {
    const generation = ++revision.current;
    if (!key) { setLoaded(undefined); return; }
    void serial(async () => {
      const stored = await secureGet<{ revoked?: boolean }>(key);
      if (stored?.revoked) throw new BackendError('unauthorized');
      const connection = await loadBackend(key);
      if (connection?.vehicles.some(car => car.grants?.control)) throw new BackendError('forbidden');
      return connection;
    }).then(value => {
      if (revision.current !== generation) return;
      setLoaded({ owner: key, configured: !!value, issue: '', connection: value && { ...value, recordKey: key } });
    }).catch(() => {
      if (revision.current === generation) setLoaded({ owner: key, connection: null, configured: true,
        issue: '无法读取记录后端凭据，请重新配对。' });
    });
    return () => { revision.current++; };
  }, [key]);

  const readVehicles = useCallback(async (signal?: AbortSignal) => {
    if (!connection || !key) return;
    const generation = revision.current, attempt = ++refreshNumber.current;
    const active = () => !signal?.aborted && generation === revision.current && attempt === refreshNumber.current && key === current.current.key;
    let next: RecordConnection | null = connection, issue = '';
    let gatewayError: unknown;
    try {
      const cars = backendVehicles(await requestBackend<Vehicle[]>(connection, 'vehicles', {}, signal));
      if (cars.some(car => car.grants?.control || car.backendAccess?.historyOnly === false)) throw new BackendError('forbidden');
      next = updatedList(connection, cars);
    } catch (error) {
      const denial = historyDenial(error);
      if (denial === 'studio_auth') gatewayError = error;
      // A revoked device cannot be reused. A narrowed grant can be checked again
      // with the existing credential but exposes no previous vehicle in the interim.
      if (denial && denial !== 'studio_auth') next = denial === 'unauthorized' ? null : denial === 'vehicle_unavailable'
        ? updatedList(connection, []) : { ...connection, vehicles: [], missingMatches: [] };
      issue = error instanceof BackendError ? error.message : '暂时无法刷新记录，请检查后端。';
    }
    if (!active()) return;
    // The automatic probe must stop on a gateway denial. Keep the pairing so
    // the user can replace the platform token without another invitation.
    if (gatewayError && signal) {
      setLoaded({ owner: key, connection, configured: true, issue });
      throw gatewayError;
    }
    try {
      const selectedVin = current.current.vin;
      const currentRef = vehicleRef(connection, selectedVin);
      const narrowed = !next || !vehicleRef(next, selectedVin) || currentRef &&
        connection.vehicles.find(car => car.id === currentRef)?.grants?.location &&
        !next.vehicles.find(car => car.id === currentRef)?.grants?.location;
      if (narrowed) setLoaded({ owner: key, connection: next, configured: true, issue });
      return await serial(async () => {
        if (!active()) return;
        const stored = await secureGet<RecordConnection>(key);
        if (!active() || stored?.accountScope !== connection.accountScope || stored.token !== connection.token ||
            stored.studioToken !== connection.studioToken) return;
        if (!next) await secureSet(key, { revoked: true });
        else if (JSON.stringify([next.vehicles, next.missingMatches]) !==
          JSON.stringify([stored.vehicles, stored.missingMatches])) await secureSet(key, next);
        if (!active()) return;
        setLoaded({ owner: key, connection: next, configured: true, issue, checkedAt: issue ? undefined : Date.now() });
        if (!issue) return next?.vehicles;
      });
    } catch {
      if (active()) setLoaded({ owner: key, connection: null, configured: true, issue: '无法更新记录授权，请检查本机安全存储。' });
    }
  }, [connection, key]);
  // Opening settings and pulling to refresh can coincide with the periodic check.
  // Keep cancellable permission recovery separate, and never reuse another pairing's result.
  const pendingRead = useRef<{ read: typeof readVehicles; generation: number; task: ReturnType<typeof readVehicles> }>();
  const refresh = useCallback((signal?: AbortSignal) => {
    if (signal) return readVehicles(signal);
    const pending = pendingRead.current;
    if (pending?.read === readVehicles && pending.generation === revision.current) return pending.task;
    const task = readVehicles().finally(() => {
      if (pendingRead.current?.task === task) pendingRead.current = undefined;
    });
    pendingRead.current = { read: readVehicles, generation: revision.current, task };
    return task;
  }, [readVehicles]);
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  useEffect(() => {
    if (!connection?.deviceId || !enabled || !connection.vehicles.length || missingMatch) return;
    if (!visible?.checkedAt || Date.now() - visible.checkedAt >= 120_000) void refreshRef.current();
    const timer = setInterval(() => { if (!document.hidden) void refreshRef.current(); }, 120_000);
    return () => clearInterval(timer);
  }, [connection?.deviceId, !!connection?.vehicles.length, !!missingMatch, enabled, vin]);

  async function updateStudio(input: string, signal?: AbortSignal) {
    if (!connection || !key) throw new BackendError('conflict');
    const generation = revision.current;
    ++refreshNumber.current;
    return serial(async () => {
      if (generation !== revision.current || key !== current.current.key) throw new BackendError('conflict');
      const next = await renewStudioToken(connection, input, signal, key);
      if (generation !== revision.current || key !== current.current.key) return;
      ++refreshNumber.current;
      const updated = { ...next, recordKey: key };
      if (generation === revision.current && key === current.current.key) {
        setLoaded({ owner: key, connection: updated, configured: true, issue: '', checkedAt: Date.now() });
      }
      return updated.vehicles;
    });
  }
  async function pair(kind: BackendConnection['kind'], url: string, code: string, signal?: AbortSignal, lan = false, studioToken?: string) {
    if (!key || !vin || !visible || visible.connection) throw new BackendError('conflict');
    const generation = ++revision.current;
    const next = await pairBackend(kind, url, code, signal, 'history', lan, studioToken);
    try {
      if (!vehicleRef(next, vin)) throw new BackendError('record_vehicle_missing', true);
      const check = () => {
        signal?.throwIfAborted();
        if (current.current.key !== key || current.current.vin !== vin || revision.current !== generation) throw new BackendError('conflict');
      };
      await serial(async () => {
        check();
        const stored = await secureGet<{ token?: string }>(key);
        check();
        if (stored?.token) throw new BackendError('conflict');
        await secureSet(key, next);
        try { check(); }
        catch (error) {
          if (stored) await secureSet(key, stored);
          else await secureRemove(key);
          throw error;
        }
        setLoaded({ owner: key, configured: true, issue: '', checkedAt: Date.now(), connection: { ...next, recordKey: key } });
      });
    } catch (error) {
      void unlink(next).catch(() => {});
      signal?.throwIfAborted();
      throw new BackendError(error instanceof BackendError ? error.code : 'record_save', true);
    }
  }
  async function disconnect() {
    if (!key || current.current.key !== key) return;
    const generation = ++revision.current;
    await serial(async () => {
      const stored = await secureGet<{ token?: string }>(key);
      if (connection && stored?.token && stored.token !== connection.token) throw new BackendError('conflict');
      await secureRemove(key);
      if (current.current.key === key && revision.current === generation) setLoaded({ owner: key, configured: false, issue: '', connection: null });
    });
    if (connection) {
      try { await unlink(connection); }
      catch { throw new Error('本机已断开，请在记录后端确认撤销设备。'); }
    }
  }
  return { connection, vehicleRef: ref, pair, disconnect, refresh, updateStudio, configured: !!visible?.configured,
    checkedAt: visible?.checkedAt, recording: ref && visible?.checkedAt ? connection?.vehicles.find(car => car.id === ref)?.recording : undefined,
    loading: !!key && !visible, waitingForMatch: !!missingMatch && (!deadline || deadline > Date.now()),
    issue: visible?.issue || (connection && vin && !ref ? missing : '') };
}
