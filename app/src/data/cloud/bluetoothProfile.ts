// Optional controller hints belong to a single enrollment. They never confer access.
export type BluetoothProfile = { protocolMinor?: 8 | 9; calibration?: string };
type Row = Record<string, unknown>;

function protocolMinor(value: unknown): 8 | 9 | undefined {
  if (typeof value !== 'string' || value.length > 64) return;
  const version = value.trim();
  if (/^1\.8(?:\.\d{1,3})?$/.test(version)) return 8;
  if (/^(?:1\.9|2\.\d{1,3})(?:\.\d{1,3})?$/.test(version)) return 9;
}

function calibration(value: unknown) {
  if (typeof value !== 'string' || !/^\d{1,3};\d{1,3}\.\d{2};\d{1,3};\d{1,3}$/.test(value)) return;
  const [distance, coefficient, unlock, lock] = value.split(';').map(Number);
  if (distance < 1 || distance > 255 || coefficient < 0.01 || coefficient > 655.35 ||
      unlock < 1 || lock > 255 || lock - unlock < 4) return;
  return value;
}

function unique<T>(values: (T | undefined)[]) {
  const known = new Set(values);
  known.delete(undefined);
  return known.size === 1 ? known.values().next().value : undefined;
}

// Only pass config["4"] as controller. Other version fields may describe the firmware.
export function bluetoothProfile(vin: string, controller: Row, ...sources: Row[]): BluetoothProfile {
  const rows = [controller, ...sources].filter(row => row.vin == null || row.vin === vin);
  const protocolMinorValue = unique(rows.flatMap(row => [
    protocolMinor(row.protocolVersion), row === controller ? protocolMinor(row.version) : undefined,
    protocolMinor(typeof row.bluetoothInfo === 'string' && row.bluetoothInfo.length <= 256
      ? row.bluetoothInfo.split(',').at(-1) : undefined),
  ]));
  const text = unique(rows.map(row => calibration(row.anchorPointParams)));
  return { ...(protocolMinorValue && { protocolMinor: protocolMinorValue }), ...(text && { calibration: text }) };
}
