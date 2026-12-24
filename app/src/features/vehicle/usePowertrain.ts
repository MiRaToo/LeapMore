import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { readSetting, saveSetting } from '../../data/localDatabase';
import { namedPowertrain, preferenceKey, resolvePowertrain } from '../../data/powertrain';
import type { PowertrainPreference, RangeReadings } from '../../data/powertrain';
import type { BackendVehicleClient } from '../../data/backend/client';
import type { CarState, Vehicle } from '../../data/types';

function subscribe(notify: () => void) {
  window.addEventListener('storage', notify);
  window.addEventListener('leapmore-powertrain', notify);
  return () => {
    window.removeEventListener('storage', notify);
    window.removeEventListener('leapmore-powertrain', notify);
  };
}

function persist(key: string, value: PowertrainPreference | RangeReadings['evidence']) {
  saveSetting(key, value);
  window.dispatchEvent(new Event('leapmore-powertrain'));
}

export function usePowertrain(scope: string, vehicle?: Vehicle, state?: CarState,
  backend?: BackendVehicleClient | null, refresh?: () => void) {
  const key = preferenceKey(scope, vehicle?.vin);
  const memoryKey = 'powertrain.knownReev:' + scope;
  const remote = vehicle?.powertrainPreference;
  const supported = remote === 'auto' || remote === 'bev' || remote === 'reev';
  const writable = !!backend && supported && vehicle?.powertrainWritable === true && vehicle.grants?.mileage;
  const local = useSyncExternalStore(subscribe, () => {
    if (!scope) return null;
    const saved = readSetting<unknown>(key, null) ?? readSetting<unknown>('powertrain.preference:' + scope, null);
    return saved === 'bev' || saved === 'reev' || saved === 'auto' ? saved : null;
  });
  const marker = 'powertrain.synced:' + scope;
  const [sync, setSync] = useState<{ scope: string; status: 'pending' | 'failed' | 'saved'; choice: PowertrainPreference }>();
  const sending = useRef(new Set<string>());
  const current = sync?.scope === scope ? sync : undefined;
  // An old 'auto' default must not mask an explicit preference on a new backend.
  const resetting = current?.choice === 'auto' && current.status !== 'saved';
  const preference = local && (local !== 'auto' || resetting) ? local : supported ? remote : 'auto';
  const save = async (choice: PowertrainPreference) => {
    if (!scope || !vehicle || !backend || !writable || !supported || sending.current.has(scope)) return;
    sending.current.add(scope);
    setSync({ scope, choice, status: 'pending' });
    try {
      await backend.setPowertrain(vehicle.id, vehicle.vin, choice, remote);
      saveSetting(marker, choice);
      setSync({ scope, choice, status: 'saved' });
      refresh?.();
    } catch {
      setSync({ scope, choice, status: 'failed' });
      refresh?.();
    } finally {
      sending.current.delete(scope);
    }
  };
  useEffect(() => {
    if (!scope) return;
    // Never replace a different explicit server preference on migration.
    if (local && readSetting(key, null) === null) saveSetting(key, local);
    if (!writable || !supported) return;
    if (local === remote) saveSetting(marker, remote);
    else if (local && remote === 'auto' && readSetting(marker, null) === null) void save(local);
  }, [scope, key, local, remote, writable, marker]);
  const pending = current?.status === 'pending';
  const message = pending ? '正在同步到后端…' : current?.status === 'failed' && local !== remote
    ? '本机设置已保存，后端同步未确认。请刷新后重试。' : '';
  const mismatch = writable && preference !== remote;
  // A legacy boolean did not record whether a model label or actual fuel range set it.
  const known = useSyncExternalStore(subscribe, () => {
    const saved = scope && readSetting<unknown>(memoryKey, null);
    return saved === 'fuel-range' || saved === 'combined-range';
  });
  const named = namedPowertrain([vehicle?.model, vehicle?.carType, vehicle?.declaredPowertrain].join(' '));
  const evidence = state && state.vehicleId === vehicle?.id ? state.rangeReadings?.evidence ?? null : null;
  useEffect(() => {
    if (!scope) return;
    if (preference === 'bev' || named === 'bev') {
      if (known) persist(memoryKey, null);
    } else if (preference === 'auto' && !known && evidence) persist(memoryKey, evidence);
  }, [scope, preference, known, named, evidence, memoryKey]);
  return {
    ...resolvePowertrain(preference, named, evidence, known), preference, evidence,
    syncMessage: message || (!backend ? '动力类型按车辆保存在本机。' :
      !supported ? '仅保存在本机。升级后端后可同步动力类型。' :
      !writable ? '本机可调整显示，修改后端需要记录和控制权限。' :
      mismatch ? '本机和后端的动力类型不同。' : '动力类型与后端同步，影响本车行程记录。'),
    retrySync: !pending && mismatch ? () => void save(preference) : undefined,
    choose: (value: PowertrainPreference) => {
      if (pending) return;
      if (!scope) return;
      if (value === 'bev') saveSetting(memoryKey, null);
      saveSetting(marker, value === remote ? value : null);
      persist(key, value);
      if (writable && value !== remote) void save(value);
      else setSync(undefined);
    },
  };
}
