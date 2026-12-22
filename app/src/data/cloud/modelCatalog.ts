export interface PaintColor { tsp: string; name: string; hex: string }

export function parsePaintColors(csv: string): PaintColor[] {
  const lines = csv.replace(/\r\n/g, '\n').split('\n').filter((line) => line.trim());
  if (!lines.length) return [];
  const head = lines[0]!.split(',').map((cell) => cell.trim().replace(/^\uFEFF/, ''));
  const nameIdx = head.indexOf('Desc');
  const tspIdx = head.indexOf('id_TSP');
  const hexIdx = head.indexOf('ColorValue');
  if (nameIdx < 0 || tspIdx < 0 || hexIdx < 0) return [];
  const out: PaintColor[] = [];
  for (const line of lines.slice(1)) {
    const cols = line.split(',');
    if (cols.length <= Math.max(nameIdx, tspIdx, hexIdx)) continue;
    const tsp = cols[tspIdx]!.trim();
    const name = cols[nameIdx]!.trim();
    const hex = cols[hexIdx]!.trim();
    if (!tsp || !name || !/^#[0-9a-f]{6}$/i.test(hex)) continue;
    out.push({ tsp, name, hex: hex.toUpperCase() });
  }
  return out;
}

export function zipName(name: string) {
  if (/[\x80-\xff]/.test(name) && [...name].every(char => char.charCodeAt(0) <= 255)) {
    const bytes = Uint8Array.from(name, char => char.charCodeAt(0));
    for (const encoding of ['utf-8', 'gb18030']) {
      try { return new TextDecoder(encoding, { fatal: true }).decode(bytes).replaceAll('\\', '/'); } catch { /* try the next encoding */ }
    }
  }
  return name.replaceAll('\\', '/');
}

export function viewerParameters(model: Record<string, unknown>) {
  const params = new URLSearchParams();
  for (const [source, target] of Object.entries({ carType: 'car', year: 'year', carTypeCode: 'trim', colorCode: 'color',
    seat: 'seat', roofColor: 'roof', sdkVersion: 'sdk', theme: 'theme', alias: 'alias', radius: 'radius', offset: 'offset' })) {
    const value = model[source];
    if (typeof value === 'string' || typeof value === 'number') params.set(target, String(value));
  }
  if (model.carType === 'B05' && !params.has('alias')) params.set('alias', /ultra/i.test(String(model.carTypeCode)) ? 'Lafa5Ultra' : 'Lafa5');
  return params;
}
