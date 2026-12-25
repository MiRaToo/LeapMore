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
    charger: charging && charging !== 'unknown' ? Number(charging !== 'unplugged') : undefined,
    // These two switches are for the local demo only. Neither time nor lock state implies their position.
    bonnet: flag(demo?.demoBonnet), lowBeam: flag(demo?.demoLowBeam),
  };
}

export function normalizePlate(input: string) {
  return input.trim().toUpperCase().replace(/[\s·.-]/g, '');
}
export function validPlate(value: string) {
  return /^[京津冀晋蒙辽吉黑沪苏浙皖闽赣鲁豫鄂湘粤桂琼川贵云藏陕甘青宁新渝][A-Z][A-Z0-9]{5,6}$/.test(value);
}

// Render locally so the plate text never enters viewer URLs, SDK logs or backend requests.
export function plateTexture(plate: string) {
  if (!validPlate(plate)) return '';
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 512;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  const green = plate.length === 8;
  const fill = ctx.createLinearGradient(0, 178, 0, 332);
  fill.addColorStop(0, green ? '#f3fff4' : '#2071d7');
  fill.addColorStop(1, green ? '#54d683' : '#1152b4');
  ctx.fillStyle = fill;
  ctx.fillRect(0, 0, 512, 512);
  ctx.fillStyle = green ? '#14241a' : '#ffffff';
  ctx.font = 'bold 78px "PingFang SC", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const step = 452 / plate.length;
  Array.from(plate).forEach((letter, i) => ctx.fillText(letter, 20 + step * (i + .5) + (i >= 2 ? 20 : 0), 256, step - 4));
  ctx.beginPath();
  ctx.arc(30 + step * 2, 258, 6, 0, 2 * Math.PI);
  ctx.fill();
  return canvas.toDataURL();
}
