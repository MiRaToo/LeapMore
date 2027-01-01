import type { PreparationPreset } from '../data/cloud/preparation';
import type { WidgetLayouts } from '../features/vehicle/widgetLayout';
import { Capacitor, registerPlugin } from '@capacitor/core';

export type WidgetImage = { image: string; width: number; height: number; actual: boolean };
export type WidgetRender = {
  summary: DesktopState; size: 'small' | 'medium' | 'large'; columns: number;
  width: number; height: number; custom: boolean; fontScale: number;
};
interface DesktopState {
  layouts: WidgetLayouts;
  vehicle: string;
  vehicleName: string;
  vehicleArt?: 'c10' | 'b10';
  reportTime?: string;
  tireBars?: string[];
  tireAlert?: boolean;
  directTarget?: string;
  directActions?: Record<string, string>;
  soc: string;
  range: string;
  rangeLabel: string;
  electricRange?: string;
  fuelRange?: string;
  fuel: string;
  state: string;
  sentry: boolean;
  charging: string;
  chargeStatus: string;
  power: string;
  inside: string;
  locked: string;
  odometer: string;
  colorScheme: 'system' | 'light' | 'dark';
  mapAutoScheme?: 'light' | 'dark';
  climateOn: boolean;
  trunkOpen: boolean;
  lockAction: string;
  climateAction: string;
  trunkAction: string;
  findAction: string;
  simulated: boolean;
  canLocate: boolean;
  mapImage?: string;
  mapSource?: string;
  canLock: boolean;
  canControl: boolean;
  canTrunk: boolean;
  canFind: boolean;
}
interface WidgetStatus {
  extensionPresent: boolean;
  shared: boolean;
  configurationKnown: boolean;
  configured: boolean;
  issue: '' | 'unavailable' | 'empty' | 'unreadable' | 'partial';
  updatedAt: number;
  read: boolean;
  pendingSizes?: string[];
  rangeMissing?: boolean;
  rangeCached?: boolean;
  socCached?: boolean;
}
export type WidgetControlRequest = { action: string; vehicle: string };
type QuickTarget = { id: string; title: string; preset: boolean };
type QuickCatalog = { targets: QuickTarget[]; tiles: Record<string, QuickTarget> };
export type WidgetLaunch = { action?: string; target?: string; invitation?: string; slot?: string; receivedAt?: number };
export type DemoQuickEffect = { action: string; vehicleId: string; preset?: PreparationPreset };
const plugin = registerPlugin<{
  preview(options: WidgetRender): Promise<WidgetImage>;
  hasLargeWidget(): Promise<{ active: boolean }>;
  widgetStatus(): Promise<WidgetStatus>;
  update(options: { summary: DesktopState; cacheScope?: string }): Promise<void>;
  clear(): Promise<void>;
  take(): Promise<WidgetLaunch>;
  takeDemo(): Promise<{effects: string}>;
  publishQuick(options: QuickCatalog | { slots: string }): Promise<void>;
  addTile(options: { slot: string }): Promise<{ message: string }>;
  controlCenterStatus(): Promise<{ available: boolean; kinds?: string[] }>;
  closeControl(): Promise<void>;
  directAvailable(): Promise<{ available: boolean }>;
}>('LeapWidget');
export const widgetBridge = {
  preview: (options: WidgetRender) => plugin.preview(options),
  status: () => plugin.widgetStatus(),
  async hasLargeWidget() { return (await plugin.hasLargeWidget()).active; },
  async takeDemo(): Promise<DemoQuickEffect[]> {
    if (!['android','ios'].includes(Capacitor.getPlatform())) return [];
    return JSON.parse((await plugin.takeDemo()).effects);
  },
  async publishQuick(catalog: QuickCatalog) {
    if (Capacitor.getPlatform() === 'openharmony') {
      // Targets stay in the app. The launcher needs only the visible action names.
      await plugin.publishQuick({ slots: Object.keys(catalog.tiles).join(',') }).catch(() => {});
    } else if (['ios', 'android'].includes(Capacitor.getPlatform())) await plugin.publishQuick(catalog).catch(() => {});
  },
  async addTile(slot: string) { return (await plugin.addTile({ slot })).message; },
  controlCenterStatus: () => plugin.controlCenterStatus(),
  async update(state: DesktopState, cacheScope?: string) {
    if (!Capacitor.isPluginAvailable('LeapWidget')) return false;
    try { await plugin.update({ summary: state, cacheScope }); return true; } catch { return false; }
  },
  async take(): Promise<WidgetLaunch> { return ['openharmony', 'ios'].includes(Capacitor.getPlatform()) ? plugin.take() : {}; },
  async clear() {
    if (!Capacitor.isPluginAvailable('LeapWidget')) return false;
    try { await plugin.clear(); return true; } catch { return false; }
  },
  async closeControl() { await plugin.closeControl().catch(() => {}); },
  async directAvailable() {
    const platform = Capacitor.getPlatform();
    if (platform === 'ios') return (await plugin.directAvailable()).available;
    return platform === 'android' || platform === 'openharmony';
  },
};

export function androidWidgetControl(): WidgetControlRequest | null {
  if (Capacitor.getPlatform() !== 'android') return null;
  const params = new URLSearchParams(location.search);
  const action = params.get('widget-control');
  const vehicle = params.get('vehicle');
  return action && vehicle && ['lock', 'climate', 'trunk', 'find'].includes(action) ? { action, vehicle } : null;
}
