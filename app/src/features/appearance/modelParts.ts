import type { CarState } from '../../data/types';
import { modelOpenings } from './c10Review.ts';

type BodyReport = Pick<CarState, 'doorOpen' | 'windowPercent' | 'trunkOpen' | 'windshieldDefrost' | 'mirrorHeat' | 'charging'>;
type DemoParts = {
  window: 'closed' | 'vent' | 'half' | 'full';
  demoWindows?: number[];
  demoDoors?: boolean[];
  trunk: boolean;
  mirrorHeat: boolean;
  demoDefrost?: boolean;
  demoBonnet?: boolean;
  demoLowBeam?: boolean;
  climate: { on: boolean; preset?: string };
};

export function demoWindows(settings: DemoParts) {
  const percent = { closed: 0, vent: 10, half: 50, full: 100 }[settings.window];
  return settings.demoWindows ?? [percent, percent, percent, percent];
}

const flag = (value: unknown) => typeof value === 'boolean' ? Number(value) : undefined;

// The iframe gets normalized drawing parameters only, never a vehicle report or identifiers.
export function modelPose(report?: BodyReport, demo?: DemoParts, demoCharge?: CarState['charging']) {
  const doors = demo ? demo.demoDoors : report?.doorOpen;
  const charging = demo ? demoCharge : report?.charging;
  const openings = modelOpenings(demo ? demo.trunk : report?.trunkOpen ?? null,
    demo ? demoWindows(demo) : report?.windowPercent ?? []);
  return {
    t: 'vehicle', snapshot: true, ...openings,
    doorLF: flag(doors?.[0]), doorRF: flag(doors?.[1]), doorLR: flag(doors?.[2]), doorRR: flag(doors?.[3]),
    mirrors: flag(demo ? demo.mirrorHeat : report?.mirrorHeat),
    demist: flag(demo ? demo.demoDefrost || demo.climate.on && demo.climate.preset === 'def' : report?.windshieldDefrost),
    charging: charging && charging !== 'unknown' ? Number(charging === 'charging') : undefined,
    charger: charging && charging !== 'unknown' ? Number(charging !== 'unplugged') : undefined,
    // These two switches are for the local demo only. Neither time nor lock state implies their position.
    bonnet: flag(demo?.demoBonnet), lowBeam: flag(demo?.demoLowBeam),
  };
}
