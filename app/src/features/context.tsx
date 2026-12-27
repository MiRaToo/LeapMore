import { cabinCapabilities, cabinEvidence } from '../data/cabin';
import { cabinMemoryKey, rememberCabin, rememberedCabin } from '../data/cabinMemory';
import { recordingScope, recordingJournalScope, noteRecording, type RecordingEvent } from '../data/recordingDiagnostics';
import { validFrameTime } from '../data/cloud/records';
import { readRecordingOrCloud, supportsManualTrips, useDemoTripRecording, useIOSTripHistory, useIOSTripRecording } from '../platform/iosTrip';
import { createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { focusManager, useQuery, useQueryClient, type QueryObserverResult } from '@tanstack/react-query';
import { VehicleRefresh } from '../data/cloud/vehicleRefresh';
import { useLocation } from 'react-router-dom';
import { demoActiveTrip, demoCabin, demoCapacityKwh, demoChargePowerKw, demoEnergy, demoInitialSoc, demoLocation, demoRecords, demoTires, demoVehicles, haVehicle } from '../data/demo';
import { dailyEnergy, drivingOf, numberOf } from '../data/ha/measurements';
import type { Charge, Trip } from '../data/ha/measurements';
import { normalizeRecordPeriod, type RecordPeriod } from '../data/recordPeriod';
import { combineCharges, combineTrips } from '../data/combinedRecords';
import { isVehicleVin, normalizedVin } from '../data/ha/discovery';
import { copyHistory, copyId, includeCopy, type HistoryCopy } from '../data/historyCopy';
import { loadVehicleHistory, rememberPhoneHistory } from '../data/vinHistory';
import { UnverifiedClearTarget } from '../data/ha/clearTarget';
import { savedLedgerKey } from '../data/ha/cacheKeys';
import { clearLegacyTransfer } from '../data/historyTransfer';
import { clearVehicleArchive, pendingVehicleRows, storeVehicleRows, vehicleHistoryScope } from '../data/vehicleHistory';
import { parkingPhotoPolicy } from './vehicle/parkingPhotoPolicy';
import { useChargeFees } from './records/useChargeFees';
import { allGrants, defaultRecordSource, defaultTariff, sourceUsesHA, sourceUsesPhone, themeAccents, themeModes, useSetting } from '../data/preferences';
import type { Favorite, Grant, Source, ThemeAccent, ThemeMode } from '../data/preferences';
import { loadStateIdentity, saveStateIdentity } from '../platform/stateIdentity';
import type { StateIdentity } from '../data/cloud/stateIdentity';
import { observeRead, responseShape } from '../data/cloud/stateReadTrace';
import { CloudSessionExpired, mapState, nativeVehicleFailure, vehicleCredentialsRejected, vehicleRenewalDue } from '../data/cloud/LiveClient';
import type { LiveVehicles } from '../data/cloud/LiveClient';
import type { VehicleService } from '../data/backend/client';
import { backendRecordingState, backendVehicles, newestPermittedState, restrictVehicle, type BackendState } from '../data/backend/protocol';
import { backendRangeKm, backendReportTime, backendStateDelayed, capabilityKey, recheckBackendAccess, visibleCapabilities } from '../data/backend/access';
import { displayedDeviceControl, needsDeviceAccess } from '../data/backend/deviceAccess';
import { useBackendClient, useBackendVehicles, useBackendSnapshot, useRecoveredReceipt, discardBackendState,
  useVehicleView } from '../data/backend/useBackend';
import { useRecordBackend } from '../data/backend/useRecordBackend';
import { studioOrigin } from '../data/backend/studio';
import { readServiceReport } from '../data/backend/diagnostics';
import { commitHandoff, handoffPending, resumeHandoff, rollbackHandoff, stageHandoff } from '../data/backend/handoff';
import { BackendError, loadBackend, clearBackend, requestBackend, rememberBackendVehicles, renewStudioToken, type BackendConnection } from '../data/ha/backend';
import { applyConfirmedControls, awaitingControlEcho, confirmedStatePatch, controlEchoWindow } from '../data/cloud/remote';
import type { ConfirmedControl, RemoteCommand } from '../data/cloud/remote';
import { CloudRateLimited, readDuringVehicleStateRecovery, recordingTime, retryVehicleStateRead,
  transientVehicleStateFailure, VehiclePolling, vehicleStateRecoveryMs, vehicleStateRetryDelay } from '../data/cloud/polling';
import { useCloudRecords } from '../data/cloud/useRecords';
import type { CarState, Powertrain, Vehicle } from '../data/types';
import { useAutoCheckIn } from './settings/useAutoCheckIn';
import { Capacitor } from '@capacitor/core';
import { useHA } from '../data/useHA';
import { useBackgroundVehicleRecorder } from '../data/phone';
import { deleteDataset, readDataset, updateDataset } from '../data/localDatabase';
import { clearLegacyPhoneRecording, hasBackgroundRecorder, recorder } from '../platform/recorder';
import { failureFacts, failureLabels } from '../data/serviceFailure';
import { readFailure, rememberFailure } from '../data/readDiagnostics';
import { clearCloud, cloudClient, loadCloudSession, savedCloudBinding, rememberCloudVehicles } from './account/session';
import { widgetBridge } from '../platform/widgets';
import { favoriteScope } from '../data/favoriteScope';
import { forgetOperationPin, removeSurfacePin } from '../platform/operationAuth';
import { defaultVehicleEnergy } from '../data/vehicleEnergy';
import { vehicleBatteryPacks } from '../data/batteryPacks';
import { usePowertrain } from './vehicle/usePowertrain';
import { applyRecordEnergy } from '../data/recordEnergy';
import { displayTripRange } from '../data/tripRange';
import { displayedRange, isC10, usableRange } from '../data/powertrain';
import type { VehicleEnergySettings } from '../data/vehicleEnergy';

export type Mode = 'demo' | 'cloud' | 'ha' | 'backend';
export type Scenario = 'normal' | 'stale' | 'offline' | 'pending';
export type ChargeState = CarState['charging'];

function sameCloudCredentials(a: LiveVehicles, b: LiveVehicles) {
  return a.car.accessToken === b.car.accessToken && a.car.hkdfKeyHex === b.car.hkdfKeyHex &&
    a.car.userId === b.car.userId && a.car.expiresAt === b.car.expiresAt && a.account.token === b.account.token;
}
type RemovedNotice = { scope: string; label: '行程' | '充电'; restore: () => Promise<void> };
type Demobar = { scenario: Scenario; updated?: number; driving: boolean; charging: Exclude<ChargeState, 'unknown'> | 'stopped';
  chargeSoc?: number; chargeUnlocked?: boolean; speedKmh?: number;
  powertrain: Powertrain; account: 'normal' | 'expired' | 'empty'; grants: Record<Grant, boolean>; updateAvailable: boolean };
const normalDemo: Demobar = { scenario: 'normal', charging: 'unplugged', driving: __LEAPMORE_DRIVE_REVIEW__, powertrain: 'bev', account: 'normal',
  grants: allGrants, updateAvailable: false };
const systemTheme = matchMedia('(prefers-color-scheme: dark)');
const sampleVehicles: Vehicle[] = __LEAPMORE_LOCAL_LAFA5__ ? [
  { id: 'demo-lafa5', vin: 'DEMO••0505', nickname: '我的 Lafa5', model: 'Lafa5', carType: 'B05',
    year: 2026, declaredPowertrain: 'bev', source: 'fixture', boundOwner: true, seatLayout: 0 },
  ...demoVehicles,
] : demoVehicles;
const subscribeToSystemTheme = (onChange: () => void) => {
  systemTheme.addEventListener('change', onChange);
  return () => systemTheme.removeEventListener('change', onChange);
};
const readSystemTheme = () => systemTheme.matches ? 'dark' : 'light';

function useRemovedRecords(keyPrefix: 'deleted-trips' | 'deleted-charges', scope: string, ownedLegacyScope = '') {
  return useQuery({ queryKey: [keyPrefix, scope], enabled: !!scope, staleTime: Infinity, networkMode: 'always',
    queryFn: async () => {
      const key = keyPrefix + ':' + scope;
      const current = await readDataset<string[]>(key);
      if (current !== undefined || !ownedLegacyScope) return current ?? [];
      const legacy = await readDataset<string[]>(keyPrefix + ':' + ownedLegacyScope);
      return legacy ? updateDataset<string[]>(key, prior => prior ?? legacy) : [];
    } });
}

type Notice = string | RemovedNotice;
const NoticeContext = createContext<Notice>('');
export function useSystemTheme() {
  return useSyncExternalStore(subscribeToSystemTheme, readSystemTheme);
}

function useModel(widgetControl: boolean, setToast: (notice: Notice) => void) {
  const route = useLocation();
  const viewingRecords = route.pathname === '/records';
  const [storedPeriod, setRecordPeriod] = useSetting<RecordPeriod>('recordPeriod', 'week');
  const recordPeriod = normalizeRecordPeriod(storedPeriod);
  useEffect(() => {
    if (storedPeriod !== recordPeriod) setRecordPeriod(recordPeriod);
  }, [storedPeriod, recordPeriod, setRecordPeriod]);
  const recordTab = viewingRecords ? (new URLSearchParams(route.search).get('tab') === 'charges' ? 'charges' : 'trips')
    : route.pathname.startsWith('/charges/') ? 'charges' : route.pathname.startsWith('/trips/') ? 'trips' : route.pathname === '/energy' ? 'energy' : null;
  const qc = useQueryClient();
  const [mode, setMode] = useSetting<Mode | null>('mode', __LEAPMORE_DRIVE_REVIEW__ ? 'demo' : null);
  const [cloud, setCloud] = useState<LiveVehicles | null>(null);
  const [backend, setBackend] = useState<BackendConnection | null>(null);
  const live = mode === 'cloud' || mode === 'backend';
  const [resuming, setResuming] = useState(handoffPending);
  const [resumeIssue, setResumeIssue] = useState(false);
  const retryHandoff = useCallback(() => setResumeIssue(false), []);
  const handoffRecovery = useRef<Promise<BackendConnection | null>>();
  const [booted, setBooted] = useState(!live && !resuming);
  const [cloudExpired, setCloudExpired] = useState(false);
  const [vehicleId, setVehicleId] = useSetting('activeVehicle', '');
  const [names, setNames] = useSetting<Record<string, string>>('names.v2', {});
  const directSource = useSetting<Source>('source', defaultRecordSource);
  const backendSource = useSetting<Source>('backend.source', 'ha');
  const [supplementOwner, setSupplementOwner] = useSetting('backend.phoneSupplementOwner', '');
  const [baseSource, setBaseSource] = mode === 'backend' ? backendSource : directSource;
  // An account's read-only link must not enable a previous HA login for the next phone user.
  const [recordSources, setRecordSources] = useSetting<Record<string, Source>>('recordsBackend.sources', {});
  const recordOwner = mode === 'cloud' && cloud ? 'cloud:' + cloud.account.userId : '';
  const linkedRecords = !!recordOwner && Object.hasOwn(recordSources, recordOwner);
  const storedSource = linkedRecords ? recordSources[recordOwner] : baseSource;
  const setSource = useCallback((next: Source) => {
    if (linkedRecords) setRecordSources(options => ({ ...options, [recordOwner]: next }));
    else setBaseSource(next);
  }, [linkedRecords, recordOwner, setRecordSources, setBaseSource]);
  // Only the original phone-only selection implied explicit background consent.
  const directPhoneChoice = useSetting('chosePhoneRecording', directSource[0] === 'phone');
  const backendPhoneChoice = useSetting('backend.chosePhoneRecording', backendSource[0] === 'phone');
  const [chosePhoneRecording, setChosePhoneRecording] = mode === 'backend' ? backendPhoneChoice : directPhoneChoice;
  const phoneRecordingAvailable = Capacitor.getPlatform() !== 'openharmony';
  const source = !phoneRecordingAvailable && sourceUsesPhone(storedSource)
    ? sourceUsesHA(storedSource) ? 'ha' : defaultRecordSource
    : storedSource;
  useEffect(() => {
    if (source === storedSource) return;
    setSource(source);
    setChosePhoneRecording(false);
  }, [source, storedSource, setSource, setChosePhoneRecording]);
  const [phoneSelection, setPhoneSelection] = useState<{ scope: string } | null>(null);
  const [savedTheme, setTheme] = useSetting<ThemeMode>('theme', 'system');
  const [savedAccent, setThemeAccent] = useSetting<ThemeAccent>('themeAccent', 'blue');
  const theme = Object.hasOwn(themeModes, savedTheme) ? savedTheme : 'system';
  const themeAccent = Object.hasOwn(themeAccents, savedAccent) ? savedAccent : 'blue';
  const preferredTheme = useSystemTheme();
  const colorScheme = theme === 'system' ? preferredTheme : theme;
  const [baseTariff, setTariff] = useSetting('tariff', defaultTariff);
  // A null entry records an explicit skip without fixing a calculated default.
  const [vehicleEnergySettings, setVehicleEnergySettings] = useSetting<Record<string, VehicleEnergySettings | null>>('vehicleEnergy', {});
  const [favoriteSets, setFavoriteSets] = useSetting<Record<string, Favorite[]>>('favorites.v2', {});
  const [widgetScale, setWidgetScale] = useSetting('widget.upperScale', 1);
  const [photoSettings, setPhotoSettings] = useSetting<Record<string, boolean>>('parkingPhoto.visible', {});
  const [widgetArtSettings, setWidgetArtSettings] = useSetting<Record<string, boolean>>('widget.vehicleArt', {});
  const [paintSets, setPaintSets] = useSetting<Record<string, { hex: string; name: string }>>('paint', {});
  const [tireRanges, setTireRanges] = useSetting<Record<string, { min: number; max: number }>>('tireRanges', {});
  const defaultPaint = { hex: '#C4C4BC', name: '苔原灰' };
  const [debug, setDebug] = useState(normalDemo);
  useEffect(() => {
    if (!debug.chargeUnlocked) return;
    const timer = setTimeout(() => setDebug(s => ({ ...s, chargeUnlocked: false })), 60_000);
    return () => clearTimeout(timer);
  }, [debug.chargeUnlocked]);
  const [localRecords, setLocalRecords] = useState(true);
  const [demoRun, setDemoRun] = useState<{ vehicle: string; at: number; ended: boolean }>();
  const [finishedDemoTrips, setFinishedDemoTrips] = useState<Record<string, Trip[]>>({});

  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = colorScheme;
    if (themeAccent === 'blue') {
      for (const property of ['--accent', '--accent-rgb', '--icon-outline', '--on-accent']) root.style.removeProperty(property);
    } else {
      const accent = themeAccents[themeAccent][colorScheme];
      const rgb = [1, 3, 5].map(offset => Number.parseInt(accent.slice(offset, offset + 2), 16)).join(', ');
      root.style.setProperty('--accent', accent);
      root.style.setProperty('--accent-rgb', rgb);
      root.style.setProperty('--icon-outline', accent);
      root.style.setProperty('--on-accent', colorScheme === 'dark' ? '#101820' : '#ffffff');
    }
    root.dataset.accent = themeAccent;
  }, [colorScheme, themeAccent]);
  useEffect(() => {
    // Resolve a confirmed but interrupted full switch before refreshing either
    // session. Sharing one promise avoids duplicate work on StrictMode remount.
    if (resuming) {
      let active = true;
      if (resumeIssue) return;
      handoffRecovery.current ??= resumeHandoff({
        source: savedCloudBinding, clear: clearCloud,
        forget: saved => forgetControls(saved.owner, saved.vehicles),
      });
      void handoffRecovery.current.then(async session => {
        if (session) await widgetBridge.clear().catch(() => {});
        if (!active) return;
        if (session) {
          setMode('backend');
          setVehicleId('');
          setBackend(session);
          setCloudExpired(false);
          setToast('已恢复上次确认的后端连接。');
        } else setToast('上次切换未完成。请检查后端中的设备授权和本机钥匙。');
        setResuming(false);
      }).catch(() => {
        if (!active) return;
        handoffRecovery.current = undefined;
        setResumeIssue(true);
      });
      return () => { active = false; };
    }
    if (mode !== 'cloud' && mode !== 'backend' || mode === 'cloud' && cloud || mode === 'backend' && backend) {
      setBooted(true);
      return;
    }
    let live = true, delay = 1000;
    let timer: ReturnType<typeof setTimeout>;
    async function restore() {
      try {
        if (mode === 'backend') {
          const session = await loadBackend();
          if (live) { setBackend(session); setCloudExpired(!session); setBooted(true); }
        } else {
          const session = await loadCloudSession();
          if (live) { setCloud(session); setCloudExpired(!session); setBooted(true); }
        }
      } catch (error) {
        if (!live) return;
        if (error instanceof CloudSessionExpired || error instanceof BackendError) { setCloudExpired(true); setBooted(true); return; }
        if (delay === 2000) { setBooted(true); setToast('暂时无法读取本机会话，稍后会自动重试。'); }
        timer = setTimeout(restore, delay);
        delay = Math.min(30_000, delay * 2);
      }
    }
    void restore();
    return () => { live = false; clearTimeout(timer); };
  }, [mode, cloud, backend, resuming, resumeIssue]);
  const { backendClient, backendIssue, reportIssue } = useBackendClient(mode === 'backend' ? backend : null);
  const client: VehicleService | null = useMemo(() => mode === 'cloud' && cloud ? cloudClient(cloud) : backendClient, [mode, cloud, backendClient]);
  const account = mode === 'backend' ? backend?.accountScope : cloud?.account.userId;
  const device = mode === 'backend' ? backend?.deviceId : cloud?.deviceId;
  const profileScope = mode === 'cloud' && cloud ? 'cloud:' + cloud.account.userId : backend?.accountScope ?? mode ?? 'local';
  const vehicleListKey = ['cloud', 'vehicles', device, account] as const;
  const cloudVehicles = useQuery({
    queryKey: vehicleListKey,
    enabled: !!client && !cloudExpired && !backendIssue, networkMode: 'always', queryFn: async ({ signal }) => {
      try { return await (backendClient ? backendClient.getVehicles(undefined, signal) :
        readCloudVehicle(signal, vehicleClient => vehicleClient.getVehicles())); }
      catch (error) { if (!signal.aborted) rememberFailure(profileScope, 'list', error); throw error; }
    }, retry: (failures, error) => !backendClient && failures < 1 && (!(error instanceof BackendError) || error.code === 'unavailable') &&
      !(error instanceof CloudSessionExpired) && !vehicleCredentialsRejected(error) && !(error instanceof CloudRateLimited), staleTime: 60_000,
    refetchOnWindowFocus: backendClient ? query => !query.state.error || Date.now() - query.state.errorUpdatedAt > 60_000 ? 'always' : false : undefined,
    refetchInterval: query => backendClient && query.state.error ? 120_000 :
      backendClient || vehicleCredentialsRejected(query.state.error) ? 60_000 : false,
  });
  const authorized = useBackendVehicles(backend, cloudVehicles.data);
  const listedVehicle = authorized?.find(v => v.id === vehicleId);
  const checkDevice = needsDeviceAccess(!!backendClient && !cloudExpired && !backendIssue, route.pathname, listedVehicle);
  const deviceAccess = useQuery({
    queryKey: ['cloud', 'device-access', account, device, listedVehicle?.id, listedVehicle?.vin],
    enabled: checkDevice, networkMode: 'always', retry: false, staleTime: 0,
    queryFn: ({ signal }) => backendClient!.getDeviceControl(listedVehicle!.id, listedVehicle!.vin, signal),
  });
  const latestReport = backend && vehicleId ? qc.getQueryData<BackendState>(['cloud', 'state', backend.accountScope + ':' + vehicleId]) : undefined;
  // Apply the last known restrictions to every car, including one just switched away from.
  // The narrowed list is also the offline source for records and native control bindings.
  const accessible = useMemo(() => backend && backendClient && authorized ? authorized.map(car =>
    restrictVehicle(backendClient.deviceControl.restrict(car),
      qc.getQueryData<BackendState>(['cloud', 'state', backend.accountScope + ':' + car.id]))) : authorized,
  [backend, backendClient, backendClient?.deviceControl.revision, authorized, qc, vehicleId,
    latestReport?.controlAllowed, latestReport?.locationAllowed, latestReport?.mileageAllowed]);
  const hasBackendReport = !!latestReport;
  useEffect(() => {
    if (mode === 'cloud' && cloud && cloudVehicles.data) {
      void rememberCloudVehicles(cloud, cloudVehicles.data).catch(() => {});
      void rememberPhoneHistory(cloud.account.userId, cloudVehicles.data).catch(() => {});
    }
    if (mode === 'backend' && backend && !backendIssue && accessible &&
        (cloudVehicles.data || hasBackendReport || backendClient?.deviceControl.revision)) {
      void rememberBackendVehicles(backend, accessible).catch(() => {});
    }
  }, [mode, cloud, backend, backendClient, backendIssue, cloudVehicles.data, accessible, hasBackendReport]);
  const vehicles = live ? accessible ?? cloudVehicles.data ?? cloud?.vehicles ?? [] : mode === 'ha' ? [haVehicle] : debug.account === 'empty' ? [] : sampleVehicles;
  const vehicle = vehicles.find(v => v.id === vehicleId);
  const currentId = vehicle?.id ?? '';
  const sharedBase = vehicle?.shared === true;
  const grants = mode === 'demo' && !sharedBase ? debug.grants : sharedBase || backend && vehicle?.grants
    ? vehicle?.grants ?? { control: false, location: false, mileage: false } : allGrants;
  const expired = live ? cloudExpired || !!backendIssue : mode === 'demo' && debug.account === 'expired';
  const checkInScope = mode === 'demo' ? 'demo' : mode === 'cloud' && cloud ? profileScope : '';
  const autoCheckIn = useAutoCheckIn(checkInScope, cloud?.account.userId ?? '',
    !!checkInScope && booted && !expired && !widgetControl && (mode === 'demo' || Capacitor.isNativePlatform()));
  const cloudKey = account && currentId ? account + ':' + currentId : '';
  const [controlFeedback, setControlFeedback] = useState<{ key: string; items: ConfirmedControl[] }>();
  const vinScope = (car: Vehicle | undefined) => account && car?.vin ? JSON.stringify([account, car.vin.toUpperCase()]) : '';
  const operationScope = vinScope(vehicle);
  const stateIdentityKey = ['cloud', 'state-identity', operationScope] as const;
  const stateIdentity = useQuery({ queryKey: stateIdentityKey, enabled: live && !!operationScope && !expired,
    queryFn: () => backendClient ? backendClient.readIdentity(currentId).then(reply => reply.identity) :
      loadStateIdentity(account!, vehicle!.vin), staleTime: Infinity, retry: false });
  const backendCapabilities = useQuery({ queryKey: capabilityKey(cloudKey, listedVehicle), enabled: !!backendClient && !!currentId && !expired,
    queryFn: ({ signal }) => backendClient!.getCapabilities(currentId, signal), staleTime: 60_000, gcTime: 0,
    refetchOnWindowFocus: 'always', networkMode: 'always', retry: false });
  useRecoveredReceipt(expired ? null : backendClient, currentId, setToast);
  const readScope = useMemo(() => ({ account, vin: vehicle?.vin }),
    [account, device, vehicle?.vin, currentId, expired, mode]);
  const activeRead = useRef<{ scope: typeof readScope; controller: AbortController } | null>(null);
  useLayoutEffect(() => {
    const read = { scope: readScope, controller: new AbortController() };
    activeRead.current = read;
    return () => { read.controller.abort(); activeRead.current = null; };
  }, [readScope]);
  const controlFeedbackKey = live && !expired && operationScope ? JSON.stringify([cloudKey, operationScope]) : '';
  const usesPhone = sourceUsesPhone(source);
  const usesHA = sourceUsesHA(source);
  // Let an existing pairing undo a change to its old phone recorder. Never
  // offer this extra collector to a new backend pairing.
  const hadPhoneSupplement = mode === 'backend' && !!backend &&
    (usesPhone || backend.accountScope === supplementOwner);
  useEffect(() => {
    if (mode === 'backend' && backend && usesPhone) setSupplementOwner(backend.accountScope);
  }, [mode, backend, usesPhone, setSupplementOwner]);
  const readCloudHistory = !widgetControl && !!client && !!cloudKey && grants.mileage && !expired;
  const recordCloud = readCloudHistory && usesPhone;
  const recordingName = names[favoriteScope(mode, cloudKey, undefined, '', currentId)] || vehicle?.nickname || '我的车辆';
  const manualTrip = useIOSTripRecording(booted && !widgetControl, live && usesPhone && !expired,
    account ?? '', vehicles, vehicle, recordingName);
  const demoRecorder = useDemoTripRecording(mode === 'demo' && !widgetControl && !expired && grants.mileage && supportsManualTrips() ? currentId : '', recordingName, usesPhone);
  const vehiclePolling = useMemo(() => new VehiclePolling(), [cloudKey]);
  const recordBackend = useRecordBackend(mode === 'cloud' ? cloud?.account.userId : undefined, vehicle?.vin, usesHA);
  const recordsOnly = linkedRecords || recordBackend.configured || recordBackend.loading;
  const ha = useHA({ vehicleId: currentId || haVehicle.id, cloudVin: live ? vehicle?.vin : undefined,
    backend: backend ?? recordBackend.connection, recordsOnly, reloadRecords: recordBackend.refresh,
    shareDeadline: vehicle?.shared ? vehicle.shareExpiresAt : undefined,
    standalone: mode === 'ha', enabled: !!currentId && usesHA, viewingSettings: route.pathname.startsWith('/ha'), viewingRecords, viewingTripDetail: route.pathname.startsWith('/trips/'), viewingLocation: route.pathname === '/location' || mode === 'ha' && route.pathname === '/home', viewingCharging: route.pathname === '/charging', recordTab, recordPeriod, suspended: widgetControl,
    location: !expired && !!vehicle && grants.location, mileage: !expired && !!vehicle && grants.mileage });
  const lastHABackgroundCheck = useRef({ url: '', at: 0 });
  const background = useBackgroundVehicleRecorder(recordCloud ? cloudKey : '', phoneSelection,
    chosePhoneRecording, recordCloud && vehicle && account && device ? {
      queue: recordingJournalScope(cloudKey, vehicle.vin), account, device, vehicle: currentId, vin: vehicle.vin, location: grants.location,
    } : null, booted && !widgetControl, report => {
    if (!vehicle || !recordCloud) return;
    let next: CarState;
    try {
      next = backendClient ? backendRecordingState(report.state, currentId, grants.location) :
        mapState(currentId, vehicle.vin, report.payload, report.t03);
    } catch { return; }
    showControlState(next);
    if (document.hidden && source === 'hybrid' && ha.connected && ha.config?.auto && !ha.expired) {
      const now = Date.now(), url = ha.config.url;
      if (lastHABackgroundCheck.current.url !== url || now - lastHABackgroundCheck.current.at >= 120_000) {
        lastHABackgroundCheck.current = { url, at: now };
        void ha.refresh().catch(() => {});
      }
    }
  }, reason => {
    if (backend && (reason === 'ha_auth' || reason === 'studio_auth' || reason === 'upstream_auth' || reason === 'unauthorized')) reportIssue(reason);
    if (reason === 'auth') setCloudExpired(true);
    if (reason === 'revoked' && client) {
      if (backend) { reportIssue('vehicle_unavailable', currentId); return; }
      qc.setQueryData<Vehicle[]>(vehicleListKey, previous => (previous ?? vehicles).filter(item => item.id !== currentId));
      void qc.invalidateQueries({ queryKey: vehicleListKey, exact: true });
    }
  });
  const nativeSampling = manualTrip.state?.ownsSampling === true || background.active;
  async function readCloudVehicle<T>(signal: AbortSignal, read: (vehicleClient: VehicleService, afterCredentialRenewal: boolean) => Promise<T>, retryTransient = false) {
    signal.throwIfAborted();
    if (backendClient) {
      const value = await read(backendClient, false);
      signal.throwIfAborted();
      return value;
    }
    if (!cloud || mode !== 'cloud') throw new CloudSessionExpired();
    const session = cloud;
    let active = session;
    let vehicleClient = client!;
    const renew = async (force: boolean) => {
      const next = await loadCloudSession(force, undefined, active.car.accessToken, session);
      signal.throwIfAborted();
      if (!next) throw new CloudSessionExpired();
      if (!sameCloudCredentials(next, active)) {
        const previous = active;
        active = next;
        setCloud(current => current === previous || current === session ? next : current);
        vehicleClient = cloudClient(next);
      }
    };
    signal.throwIfAborted();
    if (vehicleRenewalDue(session.car, 60_000)) await renew(false);
    try { return await read(vehicleClient, false); }
    catch (error) {
      signal.throwIfAborted();
      const rejected = vehicleCredentialsRejected(error);
      if (rejected) await renew(true);
      else if (!retryTransient || error instanceof CloudRateLimited) throw error;
      return read(vehicleClient, rejected);
    }
  }
  async function controlClient(force = false): Promise<VehicleService> {
    if (backendClient && !expired) return backendClient;
    if (!cloud || mode !== 'cloud') throw new CloudSessionExpired();
    const session = await loadCloudSession(force, undefined, cloud.car.accessToken, cloud);
    if (!session) throw new CloudSessionExpired();
    if (client && sameCloudCredentials(session, cloud)) return client;
    setCloud(current => current === cloud ? session : current);
    return cloudClient(session);
  }
  function showControlState(state: CarState) {
    if (state.vehicleId !== currentId) return;
    qc.setQueryData<CarState>(['cloud', 'state', cloudKey], existing =>
      newestPermittedState(existing, state));
  }
  function showConfirmedControl(command: RemoteCommand, before: CarState, sentAt: number) {
    const patch = confirmedStatePatch(command);
    if (!patch || !controlFeedbackKey || before.vehicleId !== currentId) return;
    if (!qc.getQueryData(['cloud', 'state', cloudKey])) showControlState(before);
    const confirmedAt = Date.now();
    setControlFeedback(previous => {
      const items = previous?.key === controlFeedbackKey ? previous.items.filter(item => awaitingControlEcho(undefined, item, confirmedAt) &&
        !Object.keys(confirmedStatePatch(item.command) ?? {}).some(field => Object.hasOwn(patch, field))) : [];
      return { key: controlFeedbackKey, items: [...items, { command, sentAt, confirmedAt }] };
    });
  }
  function refreshChargePlan() {
    void qc.invalidateQueries({ queryKey: ['cloud', 'charge-plan', cloudKey] });
  }
  const stateQueryKey = ['cloud', 'state', cloudKey] as const;
  // A view belongs to the foreground app and its selected vehicle. Changing
  // routes must not end the host's fast interval or restart its timer.
  const viewing = !!currentId && live && !!client && !expired && !widgetControl;
  const nativeView = useMemo(() => {
    if (!viewing || !nativeSampling || !vehicle?.vin) return;
    if (background.active) {
      const scope = recordingScope(cloudKey), queue = recordingJournalScope(cloudKey, vehicle.vin);
      return (id: string, active: boolean) => recorder.setView({ scope, queue, id, active });
    }
    return manualTrip.setRecordingView;
  }, [viewing, nativeSampling, vehicle?.vin, background.active, cloudKey, manualTrip.setRecordingView]);
  const { getView, visible } = useVehicleView(backendClient, viewing ? currentId : '', () => {
    if (!vehiclePolling.limited()) void cloudState.refetch({ cancelRefetch: false });
  }, nativeView);
  const stateEnabled = !!currentId && live && !!client && !expired && !nativeSampling && (visible || widgetControl);
  const recovery = useMemo(() => ({ deadline: 0 }), [cloudKey]);
  const foregroundRecovery = useRef(false);
  useLayoutEffect(() => {
    foregroundRecovery.current = viewing && !nativeSampling;
  }, [viewing, nativeSampling]);
  const canExtendRecovery = () => foregroundRecovery.current && focusManager.isFocused() && !document.hidden;

  const vehicleRefresh = useMemo(() => new VehicleRefresh<QueryObserverResult<CarState>>(), [readScope]);
  async function fetchVehicleState(signal: AbortSignal) {
    const refresh = vehicleRefresh.beginRead();
    const manual = refresh && vehicleRefresh.isBusy();
    const view = getView();
    if (!view && recordCloud && vehicle && hasBackgroundRecorder()) {
      const result = await recorder.read({ scope: recordingScope(cloudKey), queue: recordingJournalScope(cloudKey, vehicle.vin),
        refresh: true, manual }).catch(error => {
        throw nativeVehicleFailure(error);
      });
      signal.throwIfAborted();
      if (result.owned) {
        if (!result.report) throw new Error('等待原生服务首次车况上报');
        const nativeReport = result.report;
        if (cloud) observeRead(cloud.account.userId, vehicle.vin, () => ({
          operation: 'native-recorder', ...responseShape(nativeReport.payload, vehicle.vin),
        }));
        const state = backendClient ? backendRecordingState(nativeReport.state, currentId, grants.location) :
          mapState(currentId, vehicle.vin, nativeReport.payload, nativeReport.t03);
        if (state.vehicleId !== currentId) throw new Error('车况与所选车辆不一致');
        return newestPermittedState(qc.getQueryData<CarState>(['cloud', 'state', cloudKey]), state);
      }
    }
    const cached = () => qc.getQueryData<CarState>(['cloud', 'state', cloudKey]);
    const download = async () => {
      const diagnose = recordCloud && hasBackgroundRecorder();
      try { vehiclePolling.beforeRequest(); }
      catch (error) {
        if (diagnose) noteRecording(cloudKey, ['rateCooldown'], { error });
        throw error;
      }
      if (diagnose) noteRecording(cloudKey, ['attempt']);
      try {
        const report = backendClient ? await backendClient.readState(currentId, refresh || recordCloud && !view, signal, undefined, view) :
          await readCloudVehicle(signal, (vehicleClient, afterCredentialRenewal) => vehicleClient.getState(currentId, undefined, afterCredentialRenewal));
        if (diagnose && !signal.aborted) {
          const events: RecordingEvent[] = ['reply'];
          const at = recordingTime(report);
          if (!validFrameTime(at)) events.push('invalidTime');
          if (at && at <= (recordingTime(cached()) ?? 0)) events.push('repeat');
          if (report.charging === 'charging') events.push('charging');
          if (!report.charging || report.charging === 'unknown') events.push('unknownCharge');
          noteRecording(cloudKey, events, { reportedAt: at });
        }
        return report;
      }
      catch (error) {
        if (diagnose && !signal.aborted) noteRecording(cloudKey, ['readFailed'], { error });
        if (!signal.aborted) rememberFailure(cloudKey, 'state', error);
        if (error instanceof CloudRateLimited) vehiclePolling.rateLimit();
        throw error;
      }
    };
    const next = !view && manualTrip.binding
      ? await readRecordingOrCloud(manualTrip.binding, signal, cached, download, manual) : await download();
    signal.throwIfAborted();
    vehiclePolling.observe(next);
    const previous = qc.getQueryData<CarState>(['cloud', 'state', cloudKey]);
    return newestPermittedState(previous, next);
  }
  const cloudState = useQuery({
    queryKey: stateQueryKey, enabled: stateEnabled,
    queryFn: ({ signal }) => {
      const state = qc.getQueryState(stateQueryKey);
      if (!state?.fetchFailureCount) return fetchVehicleState(signal);
      const remaining = recovery.deadline - Date.now();
      if (!retryVehicleStateRead(state.fetchFailureCount - 1, state.fetchFailureReason, canExtendRecovery())) {
        throw state.fetchFailureReason;
      }
      return readDuringVehicleStateRecovery(signal, remaining, state.fetchFailureReason, fetchVehicleState);
    },
    // Android may restore native focus before WebView visibility. Only start
    // the first read after the current foreground view has been registered.
    refetchOnWindowFocus: widgetControl ? 'always' : false, networkMode: 'always', retryDelay: vehicleStateRetryDelay,
    retry: (failures, error) => {
      const now = Date.now();
      if (failures === 0) recovery.deadline = now + vehicleStateRecoveryMs;
      return now + vehicleStateRetryDelay(failures) < recovery.deadline && retryVehicleStateRead(failures, error, canExtendRecovery());
    },
    refetchInterval: query => {
      if (query.state.error instanceof CloudSessionExpired) return false;
      if (viewing && !query.state.error) return vehiclePolling.delay(Date.now(), true);
      const liveMap = route.pathname === '/home' || route.pathname === '/location' || recordTab === 'trips';
      return recordCloud || vehiclePolling.limited() || liveMap && query.state.data?.isDriving ? vehiclePolling.delay() : 30_000;
    },
  });
  useEffect(() => {
    if (!stateEnabled) return;
    const filter = { queryKey: ['cloud', 'state', cloudKey], exact: true };
    let mounted = true;
    const unsubscribe = focusManager.subscribe(focused => {
      if (!focused || !foregroundRecovery.current || document.hidden || Date.now() < recovery.deadline) return;
      const state = qc.getQueryState(filter.queryKey);
      if (!state?.fetchFailureCount || state.fetchStatus === 'idle') return;
      // An automatic focus refetch can otherwise join a retry paused before the app was backgrounded.
      void qc.cancelQueries(filter).then(() => {
        if (mounted) void qc.refetchQueries({ ...filter, type: 'active' }, { cancelRefetch: false });
      });
    });
    return () => { mounted = false; unsubscribe(); };
  }, [cloudKey, qc, recovery, stateEnabled]);
  const stateFailure = cloudState.failureReason ?? cloudState.error;
  // A periodic list refresh can detect an in-place grant while the last state still denies it.
  // Recheck once per change. A rejection must not cause a poll loop.
  const listedControl = listedVehicle?.grants?.control;
  const listedLocation = listedVehicle?.grants?.location;
  const lastAccess = useRef<{ key: string; control?: boolean; location?: boolean }>();
  useEffect(() => {
    const previous = lastAccess.current;
    lastAccess.current = { key: cloudKey, control: listedControl, location: listedLocation };
    if (backendClient && stateEnabled && previous?.key === cloudKey &&
        (previous.control === false && listedControl || previous.location === false && listedLocation)) {
      void qc.invalidateQueries({ queryKey: ['cloud', 'state', cloudKey], exact: true }, { cancelRefetch: false });
    }
  }, [backendClient, cloudKey, listedControl, listedLocation, qc, stateEnabled]);
  const stateRecovering = live && !expired && !!stateFailure &&
    transientVehicleStateFailure(stateFailure) && cloudState.isFetching;
  const lastNativeScope = useRef('');
  useEffect(() => {
    const previous = lastNativeScope.current;
    lastNativeScope.current = nativeSampling ? cloudKey : '';
    if (previous && previous === cloudKey && !nativeSampling && client && !expired) {
      void qc.invalidateQueries({ queryKey: ['cloud', 'state', cloudKey], exact: true }, { cancelRefetch: false });
    }
  }, [nativeSampling, cloudKey, client, expired, qc]);
  function selectedRead() {
    if (!client || expired || !vehicle || activeRead.current?.scope !== readScope) throw new Error('请先选择已授权车辆');
    return activeRead.current;
  }
  async function readStateForDiagnostics() {
    const { signal } = selectedRead().controller;
    vehiclePolling.beforeRequest();
    try {
      const state = await readCloudVehicle(signal, (live, renewed) => live.getState(currentId, undefined, renewed), true);
      signal.throwIfAborted();
      showControlState(state);
      return { result: '成功' };
    } catch (error) {
      if (!signal.aborted) {
        if (error instanceof CloudRateLimited) vehiclePolling.rateLimit();
        rememberFailure(cloudKey, 'state', error);
      }
      throw error;
    }
  }
  async function changeStateIdentity(identity: StateIdentity) {
    if (mode !== 'cloud') throw new Error('读取身份由后端管理。');
    const read = selectedRead();
    await saveStateIdentity(account!, vehicle!.vin, identity);
    await qc.cancelQueries({ queryKey: stateIdentityKey, exact: true });
    qc.setQueryData(stateIdentityKey, identity);
    read.controller.signal.throwIfAborted();
    read.controller.abort();
    read.controller = new AbortController();
    const { signal } = read.controller;
    await qc.cancelQueries({ queryKey: ['cloud', 'state', cloudKey], exact: true }, { revert: false });
    signal.throwIfAborted();
    try {
      await readStateForDiagnostics();
      return '已保存，车况已更新';
    } catch (error) {
      signal.throwIfAborted();
      return '身份已保存。' + failureLabels[failureFacts(error).kind];
    }
  }
  function requestVehicleState(notify = false) {
    return vehicleRefresh.request(() => cloudState.refetch({ cancelRefetch: false }),
      () => !!currentId && !expired && activeRead.current?.scope === readScope && !activeRead.current.controller.signal.aborted, notify);
  }
  async function readVehicleReport() {
    const result = await requestVehicleState();
    return result?.isSuccess ? result.data : undefined;
  }
  const powertrainInfo = usePowertrain(live ? operationScope : '', vehicle, live ? cloudState.data : undefined,
    !expired && !backendIssue ? backendClient : null, () => void qc.invalidateQueries({ queryKey: vehicleListKey }));
  const batteryType = live && powertrainInfo.reason !== 'no-fuel-range-evidence' ? powertrainInfo.type : undefined;
  const batteryPacks = useMemo(() => vehicleBatteryPacks(vehicle, batteryType), [vehicle, batteryType]);
  function vehicleEnergyScope(car: Vehicle | undefined) {
    if (!car) return '';
    if (mode === 'demo') return 'demo:' + car.id;
    return account ? vinScope(car) || account + ':' + car.id : '';
  }
  const energyScope = vehicleEnergyScope(vehicle);
  const energySettings = useMemo(() => {
    const saved = vehicleEnergySettings[energyScope];
    if (saved) return saved;
    const defaults = defaultVehicleEnergy(batteryPacks.preset, baseTariff);
    return mode === 'demo' && !batteryPacks.preset ? { ...defaults, capacityKwh: demoCapacityKwh } : defaults;
  }, [vehicleEnergySettings, energyScope, batteryPacks.preset, baseTariff, mode]);
  const tariff = useMemo(() => mode !== 'ha' ? {
    ac: { ...baseTariff.ac, efficiency: energySettings.acEfficiency },
    dc: { ...baseTariff.dc, efficiency: energySettings.dcEfficiency },
  } : baseTariff, [mode, baseTariff, energySettings]);
  const cloudRecords = useCloudRecords(readCloudHistory ? cloudKey : '', currentId, client, recordCloud, grants.location, cloudState.data, energySettings,
    cloudState.dataUpdatedAt, supportsManualTrips(), nativeSampling, vehiclePolling.delay(Date.now(), viewing), vehicle?.vin, batteryType, isC10(vehicle));
  const historyIssue = useIOSTripHistory(readCloudHistory && booted && manualTrip.binding ? JSON.stringify(manualTrip.binding) : '',
    manualTrip.state?.lastSample, manualTrip.state?.phase, cloudRecords.importFrames);
  const stateExpired = cloudState.error instanceof CloudSessionExpired || cloudVehicles.error instanceof CloudSessionExpired;
  useEffect(() => { if (stateExpired && live) setCloudExpired(true); }, [live, stateExpired]);
  const sessionError = recordCloud && cloudRecords.error instanceof CloudSessionExpired ? cloudRecords.error : null;
  useEffect(() => {
    if (mode !== 'cloud' || !sessionError) return;
    let live = true;
    void loadCloudSession(true, undefined, cloud?.car.accessToken, cloud ?? undefined).then(session => {
      if (!live) return;
      if (session) { setCloud(session); setCloudExpired(false); void qc.invalidateQueries({ queryKey: ['cloud'] }); }
      else setCloudExpired(true);
    }).catch(error => { if (live && error instanceof CloudSessionExpired) setCloudExpired(true); });
    return () => { live = false; };
  }, [mode, sessionError]);
  function selectRecordSource(next: Source) {
    if (next === source || !phoneRecordingAvailable && sourceUsesPhone(next)) return;
    // Connecting a history source must not restart a paused phone recording.
    if (sourceUsesPhone(next) === usesPhone) {
      setSource(next);
      return;
    }
    if (recordCloud && !sourceUsesPhone(next)) {
      const at = Math.max(Date.now(), (cloudRecords.frames.at(-1)?.at ?? 0) + 1);
      void cloudRecords.importFrames([{ at, tripBoundary: 'ended', chargeBoundary: true, changed: [], data: {} }])
        .catch(() => setToast('无法保存本次 App 后台记录的结束时间。'));
    }
    setSource(next);
    setChosePhoneRecording(sourceUsesPhone(next));
    if (sourceUsesPhone(next)) demoRecorder.start();
    setPhoneSelection(sourceUsesPhone(next) && cloudKey ? { scope: cloudKey } : null);
  }
  const handledIOSSelection = useRef<typeof phoneSelection>(null);
  useEffect(() => {
    if (!phoneSelection || handledIOSSelection.current === phoneSelection) return;
    if (!recordCloud || cloudKey !== phoneSelection.scope || stateExpired) {
      handledIOSSelection.current = phoneSelection;
      return;
    }
    if (!manualTrip.state || manualTrip.busy) return;
    handledIOSSelection.current = phoneSelection;
    if (!manualTrip.active) void manualTrip.toggle();
  }, [phoneSelection, recordCloud, cloudKey, stateExpired, manualTrip]);
  const simulated = mode === 'demo';
  useEffect(() => {
    if (!controlFeedback) return;
    const prune = () => setControlFeedback(current => {
      if (!current || current !== controlFeedback) return current;
      if (current.key !== controlFeedbackKey) return undefined;
      const items = current.items.filter(item => awaitingControlEcho(cloudState.data, item, Date.now()));
      return items.length === current.items.length ? current : items.length ? { ...current, items } : undefined;
    });
    prune();
    const expiring = controlFeedback.items.find(item => item.command.kind !== 'lock');
    if (!expiring) return;
    const timeout = setTimeout(prune, Math.max(0, expiring.confirmedAt + controlEchoWindow - Date.now()));
    return () => clearTimeout(timeout);
  }, [controlFeedbackKey, cloudState.data, controlFeedback]);
  const cachedBackend = useBackendSnapshot(backend, vehicle, cloudState.data, expired);
  const liveState = (controlFeedback?.key === controlFeedbackKey ? applyConfirmedControls(cloudState.data, controlFeedback.items, Date.now()) : cloudState.data) ?? cachedBackend;
  const cabinReport = useMemo(() => simulated ? { ...demoCabin(currentId), mirrorHeat: currentId === 'demo-b10' ? null : false } :
    liveState?.vehicleId === currentId ? liveState : undefined, [currentId, simulated, liveState]);
  const memoryKey = live && vehicle && account ? cabinMemoryKey(account, vehicle.vin) : '';
  const cabinVehicle = useMemo(() => vehicle && { ...vehicle,
    cabinEvidence: memoryKey ? rememberedCabin(memoryKey, cabinReport) : cabinEvidence(cabinReport) }, [vehicle, memoryKey, cabinReport]);
  useEffect(() => { if (memoryKey && cabinReport) rememberCabin(memoryKey, cabinReport); }, [memoryKey, cabinReport]);
  const cabin = useMemo(() => cabinCapabilities(cabinVehicle), [cabinVehicle]);
  const canSee = (grant: Grant) => !expired && !!vehicle && grants[grant];
  // Recorder settings come from the authorized vehicle list, independently of
  // telemetry, control access checks and the option to download history.
  const checkRecorder = !canSee('mileage') || widgetControl ? undefined
    : mode === 'backend' && backendClient ? async () => (await cloudVehicles.refetch({ cancelRefetch: false })).isSuccess
    : usesHA && recordBackend.vehicleRef ? async () => !!await recordBackend.refresh() : undefined;
  const recorderCheck = !canSee('mileage') ? undefined : mode === 'backend'
    ? cloudVehicles.dataUpdatedAt > 0 && vehicle?.recording
      ? { report: vehicle.recording, checkedAt: cloudVehicles.dataUpdatedAt } : undefined
    : recordBackend.recording && recordBackend.checkedAt
      ? { report: recordBackend.recording, checkedAt: recordBackend.checkedAt } : undefined;
  const canSeeTripLocation = (trip?: Trip) => canSee('location') &&
    (!ha.config?.hideLocation || trip?.source !== 'ha' && !trip?.id.startsWith('ha-trip-'));
  const vehicleReport = backend ? backendReportTime(liveState) : liveState?.reportedAt ?? liveState?.updatedAt;
  const statusTime = backend ? vehicleReport : liveState?.updatedAt;
  const stale = backend ? backendStateDelayed(liveState) : !!statusTime && Date.now() - statusTime > 30 * 60_000;
  const demoSoc = debug.chargeSoc ?? demoInitialSoc;
  const demoRange = Math.round((debug.powertrain === 'reev' ? 362 : 195) * demoSoc / demoInitialSoc);
  const soc = simulated ? demoSoc : liveState?.soc ?? null;
  const powertrain = simulated ? debug.powertrain : powertrainInfo.type;
  const ranges = liveState?.rangeReadings;
  const range = displayedRange(powertrain, ranges, isC10(vehicle));
  const reading = backend ? backendRangeKm(range.km, liveState) : range.km;
  const rangeKm = usableRange(reading, isC10(vehicle) && powertrain === 'bev') ? reading : null;
  const rangeCycle = range.source === 'total' || range.source === 'combined' ? ranges?.cycles?.[range.source] : null;
  const haTemperature = usesHA || mode === 'ha' ? ha.batteryTemperature : null;
  const cloudTemperature = liveState?.batteryMinTempC == null ? null :
    { celsius: liveState.batteryMinTempC, at: vehicleReport, source: 'cloud' as const, heating: liveState.batteryHeating === true };
  const batteryTemperature = cloudTemperature && (!haTemperature || (cloudTemperature.at ?? 0) >= haTemperature.at)
    ? cloudTemperature : haTemperature;
  const current = {
    soc,
    powertrain,
    range: simulated ? demoRange + (powertrain === 'reev' ? 420 : 0) : rangeKm,
    electricRange: simulated ? demoRange : powertrain === 'bev' ? rangeKm : ranges?.ev ?? ranges?.live ?? null,
    rangeLabel: powertrain === 'reev' ? (simulated ? 'CLTC' : rangeCycle ?? '续航') : '续航',
    fuel: powertrain === 'bev' ? null : simulated ? 38 : liveState?.fuelPercent ?? null,
    fuelRange: powertrain === 'bev' ? null : simulated ? 420 : liveState?.fuelRangeKm ?? null,
    locked: simulated ? true : liveState?.locked ?? null,
    sentry: liveState?.sentry ?? null,
    trunkOpen: liveState?.trunkOpen ?? null,
    windowOpen: liveState?.windowOpen ?? null,
    windowPercent: liveState?.windowPercent,
    sunshadeOpen: liveState?.sunshadeOpen ?? null,
    inside: simulated ? 24 : liveState?.insideTempC ?? null,
    batteryTemperature: simulated ? { celsius: 23, at: undefined, source: 'demo' as const, heating: false } : batteryTemperature,
    charging: simulated ? debug.charging === 'stopped' ? 'plugged' as const : debug.charging : liveState?.charging ?? 'unknown',
    chargeStatusCode: simulated ? debug.charging === 'charging' ? 1 : debug.charging === 'done' ? 2 : debug.charging === 'stopped' ? 6 : null : liveState?.chargeStatusCode,
    chargeType: simulated ? 'ac' as const : liveState?.chargeType,
    chargeConnectorLocked: simulated ? !debug.chargeUnlocked && debug.charging !== 'unplugged' : liveState?.chargeConnectorLocked,
    power: simulated ? debug.charging === 'charging' ? demoChargePowerKw : 0 : liveState?.chargingPowerKw ?? null,
    healthCharging: liveState?.healthCharging ?? null,
    climateOn: simulated ? false : liveState?.climateOn ?? null,
    climateTemp: liveState?.climateTempC ?? null,
    climateFan: liveState?.climateFan ?? null,
    climateMode: liveState?.climateMode ?? null,
    seatHeat: liveState?.seatHeat ?? null,
    seatVent: liveState?.seatVent ?? null,
    steeringHeat: liveState?.steeringHeat ?? null,
    mirrorHeat: liveState?.mirrorHeat ?? null,
    driving: simulated ? debug.driving : mode === 'ha' && ha.currentReading ? drivingOf(ha.currentReading) : liveState?.isDriving ?? null,
    speedKmh: simulated ? debug.driving ? debug.speedKmh ?? 48 : 0 : mode === 'ha' ? numberOf(ha.currentReading?.speed) : liveState?.speedKmh ?? null,
    tires: simulated ? demoTires : liveState?.tirePressureKpa ?? [],
    odometer: backend && !grants.mileage ? null : simulated ? 12345 : liveState?.odometer ?? null,
    at: simulated ? undefined : statusTime,
    reportedAt: backend ? liveState?.reportedAt ?? undefined : vehicleReport,
    receivedAt: backend ? (liveState as BackendState | undefined)?.receivedAt : undefined,
    location: backend && !grants.location ? null : simulated ? demoLocation : mode === 'ha' ? ha.currentReading?.position ?? null : liveState?.latitude != null && liveState.longitude != null ?
      { lat: liveState.latitude, lon: liveState.longitude, at: liveState.reportedAt ?? liveState.updatedAt, coordinate: 'gcj02' as const } : null,
  };
  const demoDrivingVehicle = simulated && current.driving && canSee('mileage') ? currentId : '';
  useEffect(() => {
    const at = Date.now();
    setDemoRun(run => (run?.vehicle ?? '') === demoDrivingVehicle ? run :
      demoDrivingVehicle ? { vehicle: demoDrivingVehicle, at, ended: false } : undefined);
  }, [demoDrivingVehicle]);
  const demoTrip = useMemo(() => demoRun && !demoRun.ended && demoRun.vehicle === demoDrivingVehicle
    ? demoActiveTrip(current.soc, current.range, demoRun.at) : null, [current.soc, current.range, demoDrivingVehicle, demoRun]);
  function endDemoTrip(id: string) {
    if (!demoRun || demoTrip?.id !== id) return false;
    const completed = { ...demoTrip, endedAt: demoRun.at, complete: true, manuallyEnded: true };
    const vehicle = demoRun.vehicle;
    setDemoRun(run => run === demoRun ? { ...run, ended: true } : run);
    setFinishedDemoTrips(prior => ({ ...prior, [vehicle]: [completed, ...(prior[vehicle] ?? []).filter(row => row.id !== id)] }));
    return true;
  }
  const canResolveVehicleAddress = current.driving === false && (current.speedKmh ?? 0) <= 0 &&
    !(usesPhone && (cloudRecords.activeTrip || cloudRecords.restoringFrames)) &&
    !(usesHA && ha.connected && (ha.activeTrip || ha.restoringTrips || ha.currentReading && drivingOf(ha.currentReading) === true));
  const scenario = simulated ? debug.scenario : cloudState.isError || !!cachedBackend || backend && liveState?.freshness === 'offline' ? 'offline' as const : stale ? 'stale' as const : 'normal' as const;
  const phoneTripScope = canSee('mileage') && (simulated || readCloudHistory) ?
    JSON.stringify(simulated ? ['demo', currentId] : ['phone', cloudKey]) : '';
  const haTripScope = canSee('mileage') && ha.config?.localScope && ha.vin ? JSON.stringify(['ha', ha.config.localScope, ha.vin]) : '';
  const tripScope = JSON.stringify([phoneTripScope, haTripScope]);
  const favoriteKey = favoriteScope(mode, cloudKey, ha.config?.localScope, ha.vin, currentId);
  const parkingPhoto = parkingPhotoPolicy(mode, vehicle, canSee('location'), photoSettings[favoriteKey] !== false);
  const preferenceKeyFor = (car: Vehicle) => favoriteScope(mode, account ? account + ':' + car.id : '', ha.config?.localScope, ha.vin, car.id);
  const localVehicleName = (car: Vehicle) => names[preferenceKeyFor(car)];
  // Keep the account key solely for legacy reads and for unverified local sources.
  const legacyOwner = (phoneTripScope || haTripScope) && favoriteKey ? JSON.stringify(['private-v2', favoriteKey]) : '';
  const historyVin = normalizedVin(mode === 'ha' ? ha.vin : vehicle?.vin);
  const vinLocation = grants.location && !ha.config?.hideLocation;
  const historyAuthorized = !simulated && legacyOwner && isVehicleVin(historyVin) &&
    (mode === 'ha' ? ha.connected && (!!ha.archiveExport ||
      ha.candidates.some(car => normalizedVin(car.vin) === historyVin)) : cloudVehicles.isSuccess &&
      !!cloudVehicles.data?.some(car => car.id === currentId && normalizedVin(car.vin) === historyVin));
  const shareEnded = vehicle?.shared && vehicle.shareExpiresAt && vehicle.shareExpiresAt <= Date.now();
  const verifiedVin = historyAuthorized && !shareEnded && !expired && grants.mileage && !widgetControl && !ha.historyIssue && !ha.expired &&
    (!(backend || recordBackend.connection) || ha.connected && ha.vin === historyVin) ? historyVin : '';
  const recordVehicleScope = verifiedVin ? vehicleHistoryScope(verifiedVin) : legacyOwner;
  const ownedLegacyScope = !verifiedVin && mode === 'cloud' ? phoneTripScope : '';
  const currentLedger = ha.config?.localScope && ha.vin === verifiedVin && verifiedVin
    ? savedLedgerKey(ha.config, verifiedVin) : undefined;
  const vinHistory = useQuery({
    queryKey: ['vin-history', verifiedVin, legacyOwner, currentLedger, vinLocation, energySettings],
    enabled: !!verifiedVin, networkMode: 'always', staleTime: Infinity, gcTime: 0, retry: false,
    queryFn: ({ signal }) => loadVehicleHistory(verifiedVin, { owner: legacyOwner,
      phone: readCloudHistory ? cloudKey : undefined, ledger: currentLedger }, vinLocation, energySettings, signal),
  });
  const previous = verifiedVin ? vinHistory.data : undefined;
  const combineHistory = useCallback((local: HistoryCopy, synced: HistoryCopy, chargesOnly = false) => {
    const merged = { trips: combineTrips(local.trips, synced.trips), charges: combineCharges(local.charges, synced.charges) };
    return previous ? includeCopy(merged.trips, merged.charges, chargesOnly ? { trips: [], charges: previous.charges } : previous) : merged;
  }, [previous]);
  const { trips: combinedTrips, charges: combinedCharges } = useMemo(() =>
    combineHistory(cloudRecords, ha.records), [cloudRecords.trips, cloudRecords.charges, ha.records, combineHistory]);
  const localTrack = useCallback((trip?: Trip) => {
    if (!trip || !previous || !vinLocation || trip.route.length || trip.mileageRemainder) return;
    const ids = [trip.id, ...(combinedTrips.aliases.get(trip.id) ?? [])];
    return ids.map(id => previous.tracks.get(id)).find(Boolean);
  }, [previous, vinLocation, combinedTrips.aliases]);
  const rawRecords = useMemo(() => {
    if (!grants.mileage || expired || !currentId) return { trips: [], charges: [] };
    if (simulated) {
      const sample = localRecords ? demoRecords() : { trips: [], charges: [] };
      return { ...sample, trips: [...(finishedDemoTrips[currentId] ?? []), ...sample.trips] };
    }
    const records = { trips: combinedTrips.trips, charges: combinedCharges.charges };
    return live ? applyRecordEnergy(records, energySettings) : records;
  }, [grants.mileage, expired, currentId, simulated, localRecords, finishedDemoTrips, combinedTrips, combinedCharges, energySettings, live]);
  const chargeFees = useChargeFees(recordVehicleScope, combinedCharges.aliases, ownedLegacyScope, previous);
  const removedLocal = useRemovedRecords('deleted-trips', recordVehicleScope, ownedLegacyScope);
  const removedCharges = useRemovedRecords('deleted-charges', recordVehicleScope);
  const tripsLoading = vinHistory.isLoading || removedLocal.isLoading || cloudRecords.restoringFrames || ha.restoringTrips;
  const chargesLoading = vinHistory.isLoading || removedCharges.isLoading || cloudRecords.restoringFrames || cloudRecords.loading || ha.restoringCharges;
  const visibleCharges = useMemo(() => {
    const removed = new Set([...(removedCharges.data ?? []), ...(previous?.legacyRemoved?.charges ?? [])]);
    const cutoff = previous?.cleared ?? 0;
    return (rows: Charge[], aliases?: Map<string, string[]>) => removedCharges.isLoading ? [] : !removed.size && !cutoff ? rows : rows.filter(row =>
      (row.endedAt == null || row.endedAt > cutoff) &&
      !removed.has(row.id) && !removed.has(copyId('charge', row)) && !(row.sampledId && removed.has(row.sampledId)) && !aliases?.get(row.id)?.some(id => removed.has(id)));
  }, [removedCharges.data, removedCharges.isLoading, previous]);
  const recorded = useMemo(() => {
    const trips = new Set([...(removedLocal.data ?? []), ...(previous?.legacyRemoved?.trips ?? [])]);
    const cutoff = previous?.cleared ?? 0;
    return {
      trips: removedLocal.isLoading ? [] : !trips.size && !cutoff ? rawRecords.trips : rawRecords.trips.filter(trip =>
        (trip.endedAt == null || trip.endedAt > cutoff) &&
        !trips.has(trip.id) && !trips.has(copyId('trip', trip)) && !trip.formerIds?.some(id => trips.has(id)) && !combinedTrips?.aliases.get(trip.id)?.some(id => trips.has(id))),
      charges: visibleCharges(rawRecords.charges, combinedCharges?.aliases),
    };
  }, [removedLocal.data, removedLocal.isLoading, visibleCharges, rawRecords, combinedTrips, combinedCharges, previous]);
  const [writeIssue, setWriteIssue] = useState('');
  const archived = useRef<{ base: typeof previous; rows: HistoryCopy }>();
  useEffect(() => {
    if (!previous || previous.vin !== verifiedVin) return;
    const controller = new AbortController();
    const known = archived.current?.base === previous ? archived.current.rows : previous;
    const delta = pendingVehicleRows({
      trips: recorded.trips.filter(row => row.source !== 'replay'),
      charges: recorded.charges.filter(row => row.source !== 'replay'),
    }, known);
    if (!delta.trips.length && !delta.charges.length) return;
    void storeVehicleRows(verifiedVin, delta, vinLocation, controller.signal).then(() => {
      if (controller.signal.aborted) return;
      const copy = copyHistory(delta, vinLocation);
      archived.current = { base: previous, rows: { trips: [...known.trips, ...copy.trips], charges: [...known.charges, ...copy.charges] } };
      setWriteIssue('');
    }).catch(() => { if (!controller.signal.aborted) setWriteIssue(verifiedVin); });
    return () => controller.abort();
  }, [previous, verifiedVin, vinLocation, recorded]);
  const c10 = isC10(vehicle);
  const records = useMemo(() => !batteryType ? recorded : {
    ...recorded, trips: recorded.trips.map(row => displayTripRange(row, batteryType, c10)),
  }, [recorded, batteryType, c10]);
  useEffect(() => () => { archived.current = undefined; }, [previous]);
  async function removeFromDevice(kind: 'deleted-trips' | 'deleted-charges', ids: string[]) {
    const queryKey = [kind, recordVehicleScope];
    await qc.cancelQueries({ queryKey, exact: true });
    const key = kind + ':' + recordVehicleScope;
    // An alias may already have been hidden. Undo only what this operation added.
    // Server IDs are scoped to a connection and may be reused by another
    // backend. Only persist time-based vehicle identities for completed rows.
    const added = new Set(verifiedVin ? ids.filter(id => id.startsWith('copy-')) : ids);
    const saved = await updateDataset<string[]>(key, (prior = []) => {
      for (const id of prior) added.delete(id);
      return [...prior, ...added];
    });
    qc.setQueryData(queryKey, saved);
    setToast({
      scope: recordVehicleScope, label: kind === 'deleted-trips' ? '行程' : '充电',
      restore: async () => {
        await qc.cancelQueries({ queryKey, exact: true });
        const restored = await updateDataset<string[]>(key, (prior = []) => prior.filter(id => !added.has(id)));
        qc.setQueryData(queryKey, restored);
      },
    });
  }
  const canDeleteTrip = (id: string) => !!recordVehicleScope && !removedLocal.isError &&
    id !== cloudRecords.activeTrip?.id && id !== ha.activeTrip?.record.id &&
    !combinedTrips?.aliases.get(id)?.includes(cloudRecords.activeTrip?.id ?? '');
  async function deleteTrip(id: string) {
    const trip = records.trips.find(row => row.id === id);
    if (!trip || !canDeleteTrip(id)) throw new Error('这段行程暂时无法删除。');
    await removeFromDevice('deleted-trips', [id, copyId('trip', trip), ...(trip.formerIds ?? []), ...(combinedTrips?.aliases.get(id) ?? [])]);
  }
  const canDeleteCharge = (charge: Charge) => !!recordVehicleScope && !removedCharges.isError && !charge.active &&
    ![charge.id, charge.sampledId, ...(combinedCharges?.aliases.get(charge.id) ?? [])].some(id =>
      !!id && (id === cloudRecords.activeCharge?.id || id === ha.activeCharge?.id));
  async function deleteCharge(id: string) {
    const row = records.charges.find(charge => charge.id === id);
    if (!row || !canDeleteCharge(row)) throw new Error('这次充电暂时无法删除。');
    await removeFromDevice('deleted-charges', [id, copyId('charge', row), ...(row.sampledId ? [row.sampledId] : []), ...(combinedCharges?.aliases.get(id) ?? [])]);
  }
  const favorites = useMemo<Favorite[]>(() => favoriteSets[favoriteKey] ?? (simulated ? [
    { name: '家', address: '上海市浦东新区花木路 · 世纪公园', point: { lat: 31.2158, lon: 121.5506 } }, { name: '公司', address: '上海市浦东新区张江 · 集电港', point: { lat: 31.2116, lon: 121.6272 } },
    { name: '常用充电站', address: '上海市浦东新区 · 龙阳路充电站', point: { lat: 31.2033, lon: 121.5578 } },
  ] : []), [favoriteSets, favoriteKey, simulated]);
  const paintKey = mode === 'backend' ? cloudKey : currentId;
  const paint = paintSets[paintKey] ?? (simulated && vehicle?.model === 'C10' ? { hex: '#ADCEE9', name: '冰川蓝' } : defaultPaint);
  const name = names[favoriteKey] || vehicle?.nickname || '我的车辆';
  const tireRangeKey = cloudKey || currentId;
  const tireRange = tireRanges[tireRangeKey] ?? { min: 200, max: 270 };

  async function forgetControls(owner: string, cars: Pick<Vehicle, 'vin'>[]) {
    const vins = new Set(cars.map(item => item.vin?.toUpperCase()).filter(Boolean));
    const cleared = await Promise.allSettled([...vins].flatMap(vin => {
      const scope = JSON.stringify([owner, vin]);
      return [forgetOperationPin(scope), removeSurfacePin('widget', scope), removeSurfacePin('shortcut', scope)];
    }));
    for (const key of ['operation-auth', 'widget-control-pin', 'shortcut-control-pin']) qc.removeQueries({ queryKey: [key] });
    if (cleared.some(result => result.status === 'rejected')) setToast('部分本机操作授权清理失败，请检查安全存储。');
  }
  async function activateBackend(connection: BackendConnection) {
    const next = { ...connection, vehicles: backendVehicles(connection.vehicles) };
    if (hasBackgroundRecorder()) await recorder.stop({ reason: 'scope-change' });
    const direct = await savedCloudBinding();
    const previous = direct && { ...direct, vehicles: cloud?.account.userId === direct.owner
      ? [...vehicles, ...cloud.vehicles, ...direct.vehicles] : direct.vehicles };
    await stageHandoff(next, previous);
    try { if (previous) await clearCloud(previous); }
    catch (error) { await rollbackHandoff(); throw error; }
    if (previous) await forgetControls(previous.owner, previous.vehicles);
    await widgetBridge.clear().catch(() => {});
    await qc.cancelQueries({ queryKey: ['cloud'] });
    qc.removeQueries({ queryKey: ['cloud'] });
    // Past this point the direct session is gone. Keep the paired connection
    // usable even if preferences cannot be saved until next launch.
    await commitHandoff().catch(() => setToast('已连接后端，切换状态待保存。请检查本机存储空间。'));
    backendSource[1]('ha');
    backendPhoneChoice[1](false);
    setSupplementOwner('');
    setCloud(null);
    setBackend(next);
    setCloudExpired(false);
    setVehicleId('');
    setMode('backend');
  }
  async function updateStudio(input: string, signal: AbortSignal) {
    if (!backend?.studioToken || !backendClient) throw new BackendError('conflict');
    const target = backend;
    const next = await renewStudioToken(backend, input, signal);
    await qc.cancelQueries({ queryKey: vehicleListKey, exact: true });
    qc.setQueryData(vehicleListKey, next.vehicles);
    setCloudExpired(false);
    setBackend(prior => prior === target ? next : prior);
    if (cloudKey) await qc.invalidateQueries({ queryKey: ['cloud', 'state', cloudKey], refetchType: 'none' });
  }
  async function restoreBackend() {
    if (!backendClient || !backend) throw new Error('请重新配对。');
    const signal = activeRead.current?.controller.signal;
    await qc.cancelQueries({ queryKey: vehicleListKey, exact: true });
    const cars = await backendClient.getVehicles(undefined, signal);
    await rememberBackendVehicles(backend, cars);
    signal?.throwIfAborted();
    qc.setQueryData(vehicleListKey, cars);
    setCloudExpired(false);
    setBackend({ ...backend, vehicles: cars });
    if (!expired && ha.historyIssue) await ha.recheckHistory(cars);
    if (cloudKey) await Promise.all([
      qc.invalidateQueries({ queryKey: ['cloud', 'state', cloudKey], exact: true }),
      qc.invalidateQueries({ queryKey: ['cloud', 'capabilities', cloudKey] }),
    ]);
  }
  async function logout() {
    if (mode === 'cloud') {
      if (hasBackgroundRecorder()) await recorder.stop({ reason: 'scope-change' });
      await clearCloud();
      if (cloud) await forgetControls(cloud.account.userId, [...vehicles, ...cloud.vehicles]);
    }
    if (mode === 'backend') {
      if (hasBackgroundRecorder()) await recorder.stop({ reason: 'scope-change' });
      await clearBackend();
      if (backend) {
        const all = [...vehicles, ...backend.vehicles];
        await forgetControls(backend.accountScope, all);
        await Promise.allSettled(all.map(car => discardBackendState(backend.accountScope, car)));
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5_000);
        try { await requestBackend(backend, 'devices/revoke', { device_id: backend.deviceId }, controller.signal); }
        catch { setToast('已断开本机连接。请到个人后端确认撤销本设备。'); }
        finally { clearTimeout(timer); }
      }
      setBackend(null);
    }
    if (mode === 'ha') await ha.disconnect();
    setCloud(null);
    setCloudExpired(false);
    setMode(null);
    setVehicleId('');
    qc.removeQueries({ queryKey: ['cloud'] });
    await widgetBridge.clear();
  }
  function chooseMode(next: Exclude<Mode, 'backend'>, session?: LiveVehicles) {
    setCloud(next === 'cloud' ? session ?? null : null);
    setCloudExpired(false);
    setMode(next);
    const nextVehicles = next === 'cloud' ? session?.vehicles ?? [] : next === 'ha' ? [haVehicle] : sampleVehicles;
    if (!nextVehicles.some(v => v.id === vehicleId)) setVehicleId(next === 'ha' ? haVehicle.id : '');
    if (next === 'ha') setSource('ha');
    else if (next === 'demo') setDebug(normalDemo);
  }
  async function refresh(notify = false) {
    if (live && client && !expired) {
      const result = await requestVehicleState(notify);
      if (!result) return;
      if (notify && result.error instanceof BackendError) {
        // Authorization failures already lead to the connection page with a recovery action.
        if (!['ha_auth', 'upstream_auth', 'unauthorized'].includes(result.error.code)) setToast(result.error.message);
      } else if (notify && !(result.error instanceof CloudSessionExpired)) {
        const reported = backendClient ? backendReportTime(result.data) : result.data?.reportedAt ?? result.data?.updatedAt;
        setToast(result.error ? failureLabels[failureFacts(result.error).kind] + (result.data ? '，显示上次车况' : '，暂无车况') :
          backendClient && result.data?.freshness === 'offline' ? '后端未能读取最新车况，显示上次数据' :
          backendClient && !reported ? '已查询，车辆上报时间未知' :
          reported === vehicleReport ? (backendClient ? '后端已查询，车辆暂无新上报' : '已查询，车辆暂无新上报') :
          backendClient && backendStateDelayed(result.data) ? '已读取车况' : '车况已更新');
      }
      return;
    }
    if (simulated && scenario !== 'pending' && (scenario !== 'offline' || notify)) {
      const updated = Date.now();
      setDebug(s => ({ ...s, scenario: 'normal', updated }));
      if (notify) setToast('演示车况已更新');
    }
    else if (mode === 'ha' && notify) setToast('请登录零跑账号查看实时车况。');
  }
  async function refreshVehicles() {
    if (!client) { await refresh(); return; }
    const read = activeRead.current;
    const check = checkDevice ? deviceAccess.refetch() : undefined;
    try {
      const result = await cloudVehicles.refetch({ cancelRefetch: !!backendClient, throwOnError: true });
      if (backendClient && vehicle && read && read.scope === readScope) {
        await recheckBackendAccess(qc, backendClient, cloudKey, vehicle, result.data ?? [], read.controller.signal);
      }
    } finally { await check; }
  }
  async function clearLocal() {
    const clearHistory = simulated ? undefined : ha.planClearHistory();
    // With HA sync paused there may be no live archive list. The clear plan
    // has checked the selected VIN and its stored HA binding independently.
    const clearVin = verifiedVin || (mode === 'ha' && ha.connected && !ha.expired && clearHistory &&
      isVehicleVin(historyVin) ? historyVin : '');
    if (!simulated && isVehicleVin(historyVin) && !clearVin) throw new UnverifiedClearTarget();
    if (live && hasBackgroundRecorder()) noteRecording(cloudKey, ['disableForCleanup']);
    setSource('off');
    await qc.cancelQueries({ queryKey: ['cloud'], predicate: q => ['charges', 'cached-charges', 'energy'].includes(String(q.queryKey[1])) });
    if (hasBackgroundRecorder()) await recorder.stop({ reason: 'scope-change' });
    await manualTrip.clear();
    if (clearVin) {
      await qc.cancelQueries({ queryKey: ['vin-history', historyVin] });
      await clearVehicleArchive(clearVin);
    }
    await Promise.all([clearHistory?.(), cloudRecords.clear(),
      ...(clearVin ? [clearLegacyTransfer({ scope: legacyOwner, vin: clearVin }),
        deleteDataset('copied-history:' + JSON.stringify([legacyOwner, clearVin]))] : []),
      ...(currentId ? [clearLegacyPhoneRecording(currentId), deleteDataset('phone:' + currentId)] : [])]);
    qc.removeQueries({ queryKey: ['cloud'], predicate: q => ['charges', 'cached-charges', 'energy'].includes(String(q.queryKey[1])) });
    if (clearVin) {
      for (const key of ['charge-fees:', 'charge-rates:']) qc.setQueryData([key + vehicleHistoryScope(clearVin)], []);
      for (const key of ['deleted-trips', 'deleted-charges']) qc.setQueryData([key, vehicleHistoryScope(clearVin)], []);
      await qc.invalidateQueries({ queryKey: ['vin-history', clearVin] });
    }
    if (live && hasBackgroundRecorder()) noteRecording(cloudKey, ['historyCleared']);
    if (simulated) { setLocalRecords(false); setFinishedDemoTrips({}); }
  }

  const diagnosticConnection = mode === 'backend' ? backend : mode === 'cloud' ? recordBackend.connection : null;
  const backendUpdateTarget = !widgetControl && diagnosticConnection ? {
    scope: diagnosticConnection.accountScope,
    studio: diagnosticConnection.kind !== 'ha' && studioOrigin(diagnosticConnection.url),
    instanceId: diagnosticConnection.instanceId,
    read: (signal: AbortSignal) => requestBackend<unknown>(diagnosticConnection, 'info', {}, signal),
  } : null;
  const diagnosticRef = mode === 'backend' ? currentId : recordBackend.vehicleRef;
  const serviceDiagnostics = diagnosticConnection && {
    scope: JSON.stringify([diagnosticConnection.accountScope, diagnosticRef, historyVin]),
    historyOnly: mode === 'cloud',
    read: () => readServiceReport(mode === 'cloud', signal => {
      // Never use an arbitrary first car when a history link is still matching.
      if (!historyVin || !diagnosticRef || !diagnosticConnection.vehicles.some(car =>
        car.id === diagnosticRef && normalizedVin(car.vin) === historyVin)) throw new BackendError('vehicle_unavailable');
      return requestBackend(diagnosticConnection, 'diagnostics/summary', { vehicle_ref: diagnosticRef }, signal);
    }),
  };
  return {
    mode, live, booted, resumeIssue, serviceDiagnostics, backendUpdateTarget, retryHandoff, backendClient, backendIssue,
    backendCapabilities: backendClient && !expired && cloudVehicles.isSuccess && backendCapabilities.isSuccess
      ? visibleCapabilities(backendCapabilities.data, grants.control) : undefined,
    backendAccessPending: !!backendClient && !expired && !!currentId && (cloudVehicles.isPending || backendCapabilities.isPending),
    backendAccessFailed: !!backendClient && (cloudVehicles.isError || backendCapabilities.isError),
    deviceControl: checkDevice && listedVehicle && !deviceAccess.isFetching &&
      !(deviceAccess.error instanceof BackendError && deviceAccess.error.code === 'forbidden')
      ? displayedDeviceControl(backendClient?.deviceControl.status(listedVehicle), deviceAccess.data, deviceAccess.isError,
        cloudVehicles.isSuccess && !cloudVehicles.isStale ? listedVehicle : undefined) : undefined,
    deviceControlReadFailed: checkDevice && !deviceAccess.isFetching && deviceAccess.isError,
    deviceControlChecking: checkDevice && deviceAccess.isFetching,
    deviceControlForbidden: checkDevice && deviceAccess.error instanceof BackendError && deviceAccess.error.code === 'forbidden',
    upstreamAccessFailed: !!backendClient && cloudVehicles.error instanceof BackendError && cloudVehicles.error.code === 'upstream_unavailable',
    backendControlUnavailable: cloudVehicles.isSuccess && listedVehicle?.backendAccess?.control === true && listedControl === false,
    backendInfo: backend && { kind: backend.kind, url: backend.url, label: backend.label, lan: backend.lan,
      deviceSuffix: backend.deviceId.length > 6 ? backend.deviceId.slice(-6) : undefined },
    updateStudio,
    recordsViaBackend: mode === 'backend' || recordsOnly, recorderCheck, checkRecorder, hadPhoneSupplement,
    recordService: {
      configured: linkedRecords || recordBackend.configured, loading: recordBackend.loading,
      issue: (recordBackend.waitingForMatch && ha.historyIssue) || recordBackend.issue || (recordsOnly && ha.historyIssue) ||
        (linkedRecords && !recordBackend.loading && !recordBackend.configured ? '记录授权已丢失，请重新配对。' : ''),
      info: recordBackend.connection && { kind: recordBackend.connection.kind, url: recordBackend.connection.url, lan: recordBackend.connection.lan },
      async refresh() { await ha.recheckHistory(await recordBackend.refresh()); },
      updateStudio: recordBackend.updateStudio,
      async pair(...params: Parameters<typeof recordBackend.pair>) {
        await recordBackend.pair(...params);
        // Preserve an existing phone recorder without requesting a new recording session.
        setRecordSources(options => ({ ...options, [recordOwner]: usesPhone ? 'hybrid' : 'ha' }));
      },
      async disconnect() {
        // Stop history sync before dropping its credentials. Never silently fall back to legacy HA.
        setBaseSource(usesPhone ? 'phone' : 'off');
        setRecordSources(options => {
          const next = { ...options };
          delete next[recordOwner];
          return next;
        });
        await recordBackend.disconnect();
      },
    },
    activateBackend, restoreBackend, vehicle: cabinVehicle, cabin, cabinReport, vehicles, vehicleId, setVehicleId, name, source, selectRecordSource, usesPhone, usesHA, phoneRecordingAvailable, theme, setTheme, themeAccent, setThemeAccent,
    // Only a fresh vehicle report may drive the model. Never use a command echo or the offline snapshot.
    modelReport: live && !expired && scenario === 'normal' && cloudState.data?.vehicleId === currentId &&
      cloudState.data.freshness === 'fresh' ? cloudState.data : undefined,
    profileScope, autoCheckIn, readVehicleReport, localVehicleName, accountMaskedPhone: cloud?.account.maskedPhone,
    colorScheme, systemColorScheme: preferredTheme, tariff, baseTariff, setTariff,
    batteryPacks, energySettings, powertrainInfo, rangeSource: range.source, rangeReadings: ranges,
    shouldGuideBatterySetup: (car: Vehicle) =>
      live && !!client && !expired && (!backend && !car.shared || car.grants?.mileage === true) &&
      !Object.hasOwn(vehicleEnergySettings, vehicleEnergyScope(car)),
    skipBatterySetup: () => {
      if (live && energyScope && !expired && grants.mileage) {
        setVehicleEnergySettings(values => Object.hasOwn(values, energyScope) ? values : { ...values, [energyScope]: null });
      }
    },
    setEnergySettings: (settings: VehicleEnergySettings) => {
      if (energyScope && currentId && !expired && grants.mileage) {
        setVehicleEnergySettings(values => ({ ...values, [energyScope]: settings }));
      }
    },
    demo: mode === 'demo', simulated, debug, setDebug, expired, canSee, grants, scenario, current, canResolveVehicleAddress, records, tripsLoading, chargesLoading, tripScope, canDeleteTrip, deleteTrip, canDeleteCharge, deleteCharge, ha, background, client, cloudKey, cloudRecords, manualTrip: demoRecorder.available ? demoRecorder : { ...manualTrip, issue: manualTrip.issue || historyIssue }, operationScope,
    chargeFees, visibleCharges, canSeeTripLocation, combineHistory, localTrack,
    vinHistoryError: !!verifiedVin && (vinHistory.isError || previous?.incomplete || writeIssue === verifiedVin),
    demoTrip, endDemoTrip,
    findTrip: (id?: string) => records.trips.find(row => row.id === id || !!id && (row.formerIds?.includes(id) || combinedTrips?.aliases.get(row.id)?.includes(id))),
    findCharge: (id?: string) => records.charges.find(row => row.id === id || !!id &&
      (row.sampledId === id || combinedCharges?.aliases.get(row.id)?.includes(id))),
    recordPeriod, setRecordPeriod, favorites, paint, hasCustomPaint: !!paintSets[paintKey], recordVehicleScope, setToast, refresh, vehicleRefresh,
    stateRecovering, stateFailure: backend && scenario === 'offline' ? '后端车况暂不可用，远控已暂停' :
      cloudState.isError ? failureLabels[failureFacts(cloudState.error).kind] : '',
    cloudDiagnostics: {
      listStatus: cloudVehicles.status, listLastSuccess: cloudVehicles.dataUpdatedAt, listFailure: () => readFailure(profileScope, 'list'),
      stateStatus: cloudState.status, stateLastSuccess: cloudState.dataUpdatedAt, stateFailure: () => readFailure(cloudKey, 'state'),
      readRegion: async () => {
        if (!vehicle) throw new Error('未选择车辆');
        return (await controlClient()).diagnosticRegion(vehicle.vin, vehicle.carType);
      },
      readList: async () => {
        const result = await cloudVehicles.refetch({ cancelRefetch: false, throwOnError: true });
        return { result: '成功 · ' + (result.data?.length ?? 0) + ' 辆授权车辆', selectedAuthorized: !!vehicle && !!result.data?.some(item => item.vin === vehicle.vin) };
      },
      readState: readStateForDiagnostics, identity: stateIdentity.data, identityLoadFailed: stateIdentity.isError, changeStateIdentity,
    },
    controlStateReady: cloudState.isSuccess,
    tireRange, setTireRange: (range: typeof tireRange) => setTireRanges(all => ({ ...all, [tireRangeKey]: range })),
    widgetScale: Number.isFinite(widgetScale) ? Math.min(1.15, Math.max(.85, widgetScale)) : 1,
    setWidgetScale,
    parkingPhoto: { ...parkingPhoto, scope: favoriteKey },
    setShowParkingPhoto: (show: boolean) => {
      if (favoriteKey) setPhotoSettings(all => ({ ...all, [favoriteKey]: show }));
    },
    showWidgetArt: widgetArtSettings[favoriteKey] !== false,
    setShowWidgetArt: (show: boolean) => {
      if (favoriteKey) setWidgetArtSettings(all => ({ ...all, [favoriteKey]: show }));
    },
    readCloudVehicle, controlClient, showControlState, showConfirmedControl, refreshChargePlan, expireCloud: () => setCloudExpired(true),
    refreshVehicles, vehiclesLoading: cloudVehicles.isFetching, vehiclesError: cloudVehicles.isError, clearLocal, chooseMode, logout,
    rename: (model: Vehicle, name: string) => {
      const key = preferenceKeyFor(model);
      if (key) setNames(values => ({ ...values, [key]: [...name.trim()].slice(0, 10).join('') }));
    },
    setPaint: (hex: string, name: string) => setPaintSets(values => ({ ...values, [paintKey]: { hex, name } })),
    setFavorites: (next: Favorite[] | ((current: Favorite[]) => Favorite[])) => {
      if (favoriteKey) setFavoriteSets(values => ({
        ...values, [favoriteKey]: typeof next === 'function' ? next(values[favoriteKey] ?? favorites) : next,
      }));
    },
    energyPlaceholder: (days: number) => mode === 'ha' ? dailyEnergy(ha.frames, days) : simulated ? demoEnergy(days) : dailyEnergy([], days),
  };
}
type Model = ReturnType<typeof useModel>;
// A telemetry frame changes the full model. The navigation host only depends
// on identity, grants and presentation. Avoid passing mutable vehicle/session
// objects here, including those that carry credentials or live measurements.
function useNavigationState(model: Model) {
  const { mode, booted, resumeIssue, retryHandoff, expired, vehicleId, cloudKey, profileScope, colorScheme,
    theme, themeAccent, tripScope, source, recordVehicleScope, setToast, vehicleRefresh } = model;
  const activeId = model.vehicle?.id;
  const media = model.vehicle?.backendAccess?.media;
  const parkingPhotoVisible = model.parkingPhoto.visible;
  const control = model.canSee('control'), mileage = model.canSee('mileage'), location = model.canSee('location');
  const server = model.backendInfo?.kind === 'server';
  const simulateUpdate = model.demo && model.debug.updateAvailable;
  const recentRecords = model.recordPeriod === 'recent';
  const haUrl = model.ha.config?.url, haVin = model.ha.vin;
  const haExpired = !model.recordsViaBackend && model.ha.connected && model.ha.expired &&
    (mode === 'ha' || mode === 'cloud' && model.usesHA);
  return useMemo(() => ({
    mode, booted, resumeIssue, retryHandoff, expired, vehicleId, cloudKey, profileScope, colorScheme,
    theme, themeAccent, tripScope, source, recordVehicleScope, setToast, vehicleRefresh,
    activeId, media, parkingPhotoVisible, control, mileage, location, server, simulateUpdate, haUrl, haVin, haExpired, recentRecords,
  }), [mode, booted, resumeIssue, retryHandoff, expired, vehicleId, cloudKey, profileScope, colorScheme,
    theme, themeAccent, tripScope, source, recordVehicleScope, setToast, vehicleRefresh,
    activeId, media, parkingPhotoVisible, control, mileage, location, server, simulateUpdate, haUrl, haVin, haExpired, recentRecords]);
}

const NavigationContext = createContext<ReturnType<typeof useNavigationState> | null>(null);
export function useNavigationModel() {
  const state = useContext(NavigationContext);
  if (!state) throw new Error('缺少导航会话');
  return state;
}

const Context = createContext<Model | null>(null);
export const ModelSnapshot = Context.Provider;
// Notice expiry and the start of a background poll must not invalidate the
// entire vehicle model. Only the notice host and refresh controls subscribe.
const ModelState = memo(function ModelState({ children, widgetControl, setToast }: {
  children: ReactNode; widgetControl: boolean; setToast: (notice: Notice) => void;
}) {
  const model = useModel(widgetControl, setToast);
  const navigation = useNavigationState(model);
  return <NavigationContext.Provider value={navigation}>
    <Context.Provider value={model}>{children}</Context.Provider>
  </NavigationContext.Provider>;
});

export function ModelProvider({ children, widgetControl = false }: { children: ReactNode; widgetControl?: boolean }) {
  const [notice, setToast] = useState<Notice>('');
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setToast(''), typeof notice === 'string' ? 2500 : 6500);
    return () => clearTimeout(timer);
  }, [notice]);
  return <NoticeContext.Provider value={notice}>
    <ModelState widgetControl={widgetControl} setToast={setToast}>{children}</ModelState>
  </NoticeContext.Provider>;
}

export function useVehicleRefreshing() {
  const { vehicleRefresh } = useNavigationModel();
  return useSyncExternalStore(vehicleRefresh.subscribe, vehicleRefresh.isBusy);
}

export function useNotice() {
  const { recordVehicleScope, mileage, setToast } = useNavigationModel();
  const notice = useContext(NoticeContext);
  const removal = typeof notice !== 'string' && notice.scope === recordVehicleScope && mileage ? notice : undefined;
  const toast = typeof notice === 'string' ? notice : removal ? '已从本机删除' + removal.label + '记录' : '';
  const undoRemoval = removal && (async () => {
    setToast('');
    try {
      await removal.restore();
      setToast('已恢复' + removal.label + '记录');
    } catch {
      setToast('恢复失败，删除标记仍保留在本机');
    }
  });
  return { toast, undoRemoval };
}

export function useModelContext() {
  const context = useContext(Context);
  if (!context) throw new Error('缺少应用会话');
  return context;
}
