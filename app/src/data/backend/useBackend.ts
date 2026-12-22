import md5 from 'blueimp-md5';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { focusManager, useQuery, useQueryClient } from '@tanstack/react-query';
import { secureUUID } from '../../platform/secureUUID';
import { secureGet, secureSet, secureRemove } from '../../platform/secure';
import { rememberBackendVehicles, type BackendConnection } from '../ha/backend';
import type { Vehicle } from '../types';
import { BackendVehicleClient } from './client';
import { backendState, shareExpired, type BackendIssue, type BackendState } from './protocol';

// One foreground session per selected vehicle, independent of navigation.
// A native recorder can own the reads. A direct phone session never sends
// its local foreground signal to a history-only backend.
export function useVehicleView(client: BackendVehicleClient | null, vehicleId: string, onEnter: () => void,
  nativeView?: (id: string, active: boolean) => Promise<void>) {
  const current = useRef<{ client: BackendVehicleClient | null; vehicleId: string; id: string }>();
  const [visible, setVisible] = useState(false);
  const enter = useRef(onEnter);
  useLayoutEffect(() => { enter.current = onEnter; });
  useLayoutEffect(() => {
    if (!vehicleId) return;
    let suspended = false;
    const stop = () => {
      const view = current.current;
      current.current = undefined;
      if (!view) return;
      setVisible(false);
      void nativeView?.(view.id, false).catch(() => {});
      view.client?.endView(view.vehicleId, view.id);
    };
    const update = () => {
      if (suspended || document.hidden || !focusManager.isFocused()) { stop(); return; }
      if (current.current) return;
      const view = { client, vehicleId, id: secureUUID() };
      current.current = view;
      setVisible(true);
      queueMicrotask(() => {
        if (current.current !== view) return;
        if (nativeView) void nativeView(view.id, true).catch(() => {
          if (current.current === view) enter.current();
        });
        else enter.current();
      });
    };
    const hide = () => { suspended = true; stop(); };
    const show = () => { suspended = false; update(); };
    const unsubscribe = focusManager.subscribe(update);
    document.addEventListener('visibilitychange', update);
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', show);
    update();
    return () => {
      unsubscribe();
      document.removeEventListener('visibilitychange', update);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', show);
      stop();
    };
  }, [client, vehicleId, nativeView]);
  const getView = () => client && current.current?.client === client && current.current.vehicleId === vehicleId
    ? current.current.id : undefined;
  return { getView, visible };
}

export function useBackendClient(connection: BackendConnection | null) {
  const qc = useQueryClient();
  const [failure, setFailure] = useState<{ session: BackendConnection; issue: BackendIssue }>();
  const reportIssue = useCallback((issue: BackendIssue, vehicleId?: string) => {
    if (!connection) return;
    if (issue === 'vehicle_unavailable') {
      const key = ['cloud', 'vehicles', connection.deviceId, connection.accountScope];
      // A stale coordinator can still list a vehicle whose live frame is
      // rejected. Re-fetching immediately would reselect it and repeat the
      // rejected read. Wait for the regular refresh or an explicit recheck.
      if (vehicleId) void qc.cancelQueries({ queryKey: key, exact: true });
      qc.setQueryData<Vehicle[]>(key, rows => vehicleId
        ? (rows ?? connection.vehicles).filter(v => v.id !== vehicleId) : []);
    } else {
      setFailure({ session: connection, issue });
      if (issue === 'unauthorized') void rememberBackendVehicles(connection, []).catch(() => {});
    }
  }, [connection, qc]);
  const backendClient = useMemo(() => connection && new BackendVehicleClient(connection, reportIssue), [connection, reportIssue]);
  return { backendClient, reportIssue, backendIssue: failure?.session === connection ? failure.issue : undefined };
}

export function useBackendVehicles(connection: BackendConnection | null, refreshed?: Vehicle[]) {
  const qc = useQueryClient();
  const vehicles = refreshed ?? connection?.vehicles;
  const [now, setNow] = useState(Date.now);
  const authorized = useMemo(() => connection ? vehicles?.filter(vehicle => !shareExpired(vehicle, Math.max(now, Date.now()))) : undefined,
    [connection, vehicles, now]);
  useEffect(() => {
    if (!connection || !authorized) return;
    const deadlines = authorized.flatMap(v => v.shared && v.shareExpiresAt ? [v.shareExpiresAt] : []);
    if (!deadlines.length) return;
    const next = Math.min(...deadlines);
    const expire = () => {
      if (Date.now() < next) return;
      setNow(Date.now());
      void qc.invalidateQueries({ queryKey: ['cloud', 'vehicles', connection.deviceId, connection.accountScope], exact: true });
    };
    const timer = setTimeout(() => setNow(Date.now()), Math.max(1, Math.min(2_000_000_000, next - Date.now() + 1)));
    document.addEventListener('visibilitychange', expire);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', expire); };
  }, [connection, authorized, qc]);
  return authorized;
}

const stateKey = (scope: string, car: Vehicle) => 'backend-state:' + md5(JSON.stringify([scope, car.id, car.vin]));
export function discardBackendState(scope: string, car: Vehicle) {
  return secureRemove(stateKey(scope, car));
}

// An encrypted snapshot may be displayed while offline but never enables remote control or recorder ingestion.
export function useBackendSnapshot(connection: BackendConnection | null, car: Vehicle | undefined,
  state: BackendState | undefined, expired: boolean) {
  const key = connection && car && !expired ? stateKey(connection.accountScope, car) : '';
  const snapshot = useQuery({
    queryKey: ['cloud', 'backend-cache', key, car?.grants?.location, car?.grants?.mileage],
    enabled: !!key && !state, retry: false, networkMode: 'always', staleTime: Infinity,
    queryFn: async () => {
      const saved = await secureGet<BackendState>(key);
      return saved && car ? backendState(saved, car) : null;
    },
  });
  useEffect(() => {
    if (!key || !state || !car || state.vehicleId !== car.id) return;
    // Native recorder reports also reach this path and must pass the same validation.
    const save = async () => secureSet(key, backendState(state, car));
    void save().catch(() => {});
  }, [key, state, car]);
  return key && !state ? snapshot.data ?? undefined : undefined;
}

export function useRecoveredReceipt(client: BackendVehicleClient | null, id: string, notify: (text: string) => void) {
  useEffect(() => {
    if (!client || !id) return;
    const controller = new AbortController();
    let busy = false;
    const check = async () => {
      if (busy || document.hidden) return;
      busy = true;
      try {
        const status = await client.recoverCommands(id, controller.signal);
        if (status && !controller.signal.aborted) notify(status === 'confirmed' ? '上次操作已获车辆确认' :
          status === 'failed' ? '上次操作未能执行' : '上次操作仍待确认，请核对车况');
      } catch { /* Keep the request number until a receipt is available. */ }
      finally { busy = false; }
    };
    void check();
    window.addEventListener('online', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      controller.abort();
      window.removeEventListener('online', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [client, id, notify]);
}
