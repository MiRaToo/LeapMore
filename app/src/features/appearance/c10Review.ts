import type { Vehicle } from '../../data/types.ts';

// The local simulation records its demo charge at sample_frame(step=8).
export const reviewChargingStation = { lat: 39.9134, lon: 116.4006, name: '模拟充电站' };

// Only the standalone server's two synthetic VINs on the explicitly configured loopback origin.
// Never switch the account to demo mode or expose the prototype to real cars or historical grants.
export function isReviewC10(origin: string, backend: { kind: string; url: string } | null | undefined,
  car: Pick<Vehicle, 'vin' | 'carType' | 'backendAccess'> | undefined) {
  return /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) &&
    backend?.kind === 'server' && backend.url === origin && car?.carType === 'C10' &&
    /^TEST0{12}[12]$/.test(car.vin) && car.backendAccess?.media === true && car.backendAccess.historyOnly === false;
}

function opening(percent: number | null | undefined) {
  return typeof percent === 'number' && percent >= 0 && percent <= 100 ? percent / 100 : undefined;
}

// The viewer accepts normalized positions. Missing samples must not animate a false close.
export function modelOpenings(trunk: boolean | null, windows: readonly (number | null | undefined)[]) {
  const [lf, rf, lr, rr] = windows;
  return { trunk: typeof trunk === 'boolean' ? Number(trunk) : undefined,
    lf: opening(lf), rf: opening(rf), lr: opening(lr), rr: opening(rr) };
}

export function c10Pose(trunk: boolean | null, windows: readonly (number | null | undefined)[],
  speed: number | null, moving: boolean) {
  return { t: 'vehicle', ...modelOpenings(trunk, windows),
    speed: moving && speed != null && Number.isFinite(speed) && speed > 0 ? Math.min(200, speed) : 0 };
}
