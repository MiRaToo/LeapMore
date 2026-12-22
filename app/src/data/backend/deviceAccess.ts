import type { Vehicle } from '../types.ts';
import { shareExpired } from './protocol.ts';

export function needsDeviceAccess(fullBackend: boolean, path: string, selected: Vehicle | undefined) {
  return fullBackend && path === '/vehicle-access' && !!selected && !selected.backendAccess?.historyOnly &&
    !shareExpired(selected);
}

export function deviceControlOf(reply: unknown, vehicleId: string) {
  const row = reply as { vehicleId?: unknown; control?: unknown } | null;
  return row?.vehicleId === vehicleId && typeof row.control === 'boolean' ? row.control : undefined;
}

// For the access page only. The current list also carries the admin switch.
// A slow local read must not hide that switch, or turn cached rights into a current grant.
export function displayedDeviceControl(observed: boolean | undefined, result: boolean | null | undefined,
  failed: boolean, currentList: Vehicle | undefined) {
  if (!failed) return result === null ? undefined : observed ?? result;
  if (currentList?.backendAccess?.historyOnly !== false) return undefined;
  const listed = currentList.backendAccess.control;
  return listed === true && observed === false ? false : listed;
}

// A device check can veto an old list immediately, never grant control. Only an effective
// vehicle list requested after the veto may restore it, still subject to the state flags.
export class DeviceControlGuard {
  private denied = new Map<string, { vin: string; revision: number }>();
  private observed = new Map<string, { vin: string; revision: number; allowed: boolean }>();
  private change = 0;
  get revision() { return this.change; }

  record(car: Vehicle, allowed: boolean) {
    const result = { vin: car.vin, revision: ++this.change, allowed };
    this.observed.set(car.id, result);
    if (!allowed) this.denied.set(car.id, result);
  }

  status(car: Vehicle) {
    const result = this.observed.get(car.id);
    return result?.vin === car.vin ? result.allowed : undefined;
  }

  restrict(car: Vehicle): Vehicle {
    if (this.denied.get(car.id)?.vin !== car.vin || !car.grants?.control) return car;
    return { ...car, grants: { ...car.grants, control: false } };
  }

  reconcile(cars: Vehicle[], started: number) {
    return cars.map(car => {
      // A later periodic list can supersede the label while this page stays open.
      const seen = this.observed.get(car.id);
      if (seen?.vin === car.vin && seen.revision <= started && car.backendAccess?.control !== undefined) {
        seen.allowed = car.backendAccess.control;
      }
      const veto = this.denied.get(car.id);
      if (veto?.vin === car.vin && veto.revision <= started && car.backendAccess?.control === true &&
          car.grants?.control && !car.backendAccess.historyOnly) {
        this.denied.delete(car.id);
        ++this.change;
      }
      return this.restrict(car);
    });
  }
}

// Some native HTTP bridges only notice AbortSignal after their own timeout. Bound the UI
// wait too. A late response cannot mutate the caller's vehicle list or device decision.
export async function untilAbort<T>(signal: AbortSignal, pending: Promise<T>): Promise<T> {
  let rejectAbort: () => void;
  const stopped = new Promise<never>((_, reject) => {
    rejectAbort = () => reject(signal.reason ?? new Error('aborted'));
    if (signal.aborted) rejectAbort();
    else signal.addEventListener('abort', rejectAbort, { once: true });
  });
  try { return await Promise.race([pending, stopped]); }
  finally { signal.removeEventListener('abort', rejectAbort!); }
}
