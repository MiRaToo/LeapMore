import { useEffect, useMemo, useState } from 'react';
import { plateTexture, validPlate, type Plate } from './plate';

export function usePlateTexture(plate: Plate | null) {
  const src = validPlate(plate) && plate.kind === 'image' ? plate.image : '';
  const [background, setBackground] = useState<HTMLImageElement>();
  useEffect(() => {
    if (!src) {
      setBackground(undefined);
      return;
    }
    // Keep the original background separate so editing never burns in earlier text.
    const image = new Image();
    image.onload = () => setBackground(image);
    image.src = src;
    return () => { image.onload = null; };
  }, [src]);
  return useMemo(() => plateTexture(plate, background?.src === src ? background : undefined),
    [plate, background, src]);
}
