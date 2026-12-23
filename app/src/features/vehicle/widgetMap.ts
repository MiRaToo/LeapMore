import { CapacitorHttp } from '@capacitor/core';
import { appleMap } from '../../platform/appleMap';
import { mapTiles } from './mapSources';
import { project } from './amapProjection';

async function decode(encoded: string) {
  const image = new Image();
  image.src = 'data:image/png;base64,' + encoded;
  await image.decode();
  return image;
}

// The desktop receives the pin and streets as a single image. Keep these
// fractions in sync with native rendering when cropping to a launcher size.
export const widgetMapAnchor = { x: .74, y: .60 };

// Publish one small raster. The launcher doesn't need coordinates, a Key or a network connection.
export async function widgetMapSnapshot(lat: number, lon: number, apple: boolean, dark: boolean) {
  const canvas = document.createElement('canvas');
  const width = canvas.width = 320, height = canvas.height = 252;
  const ctx = canvas.getContext('2d')!;
  const x = Math.round(width * widgetMapAnchor.x), y = Math.round(height * widgetMapAnchor.y);
  if (apple) {
    // Request enough context on both sides, then crop at MapKit's actual projection.
    const shot = await appleMap.snapshot({ lat, lon, zoom: 16, width: 512, height: 336, satellite: false, dark });
    const image = await decode(shot.image);
    const dx = shot.x - x, dy = shot.y - y;
    if (dx < 0 || dy < 0 || dx + width > shot.width || dy + height > shot.height) throw Error('地图范围不足');
    ctx.drawImage(image, -dx, -dy, shot.width, shot.height);
  } else {
    const center = project(lat, lon, 16);
    const tiles = mapTiles('vector', 16, Math.round(center.x) - x, Math.round(center.y) - y, width - 1, height - 1);
    await Promise.all(tiles.map(async tile => {
      const reply = await CapacitorHttp.get({ url: tile.src, responseType: 'arraybuffer', connectTimeout: 5000, readTimeout: 6000 });
      if (reply.status !== 200 || typeof reply.data !== 'string') throw new Error('地图暂不可用');
      ctx.drawImage(await decode(reply.data), tile.left, tile.top, 256, 256);
    }));
  }
  for (const [radius, color] of [[24, '#1766ca33'], [14, '#ffffff'], [10, '#1166d6']] as const) {
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
  }
  return canvas.toDataURL('image/jpeg', .86).split(',')[1];
}
