export function isPressureReading(n: number | null | undefined): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0;
}

export function tireSummary(readings: readonly (number | null)[], range: { min: number; max: number }) {
  const reported = readings.slice(0, 4).filter(isPressureReading);
  return {
    lowest: reported.length ? Math.min(...reported) : null,
    alert: reported.some(n => n < range.min || n > range.max),
  };
}
