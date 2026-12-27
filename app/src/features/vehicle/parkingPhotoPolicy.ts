import type { Vehicle } from '../../data/types.ts';
import { parkingPhotoSupport } from '../../data/parkingPhoto.ts';

export function parkingPhotoPolicy(mode: 'demo' | 'cloud' | 'backend' | 'ha' | null,
  vehicle: Pick<Vehicle, 'parkingPhotoSupported' | 'abilities' | 'abilitySource' | 'backendAccess'> | undefined,
  locationGranted: boolean, show: boolean) {
  const capable = parkingPhotoSupport(vehicle);
  const support = mode === 'ha' || !mode || capable === false ? 'unsupported'
    : mode === 'demo' || capable === true ? 'supported' : 'unknown';
  const configurable = !!vehicle && locationGranted && support !== 'unsupported';
  const mediaDenied = mode === 'backend' &&
    (vehicle?.backendAccess?.media !== true || vehicle.backendAccess.historyOnly);
  const visible = configurable && show;
  return { support, configurable, visible, mediaDenied, canRead: visible && !mediaDenied };
}
