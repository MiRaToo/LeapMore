import { Capacitor, registerPlugin } from '@capacitor/core';
import { deleteLocalSecret, readLocalSecret, writeLocalSecret } from './localVault.ts';

import type { Vehicle } from '../data/types';
import type { LiveVehicles } from '../data/cloud/LiveClient';

interface VaultPlugin {
  pausedKeyStatus(options: { scope: string; vehicleId: string }): Promise<{ status: unknown }>;
  credentials(options: { account: string; device: string; checkAccount: boolean; rejectedAccount?: string; rejectedCar?: string }): Promise<LiveVehicles>;
  rememberVehicles(options: { account: string; device: string; vehicles: Vehicle[] }): Promise<void>;
  get(options: { key: string }): Promise<{ value?: string } | undefined>;
  set(options: { key: string; value: string }): Promise<void>;
  remove(options: { key: string }): Promise<void>;
  biometricsAvailable(): Promise<{ available: boolean }>;
  getWithBiometrics(options: { key: string; action?: string }): Promise<{ value?: string } | undefined>;
}
export const androidSessionVault = () => Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('LeapVault') ? vault : null;
const vault = registerPlugin<VaultPlugin>('LeapVault');
const memory = new Map<string, string>();

export const isNative = () => Capacitor.isNativePlatform();

export type SavedKeyStatus = 'none' | 'paused' | 'pending' | 'unknown';

// Only read the enum supplied by the vault. Do not fall back to the direct
// session, the BLE driver or a key export on older native builds.
export async function pausedKeyStatus(scope: string, vehicleId: string): Promise<SavedKeyStatus> {
  if (!scope.startsWith('backend:') || !vehicleId || !['android', 'ios'].includes(Capacitor.getPlatform()) ||
      !Capacitor.isPluginAvailable('LeapVault')) return 'unknown';
  try {
    const result = await vault.pausedKeyStatus({scope, vehicleId});
    if (result && Object.keys(result).length === 1 && (result.status === 'none' || result.status === 'paused' ||
      result.status === 'pending')) return result.status;
  } catch { /* An inaccessible vault is not proof that a key was deleted. */ }
  return 'unknown';
}

export class LocalSessionStorageError extends Error {
  constructor() { super('无法保存本地会话，请检查浏览器的网站存储设置。'); }
}

export const usesLocalSessionVault = () => import.meta.env?.DEV && typeof location !== 'undefined'
  && ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname);
const persistLocally = (key: string) => usesLocalSessionVault()
  && (['leapmotor-session', 'ha-credential', 'leapmore-backend', 'leapmore-backend-handoff'].includes(key)
    || key.startsWith('history-transfer:') || key.startsWith('remote-control:') || key.startsWith('backend-state:') || key.startsWith('backend-records:'));

export async function biometricsAvailable() {
  return isNative() && (await vault.biometricsAvailable().catch(() => ({ available: false }))).available;
}

export async function secureGetWithBiometrics<T>(key: string, action?: string): Promise<T | null> {
  if (!isNative()) throw new Error('本机不支持系统生物识别。');
  const value = (await vault.getWithBiometrics({ key, action }))?.value;
  return value ? JSON.parse(value) as T : null;
}

export async function secureGet<T>(key: string): Promise<T | null> {
  const value = isNative() ? (await vault.get({ key }))?.value :
    persistLocally(key) ? await readLocalSecret(key) : memory.get(key);
  return value ? JSON.parse(value) as T : null;
}
export async function secureSet(key: string, value: unknown) {
  const data = JSON.stringify(value);
  if (isNative()) await vault.set({ key, value: data });
  else if (persistLocally(key)) {
    try { await writeLocalSecret(key, data); }
    catch { throw new LocalSessionStorageError(); }
  }
  else memory.set(key, data);
}
export async function secureRemove(key: string) {
  if (isNative()) await vault.remove({ key });
  else if (persistLocally(key)) await deleteLocalSecret(key);
  else memory.delete(key);
}
