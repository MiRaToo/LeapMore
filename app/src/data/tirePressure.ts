export function tireSummary(readings: readonly (number | null)[], range: { min: number; max: number }) {
  const reported = readings.slice(0, 4).filter((n): n is number => n !== null && Number.isFinite(n) && n >= 0);
  return {
    lowest: reported.length ? Math.min(...reported) : null,
    alert: reported.some(n => n < range.min || n > range.max),
  };
}
