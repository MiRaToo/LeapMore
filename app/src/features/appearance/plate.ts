export type Plate = { kind: 'blue' | 'green'; text: string } | { kind: 'image'; image: string; text?: string };

// Only existing settings use length to recover the color shown by older builds.
export function legacyPlate(value: string | undefined): Plate | null {
  return value ? { kind: value.length === 8 ? 'green' : 'blue', text: value } : null;
}

export function validPlate(value: Plate | null): value is Plate {
  if (!value) return false;
  if (value.kind === 'image') return (value.text === undefined || typeof value.text === 'string') &&
    typeof value.image === 'string' && value.image.startsWith('data:image/png;base64,');
  return (value.kind === 'blue' || value.kind === 'green') && typeof value.text === 'string' && !!value.text.trim();
}

function drawing() {
  const canvas = document.createElement('canvas');
  canvas.width = 960;
  canvas.height = 280;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法生成车牌预览');
  return ctx;
}

// The preview and viewer use the same raster. Text is never interpreted as HTML,
// reformatted as a registration number or sent to the viewer SDK as a string.
export function plateTexture(value: Plate | null, background?: HTMLImageElement): string {
  if (!validPlate(value)) return '';
  if (value.kind === 'image') {
    if (!value.text?.trim() || !background) return value.image;
    const ctx = drawing();
    ctx.drawImage(background, 0, 0, 960, 280);
    ctx.fillStyle = '#fff';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 10;
    ctx.strokeStyle = 'rgba(0,0,0,.75)';
    return withText(ctx, value.text, true);
  }
  const ctx = drawing();
  const green = value.kind === 'green';
  const ink = green ? '#101716' : '#fff';
  const fill = ctx.createLinearGradient(0, 0, 0, 280);
  fill.addColorStop(0, green ? '#f9fff6' : '#135fc6');
  fill.addColorStop(1, green ? '#55d576' : '#0444a3');
  ctx.fillStyle = fill;
  ctx.fillRect(0, 0, 960, 280);
  ctx.strokeStyle = ctx.fillStyle = ink;
  ctx.lineWidth = 8;
  ctx.beginPath();
  ctx.roundRect(16, 16, 928, 248, 15);
  ctx.stroke();
  return withText(ctx, value.text);
}

function withText(ctx: CanvasRenderingContext2D, text: string, outline = false) {
  ctx.font = 'bold 181px "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  if (outline) ctx.strokeText(text, 480, 149, 866);
  ctx.fillText(text, 480, 149, 866);
  return ctx.canvas.toDataURL();
}

export function plateBackground(source: HTMLImageElement, crop: boolean): string {
  const ctx = drawing();
  const w = source.naturalWidth, h = source.naturalHeight;
  const scale = (crop ? Math.max : Math.min)(960 / w, 280 / h);
  ctx.fillStyle = '#141617';
  ctx.fillRect(0, 0, 960, 280);
  ctx.drawImage(source, (960 - w * scale) / 2, (280 - h * scale) / 2, w * scale, h * scale);
  return ctx.canvas.toDataURL();
}
