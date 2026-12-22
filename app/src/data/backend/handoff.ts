import { readSetting, saveSetting } from '../localDatabase.ts';
import { secureGet, secureRemove, secureSet } from '../../platform/secure.ts';
import { clearBackend, loadBackend, saveBackend, type BackendConnection } from '../ha/backend.ts';

type Source = { owner: string; deviceId: string; vehicles: { vin: string }[] };
type Intent = { target: string; url: string; kind: string; source: Source | null };
const vaultKey = 'leapmore-backend-handoff';
const flag = 'backend.handoff';

export const handoffPending = () => readSetting<unknown>(flag, false) === true;

async function forgetIntent() {
  await secureRemove(vaultKey);
  saveSetting(flag, false);
}

// Only called after the user confirms a full switch. The marker in preferences
// is a boot hint. It cannot authorize a change or identify either account.
export async function stageHandoff(connection: BackendConnection, source: Source | null) {
  const intent: Intent = { target: connection.accountScope, url: connection.url, kind: connection.kind,
    source: source && { owner: source.owner, deviceId: source.deviceId,
      vehicles: source.vehicles.map(({vin}) => ({vin})) } };
  saveSetting(flag, true);
  try {
    await secureSet(vaultKey, intent);
    // Native vault pauses the old Bluetooth enrollment before saving the pairing.
    await saveBackend(connection);
  } catch (error) {
    await forgetIntent().catch(() => {});
    throw error;
  }
}

export async function rollbackHandoff() {
  await clearBackend();
  await forgetIntent();
}

export async function commitHandoff() {
  // Persist the route before discarding recovery state. React effects may not
  // run if Android kills the WebView while switching into the background.
  saveSetting('activeVehicle', '');
  saveSetting('mode', 'backend');
  await forgetIntent();
}

type Restore = {
  source: () => Promise<Source | null>;
  clear: (expected: Source) => Promise<void>;
  forget: (source: Source) => Promise<void>;
};

// If the process was killed after the vault write, finish the exact switch
// that was confirmed. Never renew a cloud session or use a history-only link.
export async function resumeHandoff(io: Restore) {
  if (!handoffPending()) return null;
  const intent = await secureGet<Intent>(vaultKey);
  const target = intent ? await loadBackend() : null;
  if (!target || !intent || target.accountScope !== intent.target || target.url !== intent.url ||
      target.kind !== intent.kind || !Object.hasOwn(intent, 'source')) {
    await forgetIntent();
    return null;
  }
  const current = await io.source();
  if (current) {
    const saved = intent.source;
    if (!saved?.owner || !saved.deviceId || saved.owner !== current.owner || saved.deviceId !== current.deviceId) {
      // A different direct login superseded the interrupted switch. Only roll
      // back our own pending pairing. Never remove the newer direct account.
      await rollbackHandoff();
      return null;
    }
    await io.clear(saved);
  }
  if (intent.source) await io.forget(intent.source);
  await commitHandoff();
  return target;
}
