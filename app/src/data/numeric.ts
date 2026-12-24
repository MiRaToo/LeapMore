export const missing = new Set(['', 'unavailable', 'unknown', 'none', 'null', 'nan', '—']);
export const numberOf = (value: unknown): number | null => {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  if (missing.has(String(value).trim().toLowerCase())) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};
