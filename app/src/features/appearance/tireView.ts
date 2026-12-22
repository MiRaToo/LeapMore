/** Vertical limits of the dashboard's tire diagram in renderer CSS pixels. */
export type TireView = { top: number; bottom: number };
/** Axle centers relative to the diagram, front of the vehicle at the top. */
export type TireProjection = { left: number; right: number; front: number; rear: number };

export function tireProjection(value: unknown): TireProjection | null {
  if (!value || typeof value !== 'object') return null;
  const { left, right, front, rear } = value as TireProjection;
  if (![left, right, front, rear].every(Number.isFinite) ||
    !(0 < left && left < .5 && .5 < right && right < 1 &&
      0 < front && front < .5 && .5 < rear && rear < 1)) return null;
  return { left, right, front, rear };
}
