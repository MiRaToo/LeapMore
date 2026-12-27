import type { Vehicle } from './types.ts';

type PhotoVehicle = Pick<Vehicle, 'parkingPhotoSupported' | 'abilities' | 'abilitySource'>;

// Vehicle-list ability 49 maps to legacy carPer 422. State signal 3638
// describes photo availability, not whether this car supports the feature.
export function parkingPhotoSupport(vehicle?: PhotoVehicle): boolean | undefined {
  if (typeof vehicle?.parkingPhotoSupported === 'boolean') return vehicle.parkingPhotoSupported;
  const codes = vehicle?.abilities;
  if (!codes) return undefined;
  if (vehicle?.abilitySource === 'abilities') return codes.includes('49');
  // A legacy pairing without a carPer field projects an empty list.
  if (!codes.length) return undefined;
  if (vehicle?.abilitySource === 'legacy') return codes.includes('422');
  // Older paired servers may omit the source or send a partial list.
  return codes.includes('49') || codes.includes('422') ? true : undefined;
}
