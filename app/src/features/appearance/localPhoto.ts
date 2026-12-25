export async function photoData(file: File) {
  if (!file.size || file.size > 16 * 1024 * 1024) throw new Error('请选择不超过 16 MB 的图片。');
  const head = new Uint8Array(await file.slice(0, 32).arrayBuffer());
  const tag = (i: number, n: number) => String.fromCharCode(...head.slice(i, i + n));
  const type = head[0] === 255 && head[1] === 216 && head[2] === 255 ? 'image/jpeg' :
    head[0] === 137 && tag(1, 3) === 'PNG' ? 'image/png' : tag(0, 4) === 'RIFF' && tag(8, 4) === 'WEBP' ? 'image/webp' :
    tag(4, 4) === 'ftyp' && ['heic', 'heix', 'mif1', 'hevc'].includes(tag(8, 4)) ? 'image/heic' : '';
  if (!type) throw new Error('请选择 JPG、PNG、WebP 或系统支持的 HEIC 照片。');
  const url = URL.createObjectURL(file.slice(0, file.size, type));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const w = image.naturalWidth, h = image.naturalHeight;
    if (!w || !h || w * h > 48_000_000) throw new Error();
    const scale = Math.min(1, 1920 / Math.max(w, h));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error();
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    // Normalize orientation and remove metadata (including camera GPS).
    const normalized = canvas.toDataURL(type === 'image/jpeg' || type === 'image/heic' ? 'image/jpeg' : 'image/webp', .94);
    if (!normalized.startsWith('data:image/')) throw new Error();
    return normalized;
  } catch { throw new Error('无法解码这张图片，请换用尺寸较小的 JPG 或 PNG。'); }
  finally { URL.revokeObjectURL(url); }
}
