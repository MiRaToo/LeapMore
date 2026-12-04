export type EnergyPeriod = 'day' | 'week' | 'month';
export interface EnergyComposition { drive: number; climate: number; other: number }
export type EnergyBreakdown = { [K in keyof EnergyComposition]: number | null };
export interface EnergyWeek {
  from: string;
  through: string;
  parts: EnergyBreakdown;
}

const dayMs = 86_400_000;
const isoDay = (time: number) => new Date(time).toISOString().slice(0, 10);

export function energyWindow(period: EnergyPeriod, today: string) {
  const date = new Date(today);
  if (period === 'week') date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
  if (period === 'month') date.setUTCDate(1);
  return { from: isoDay(date.getTime()), through: today, days: 1 + (Date.parse(today) - date.getTime()) / dayMs };
}

export function previousEnergyWeek(today: string) {
  const monday = Date.parse(energyWindow('week', today).from);
  return { from: isoDay(monday - 7 * dayMs), through: isoDay(monday - dayMs) };
}

export function sumEnergyComposition(rows: { day: string; composition?: EnergyComposition }[], from: string, through: string) {
  const values = new Map<string, EnergyComposition>();
  for (const row of rows) {
    if (row.day >= from && row.day <= through && row.composition) values.set(row.day, row.composition);
  }
  const sum = { drive: 0, climate: 0, other: 0 };
  for (const row of values.values()) {
    sum.drive += row.drive;
    sum.climate += row.climate;
    sum.other += row.other;
  }
  return { parts: values.size ? sum : null, count: values.size };
}
