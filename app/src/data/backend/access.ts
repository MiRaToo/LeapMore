import type { QueryClient } from '@tanstack/react-query';
import type { Capability, Vehicle } from '../types.ts';
import type { BackendVehicleClient } from './client.ts';
import { newestPermittedState, shareExpired, type BackendState } from './protocol.ts';

// Device grants and upstream command rights can change without a new pairing or a new report time.
export function capabilityKey(scope: string, vehicle?: Vehicle) {
  return ['cloud', 'capabilities', scope, vehicle?.grants?.control, vehicle?.grants?.location,
    vehicle?.backendAccess?.control, vehicle?.commandRights] as const;
}

// A state reply can narrow rights before the next device-list refresh. Do not leave
// "available" next to a blocked control. Tire readings and eligibility are separate.
export function visibleCapabilities(rows: Capability[] | undefined, control: boolean) {
  if (control) return rows;
  return rows?.map(row => row.status !== 'available' || row.key === 'tpms' || row.key === 'bluetooth' ? row :
    { ...row, status: 'unavailable' as const, reason: '车辆控制未授权' });
}

export async function recheckBackendAccess(qc: QueryClient, client: Pick<BackendVehicleClient, 'readState' | 'getCapabilities'>,
  scope: string, selected: Vehicle, vehicles: Vehicle[], signal: AbortSignal) {
  signal.throwIfAborted();
  const car = vehicles.find(v => v.id === selected.id && v.vin === selected.vin);
  if (!car || shareExpired(car) || car.backendAccess?.historyOnly) return;
  const stateKey = ['cloud', 'state', scope] as const;
  const capabilities = capabilityKey(scope, car);
  // Do not join a request sent before the user saved their changes. Read the server's current
  // projection even when a native recorder owns polling, without forcing a new vehicle report.
  await Promise.all([stateKey, capabilities].map(queryKey => qc.cancelQueries({ queryKey, exact: true })));
  signal.throwIfAborted();
  const results = await Promise.allSettled([
    qc.fetchQuery({ queryKey: stateKey, retry: false, networkMode: 'always', staleTime: 0, queryFn: async context => {
      const frame = await client.readState(car.id, false, context.signal);
      signal.throwIfAborted();
      return newestPermittedState(qc.getQueryData<BackendState>(stateKey), frame);
    } }),
    qc.fetchQuery({ queryKey: capabilities, retry: false, networkMode: 'always', staleTime: 0, queryFn: async context => {
      const rows = await client.getCapabilities(car.id, context.signal);
      signal.throwIfAborted();
      return rows;
    } }),
  ]);
  signal.throwIfAborted();
  for (const result of results) if (result.status === 'rejected') throw result.reason;
}

export function backendReportTime(state?: BackendState) {
  // No reported timestamp on some older cars. Never substitute the backend receipt time for it.
  return state?.reportedAt ?? (state?.reportedAt === undefined && state?.receivedAt == null && state?.updatedAt
    ? state.updatedAt : undefined);
}

export function backendStateDelayed(state?: BackendState, now = Date.now()) {
  const at = backendReportTime(state);
  return state?.freshness === 'stale' || state?.freshness === 'unknown' ||
    !!state && (!at || now - at > 30 * 60_000);
}

export function backendRangeKm(displayed: number | null, state?: BackendState) {
  // Older state responses may omit the per-cycle breakdown.
  return displayed ?? (state?.rangeKm != null && state.rangeKm >= 0 ? state.rangeKm : null);
}
