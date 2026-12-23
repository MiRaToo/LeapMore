import { request } from '../../platform/network.ts';
import { compareVersions, officialWebsite } from '../releases.ts';

type Deployment = 'ha' | 'docker' | 'studio';
export type BackendUpdateTarget = {
  instanceId: string;
  read: (signal: AbortSignal) => Promise<unknown>;
};
export type BackendUpdate =
  | { status: 'unreachable' }
  | { status: 'unknown'; deployment?: Deployment }
  | { status: 'unavailable' | 'current'; installed: string }
  | { status: 'new'; installed: string; latest: string; notes: string[]; deployment?: Deployment; managed: boolean };

const stableVersion = (value: unknown): value is string =>
  typeof value === 'string' && /^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/.test(value);

export function backendRelease(value: unknown) {
  if (!value || typeof value !== 'object') return;
  const { schema, version, notes } = value as Record<string, unknown>;
  if (schema !== 1 || !stableVersion(version) || !Array.isArray(notes) || notes.length > 8 ||
      !notes.every((note): note is string => typeof note === 'string' && !!note.trim() &&
        [...note].length <= 160 && !/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(note))) return;
  // Only plain text goes to the UI. Ignore all installer, deployment and link fields.
  return { version, notes: notes.map(note => note.trim()) };
}

export async function checkBackendUpdate(target: BackendUpdateTarget, signal: AbortSignal): Promise<BackendUpdate> {
  const info = await target.read(signal).catch(() => null);
  signal.throwIfAborted();
  if (!info || typeof info !== 'object') return { status: 'unreachable' };
  const { instance_id, backend_version: installed, deployment, managed_updates } = info as Record<string, unknown>;
  if (instance_id !== target.instanceId) return { status: 'unreachable' };
  const kind = deployment === 'ha' || deployment === 'docker' || deployment === 'studio' ? deployment : undefined;
  if (!stableVersion(installed)) return { status: 'unknown', deployment: kind };

  // The public check is separate from the paired transport and contains no device or version parameters.
  const feed = await request<unknown>(officialWebsite + 'downloads/backend/latest.json', { signal }).catch(() => null);
  signal.throwIfAborted();
  const release = backendRelease(feed);
  if (!release) return { status: 'unavailable', installed };
  if (compareVersions(release.version, installed) <= 0) return { status: 'current', installed };
  return { status: 'new', installed, latest: release.version, notes: release.notes, deployment: kind,
    managed: kind === 'studio' && managed_updates === true };
}
