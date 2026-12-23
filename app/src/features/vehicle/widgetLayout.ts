import sizes from '../../data/widgetLayout.json';

export type WidgetSize = 'small' | 'medium' | 'large';

// Native sync compiles this same table to platform values. Inputs are logical units,
// so display zoom is already reflected in width and height, never applied twice.
export function widgetLayout(family: WidgetSize, width: number, height: number, fontScale: number) {
  const reserve = sizes.fontReserve;
  const extra = Math.max(0, Math.min(reserve.maxScale, fontScale) - 1);
  const w = width - reserve.width * extra, h = height - reserve.height * extra;
  const rows = sizes[family];
  const fits = (row: typeof rows[number]) => w >= row.width && h >= row.height;
  const tier = fits(rows[2]) ? 2 : fits(rows[1]) ? 1 : 0;
  const tight = h < sizes.shortMedium.height;
  const row = tight && family === 'medium' ? sizes.shortMedium : rows[tier];
  return { ...row, tier, tight };
}
