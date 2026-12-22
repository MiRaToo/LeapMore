import { useLayoutEffect, useMemo, useRef } from 'react';
import md5 from 'blueimp-md5';
import { ArchiveError, archiveVehicles, vehicleLedger } from '../ha/archive';
import { normalizedVin } from '../ha/discovery';
import { deviceDenial, historyDenial, type HistoryDenial } from '../ha/historyAccess';
import type { HAConfig } from '../ha/schema';
import { useSetting } from '../preferences';
import type { Vehicle } from '../types';
import { shareExpired } from './protocol';

// Keep denials across a restart. A new pairing or a different vehicle cannot
// release an old hold, and a history denial never signs out the phone controller.
export function useHistoryGuard(scope: string, ref: string, vin: string, location: boolean, mileage: boolean,
  expiresAt?: number | null, missingMatch = false) {
  const [holds, setHolds] = useSetting<Record<string, HistoryDenial>>('backend.historyDenied', {});
  const device = md5(JSON.stringify([scope]));
  const car = md5(JSON.stringify([scope, ref]));
  const reason = scope && (holds[device] ?? holds[car] ?? (missingMatch ? 'vehicle_unavailable' : undefined));
  useLayoutEffect(() => {
    if (missingMatch && scope && ref) setHolds(prior => prior[device] || prior[car] ? prior :
      { ...prior, [car]: 'vehicle_unavailable' });
  }, [missingMatch, device, car, scope, ref, setHolds]);
  const current = useRef<object>();
  const guard = useMemo(() => {
    const identity = {};
    let denied = reason;
    function checkCurrent() {
      if (current.current !== identity) throw new DOMException('记录授权范围已变更', 'AbortError');
    }
    function checkHistoryAccess() {
      checkCurrent();
      if (denied) throw new ArchiveError(denied);
      if (!ref || !mileage || expiresAt && expiresAt <= Date.now()) throw new ArchiveError('forbidden');
    }
    function denyHistoryAccess(code: HistoryDenial) {
      if (current.current !== identity || !scope || (denied && (denied !== 'vehicle_unavailable' || code === denied))) return;
      denied = code;
      setHolds(prior => ({ ...prior, [car]: code, ...(deviceDenial(code) && { [device]: code }) }));
    }
    // Both manual and automatic checks must prove access to this car's actual
    // history. An automatic check can never release an explicit refusal.
    let checking: Promise<void> | undefined;
    async function recheck(config: HAConfig | null, vehicles?: Vehicle[] | (() => Promise<Vehicle[]>), signal?: AbortSignal) {
      if (!reason || !config || !vehicles) return;
      if (typeof vehicles === 'function' && reason !== 'vehicle_unavailable') return;
      if (checking) return checking;
      const check = () => {
        checkCurrent();
        signal?.throwIfAborted();
        if (!mileage || (expiresAt && expiresAt <= Date.now())) throw new ArchiveError('forbidden');
      };
      const verify = async () => {
        check();
        const list = typeof vehicles === 'function' ? await vehicles() : vehicles;
        check();
        const fresh = list.find(vehicle => vehicle.id === ref && normalizedVin(vehicle.vin) === vin);
        if (!fresh) throw new ArchiveError('vehicle_unavailable');
        if (!fresh.grants?.mileage || shareExpired(fresh) || (location && !fresh.grants.location)) {
          throw new ArchiveError('forbidden');
        }
        const probe: HAConfig = { ...config, checkHistoryAccess: check, denyHistoryAccess: undefined,
          hideLocation: !location || !fresh.grants.location };
        await archiveVehicles(probe, signal, vin);
        const trips = await vehicleLedger<{ vin: string; trips: unknown }>(probe, vin, 'trips/list', { days: 1, limit: 1 }, signal);
        const charging = await vehicleLedger<{ vin: string; sessions: unknown }>(probe, vin, 'charging/history', { days: 1 }, signal);
        check();
        if (shareExpired(fresh)) throw new ArchiveError('forbidden');
        if (!Array.isArray(trips.trips) || !Array.isArray(charging.sessions)) throw new ArchiveError('invalid_response');
        setHolds(prior => {
          if ((prior[device] ?? prior[car]) !== reason) return prior;
          const next = { ...prior };
          delete next[car];
          delete next[device];
          return next;
        });
      };
      checking = verify().catch(error => {
        const code = historyDenial(error);
        if (reason === 'vehicle_unavailable' && current.current === identity && !signal?.aborted &&
            code && code !== 'vehicle_unavailable') {
          setHolds(prior => (prior[device] ?? prior[car]) !== reason ? prior :
            { ...prior, [car]: code, ...(deviceDenial(code) && { [device]: code }) });
        }
        throw error;
      }).finally(() => { checking = undefined; });
      return checking;
    }
    return { identity, checkHistoryAccess, denyHistoryAccess, recheck };
  }, [reason, scope, device, car, ref, vin, mileage, location, expiresAt, setHolds]);
  useLayoutEffect(() => {
    current.current = guard.identity;
    return () => { current.current = undefined; };
  }, [guard]);
  return { ...guard, reason };
}
