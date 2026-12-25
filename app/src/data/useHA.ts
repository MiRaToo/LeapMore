import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { currentEntities, invalidateHAWork, testConnection } from './ha/client';
import { projectActiveTrip } from './ha/liveTrip';
import { historyKey, mergeSamples, syncHistory } from './ha/history';
import { archiveReader, clearArchive, readChargePositions } from './ha/archiveStore';
import { ArchiveError, archiveVehicles, entityRegistry, syncArchive, vehicleLedger } from './ha/archive';
import { haChargeSessions, haOlderChargeSessions, haTripHistory, ledgerKeys, readLedger, readSavedLedger, syncLedger } from './ha/ledger';
import { periodStart, type RecordPeriod } from './recordPeriod';
import { chargeWindowStart } from './tariff';
import { candidateVehicles, discoverVehicles, isVehicleVin, normalizedVin, permittedFields, targetVin, vehicleByVin } from './ha/discovery';
import { framesOf, numberOf, withChargePositions } from './ha/measurements';
import { entityIdOf, HA_KEY, samplesOf } from './ha/schema';
import { secureGet, secureRemove, secureSet } from '../platform/secure';
import { NetworkError } from '../platform/network';
import { deleteDataset, deleteDatasetsWithPrefix, readDataset } from './localDatabase';
import { trackPrefix } from './ha/cacheKeys';
import { resolveClearTarget, UnverifiedClearTarget } from './ha/clearTarget';
import { useSetting } from './preferences';
import type { HAConfig, Mapping, Sample, Token } from './ha/schema';
import { shareExpired } from './backend/protocol';
import { useHistoryGuard } from './backend/useHistoryGuard';
import { recoveryVehicles, useHistoryRecovery } from './backend/useHistoryRecovery';
import type { MissingMatch } from './backend/recordMatches';
import { historyDenial, historyDenialMessages } from './ha/historyAccess';
import type { Vehicle } from './types';
import type { BackendConnection } from './ha/backend';
import type { History } from './ha/history';

const emptyMapping: Mapping = {};
const emptyRecords = { trips: [], charges: [] };
interface Binding { vin: string; mapping: Mapping; archiveId: string }
interface HATarget { recordsOnly?: boolean; reloadRecords?: (signal: AbortSignal) => Promise<Vehicle[] | undefined>; shareDeadline?: number | null; backend?: (BackendConnection & { recordKey?: string; missingMatches?: MissingMatch[] }) | null; vehicleId: string; cloudVin?: string; standalone: boolean; location: boolean; mileage: boolean; enabled: boolean; viewingSettings: boolean; viewingTripDetail: boolean; viewingLocation: boolean; viewingRecords: boolean; viewingCharging: boolean; recordPeriod: RecordPeriod; recordTab: 'trips' | 'charges' | 'energy' | null; suspended?: boolean }
function mergeHistory<T extends { id: string; startedAt: number }>(older: T[], recent: T[]) {
  return [...new Map([...older, ...recent].map(row => [row.id, row])).values()].sort((a,b) => b.startedAt-a.startedAt);
}
export function useHA({ backend, recordsOnly, reloadRecords, shareDeadline, vehicleId, cloudVin = '', standalone, location, mileage, enabled, viewingSettings, viewingTripDetail, viewingLocation, viewingRecords, viewingCharging, recordPeriod, recordTab, suspended }: HATarget) {
  const qc = useQueryClient();
  const [settings, setSettings] = useSetting<HAConfig | null>('haSettings', null);
  const [backendRecords, setBackendRecords] = useSetting<Record<string, Pick<HAConfig, 'days' | 'auto'>>>('backend.recordOptions', {});
  const matched = recordsOnly ? backend?.vehicles.filter(car => car.grants?.mileage && !shareExpired(car) && normalizedVin(car.vin) === normalizedVin(cloudVin)) : undefined;
  const waiting = recordsOnly && matched?.length === 0 ?
    backend?.missingMatches?.find(row => row.vin === normalizedVin(cloudVin)) : undefined;
  if (recordsOnly) location = location && (waiting ? waiting.location : matched?.length === 1 && matched[0].grants?.location === true);
  const ref = recordsOnly ? matched?.length === 1 ? matched[0].id : waiting?.id || '' : vehicleId;
  const recordDeadline = waiting?.deadline || matched?.[0]?.shared && matched[0].shareExpiresAt;
  const deadline = Math.min(shareDeadline || Infinity, recordDeadline || Infinity);
  const { identity, reason, checkHistoryAccess, denyHistoryAccess, recheck } = useHistoryGuard(
    backend?.accountScope ?? '', ref, normalizedVin(cloudVin), location, mileage, deadline, !!waiting);
  const config = useMemo<HAConfig | null>(() => backend ? {
    url: backend.url, localScope: backend.accountScope + (location ? '' : ':no-position'),
    backendScope: backend.accountScope, hideLocation: !location,
    checkHistoryAccess, denyHistoryAccess,
    backendVehicle: ref, recordKey: backend.recordKey, mappings: {},
    auto: backendRecords[backend.accountScope]?.auto ?? true,
    days: backendRecords[backend.accountScope]?.days ?? 30, auth: 'manual',
  } : recordsOnly ? null : settings, [backend, backendRecords, settings, recordsOnly, ref, location, checkHistoryAccess, denyHistoryAccess]);
  function setConfig(next: HAConfig | null) {
    if (!backend) return recordsOnly ? undefined : setSettings(next);
    if (next && next.backendScope === backend.accountScope && [7, 30, 90].includes(next.days)) {
      setBackendRecords(records => ({ ...records, [backend.accountScope]: { days: next.days, auto: !!next.auto } }));
    }
  }
  const [selectedCars, setSelectedCars] = useSetting<Record<string, string>>('haSelectedCars.v2', {});
  const [bindings, setBindings] = useSetting<Record<string, Binding>>('haAutoBindings.v2', {});
  const [ready, setReady] = useState(false);
  const [hasToken, setHasToken] = useState(false);
  const recovery = useMemo(() => ({}), [identity, backend?.recordKey, backend?.token, backend?.url, backend?.authHeader, backend?.studioToken]);
  const lastStudio = useRef(backend);
  useEffect(() => {
    const previous = lastStudio.current;
    lastStudio.current = backend;
    if (reason !== 'studio_auth' || !backend?.studioToken || previous?.accountScope !== backend.accountScope ||
        previous.studioToken === backend.studioToken || !mileage || suspended || !ref) return;
    // The owner has just verified a replacement platform credential. Verify
    // history once with the original device before exposing its records.
    void recheck(config, backend.vehicles).catch(() => {});
  }, [backend, reason, config, recheck, mileage, suspended, ref]);
  const autoRecovery = reason === 'vehicle_unavailable' && !!backend && !!config?.auto && ready && enabled &&
    !suspended && !!ref && !!normalizedVin(cloudVin) && mileage && deadline > Date.now();
  const historyChecking = useHistoryRecovery(autoRecovery ? recovery : null, deadline, signal =>
    recheck(config, async () => {
      if (waiting) return await reloadRecords?.(signal) ?? [];
      return recoveryVehicles(backend!, signal);
    }, signal));
  const historyIssue = reason ? historyDenialMessages[reason] + (autoRecovery ? '车辆匹配后会自动恢复同步。' : '') : '';
  useEffect(() => {
    if (!reason || !backend) return;
    // A prior successful read may still be marked fresh. Force a new fetch
    // when the release re-enables the queries, even after a short outage.
    void qc.invalidateQueries({ queryKey: ['ha'], refetchType: 'none',
      predicate: ({ queryKey: [, , key] }) => Array.isArray(key) && key[1] === backend.accountScope && key[2] === ref });
  }, [qc, reason, backend?.accountScope, ref]);
  useEffect(() => {
    if (ready && hasToken && config && !config.localScope) {
      setSettings(current => current && !current.localScope ? { ...current, localScope: crypto.randomUUID() } : current);
    }
  }, [ready, hasToken, config, setSettings]);
  useEffect(() => {
    if (suspended) return;
    secureGet<Token>(HA_KEY).then(token => setHasToken(!!token)).catch(() => {}).finally(() => setReady(true));
  }, [suspended]);
  const url = config?.url ?? '';
  const bindingKey = JSON.stringify([config?.localScope, url, vehicleId]);
  const cachedBinding = bindings[bindingKey];
  const active = ready && !suspended && !!config?.localScope && (backend ? !reason && !!ref && !!cloudVin && deadline > Date.now() : !recordsOnly && hasToken);
  const querySource = backend ? [url, backend.accountScope, ref, vehicleId, location, mileage, reason, normalizedVin(cloudVin)] : url;
  // Disabling an interval alone still leaves mount, focus, reconnect and range
  // changes able to fetch. Keep local readers enabled while pausing all of those
  // triggers. Legacy HA uses its own discovery and manual refresh controls.
  const autoSync = backend ? enabled && config?.auto === true : !recordsOnly;
  const syncScope = backend?.accountScope;
  const syncMeta = syncScope ? { recordScope: syncScope } : undefined;
  useLayoutEffect(() => {
    if (!syncScope || autoSync) return;
    // A disabled observer does not cancel pending requests or delayed retries.
    void qc.cancelQueries({ queryKey: ['ha'], predicate: q => q.meta?.recordScope === syncScope });
  }, [qc, syncScope, autoSync]);
  const discover = active && autoSync && (enabled || viewingSettings);
  const refreshInterval = enabled && config?.auto ? 30_000 : false;
  const liveInterval = (viewingRecords || viewingTripDetail) && mileage && refreshInterval;
  const retry = (count: number, error: unknown) => count < 2 && !historyDenial(error);
  const states = useQuery({
    queryKey: ['ha', 'states', querySource],
    enabled: !backend && discover, queryFn: ({ signal }) => currentEntities(config!, signal),
    staleTime: 120_000, refetchInterval: liveInterval || ((viewingCharging || viewingLocation && location) && refreshInterval) || (refreshInterval && !standalone && 120_000), retry,
  });
  const registry = useQuery({
    queryKey: ['ha', 'entity-registry', querySource], enabled: !backend && discover,
    queryFn: ({ signal }) => entityRegistry(config!, signal), retry: false,
    refetchInterval: refreshInterval && 120_000,
  });
  const archives = useQuery({
    queryKey: ['ha', 'archive-vehicles', querySource], enabled: discover && mileage, meta: syncMeta,
    queryFn: ({ signal }) => archiveVehicles(config!, signal, backend ? normalizedVin(cloudVin) : undefined), retry: false,
    networkMode: autoSync ? 'online' : 'always',
    refetchInterval: refreshInterval && 120_000,
  });
  const archivesAvailable = mileage && !archives.isError ? archives.data : undefined;
  const discovered = useMemo(() => registry.data && states.data ? discoverVehicles(registry.data.entries, registry.data.catalog, states.data) : [],
    [registry.data, states.data]);
  const candidates = candidateVehicles(discovered, [...(registry.data?.catalog ?? []), ...(archivesAvailable ?? [])]);
  const selectionKey = JSON.stringify([config?.localScope, url]);
  const selectedVin = selectedCars[selectionKey] || '';
  const canChooseDefault = !!registry.data && (registry.data.catalog.length > 0 ||
    registry.data.registryReadable && !!states.data && (!mileage || !archives.isPending));
  const liveVin = backend ? normalizedVin(cloudVin) : standalone && !selectedVin && !canChooseDefault ? '' : targetVin(candidates, cloudVin, standalone, selectedVin);
  const metadataPending = !registry.data && !archivesAvailable;
  const canUseBinding = active && !!cachedBinding && (standalone ? !selectedVin || normalizedVin(selectedVin) === cachedBinding.vin : normalizedVin(cloudVin) === cachedBinding.vin);
  const storedVin = canUseBinding ? cachedBinding.vin : standalone && isVehicleVin(selectedVin) ? normalizedVin(selectedVin) : '';
  const vin = active ? liveVin || (metadataPending ? storedVin : '') : '';
  const readableRegistry = !!registry.data?.registryReadable && !!states.data;
  const found = backend ? emptyMapping : readableRegistry ? vehicleByVin(discovered, vin)?.mapping ?? emptyMapping :
    metadataPending && canUseBinding && cachedBinding.vin === vin ? cachedBinding.mapping : emptyMapping;
  const visibleFields = useMemo(() => permittedFields(location, mileage), [location, mileage]);
  const mapping = useMemo<Mapping>(() => Object.fromEntries(visibleFields.flatMap(field => found[field] ? [[field, found[field]]] : [])), [found, visibleFields]);
  const hasMapping = Object.values(mapping).some(Boolean);
  const matchingArchives = vin ? archivesAvailable?.filter(row => normalizedVin(row.vin) === vin) : undefined;
  const archiveId = !mileage || !vin ? '' : matchingArchives?.length === 1 ? matchingArchives[0].vehicle_id :
    !archivesAvailable && !archives.isError && canUseBinding && cachedBinding.vin === vin ? cachedBinding.archiveId : '';
  const identified = candidates.some(candidate => candidate.vin === vin);
  useEffect(() => {
    if ((!discover && !(backend && archivesAvailable)) || !vin || !identified || mileage && archives.isPending) return;
    const entry = { vin, mapping: readableRegistry ? mapping : canUseBinding ? cachedBinding.mapping : emptyMapping, archiveId };
    setBindings(current => JSON.stringify(current[bindingKey]) === JSON.stringify(entry) ? current : { ...current, [bindingKey]: entry });
  }, [archiveId, archives.isPending, archivesAvailable, backend, bindingKey, cachedBinding, canUseBinding, discover, identified, mapping, mileage, readableRegistry, setBindings, vin]);
  const readable = active && mileage && !!vin;
  const recordsEnabled = readable && enabled && autoSync;
  const canSync = readable && (enabled || !!backend && !recordsOnly);
  const manual = useMemo<{ task?: Promise<boolean> }>(() => ({}),
    [identity, url, canSync, enabled, config?.auto, config?.days, vin]);
  const currentManual = useRef<typeof manual>();
  useLayoutEffect(() => {
    currentManual.current = manual;
    return () => { currentManual.current = undefined; };
  }, [manual]);
  const history = useQuery({
    queryKey: ['ha', 'history', querySource, vehicleId, vin, mapping, config?.days],
    enabled: active && enabled && !!vin && hasMapping && (mileage || location),
    queryFn: ({ signal }) => syncHistory(config!, vehicleId, vin, mapping, signal),
    refetchInterval: refreshInterval && 120_000, retry,
  });
  const cachedHistory = useQuery({
    queryKey: ['ha', 'cached', querySource, vehicleId, vin, mapping],
    enabled: !!config && !!vin && hasMapping, networkMode: 'always',
    queryFn: async () => (await readDataset<History>(historyKey(config!, vehicleId, vin))) ?? null,
  });
  const archiveOptions = (id: string) => ({
    queryKey: ['ha', 'archive', querySource, id, config?.localScope], meta: syncMeta,
    queryFn: ({ signal }: { signal: AbortSignal }) => syncArchive(config!, id, signal),
  });
  const archive = useQuery({
    ...archiveOptions(archiveId),
    enabled: recordsEnabled && !!archiveId && !!archivesAvailable,
    refetchInterval: refreshInterval && 120_000, retry,
  });
  const ledger = useQuery({
    queryKey: ['ha', 'ledger', querySource, vin, config?.days], meta: syncMeta,
    enabled: recordsEnabled,
    queryFn: ({ signal }) => syncLedger(config!, vin, signal, !!manual.task),
    networkMode: autoSync ? 'online' : 'always',
    refetchInterval: refreshInterval && (liveInterval || 120_000), retry: autoSync && retry,
  });
  const cachedLedger = useQuery({
    queryKey: ['ha', 'cached-ledger', config?.localScope, url, vin, config?.days], enabled: readable, networkMode: 'always',
    queryFn: async () => await readLedger(config!, vin) ?? null,
  });

  const frames = useMemo(() => framesOf(history.data?.entries ?? cachedHistory.data?.entries ?? [], mapping),
    [history.data, cachedHistory.data, mapping]);
  const currentFrames = useMemo(() => framesOf(samplesOf(states.data ?? []).sort((a, b) => a.at - b.at), mapping),
    [states.data, mapping]);
  const current = currentFrames.at(-1);
  const batteryFrame = currentFrames.find(frame => frame.changed.includes('batteryMinTemp'));
  const batteryMinTemp = numberOf(batteryFrame?.data.batteryMinTemp);
  const batteryEntity = entityIdOf(mapping.batteryMinTemp);
  const batteryHeating = states.data?.find(state => state.entity_id === batteryEntity)?.attributes?.battery_heating;
  const batteryTemperature = batteryFrame && batteryMinTemp !== null && !states.isError
    ? { celsius: batteryMinTemp, at: batteryFrame.at, source: 'ha' as const, heating: batteryHeating === true } : null;
  const synced = readable ? ledger.data ?? cachedLedger.data ?? emptyRecords : emptyRecords;
  const currentReading = states.isError ? undefined : current?.data;
  const statsHistory = recordTab === 'energy' && numberOf(currentReading?.used) === null;
  const from = statsHistory ? 0 : periodStart(recordPeriod);
  const syncTripStart = chargeWindowStart(config?.days ?? 30);
  const syncChargeStart = chargeWindowStart(Math.min(config?.days ?? 30, backend ? 31 : 30));
  const recentView = viewingRecords && recordPeriod === 'recent';
  const latestOnly = recordTab === 'trips' && recentView;
  const moreTrips = recordsEnabled && (statsHistory || recordTab === 'trips' && (latestOnly
    ? !ledger.isLoading && !synced.trips.length && !ledger.data?.activeTrip
    : from < syncTripStart || synced.trips.length >= 500));
  const historyTrips = useQuery({ queryKey: ['ha', 'trip-list', querySource, vin, from, latestOnly], enabled: moreTrips, meta: syncMeta,
    queryFn: ({ signal }) => haTripHistory(config!, vin, from, signal, latestOnly), retry: false, staleTime: 120_000 });
  const showCharges = recordsEnabled && recordTab === 'charges';
  const extendCharges = showCharges && from < syncChargeStart && (!recentView || !ledger.isLoading && !synced.charges.length);
  const recentCharges = useQuery({ queryKey: ['ha', 'cost-charges', querySource, vin, config?.localScope], enabled: extendCharges, meta: syncMeta,
    queryFn: ({ signal }) => haChargeSessions(config!, vin, 31, signal), retry: false, staleTime: 120_000 });
  const moreCharges = showCharges && from < chargeWindowStart(31) && (!recentView ||
    extendCharges && !recentCharges.isFetching && !recentCharges.data?.length);
  const olderCharges = useQuery({ queryKey: ['ha', 'record-charge-archive', querySource, vin, from], enabled: moreCharges, meta: syncMeta,
    queryFn: ({ signal }) => haOlderChargeSessions(config!, vin, signal, from), retry: false, staleTime: 120_000 });
  const saved = useQuery({ queryKey: ['ha', 'saved-records', config?.localScope, url, vin], enabled: readable, networkMode: 'always',
    queryFn: async () => await readSavedLedger(config!, vin) ?? null });
  const reloadSaved = saved.refetch;
  useEffect(() => {
    if (readable) void reloadSaved();
  }, [readable, reloadSaved, enabled, ledger.dataUpdatedAt, historyTrips.dataUpdatedAt, recentCharges.dataUpdatedAt, olderCharges.dataUpdatedAt]);
  const ledgerRecords = useMemo(() => {
    if (!readable) return emptyRecords;
    const haveTripWindow = ledger.data?.tripsRead ?? cachedLedger.data?.tripsRead ?? !!cachedLedger.data;
    const haveChargeWindow = ledger.data?.chargesRead ?? cachedLedger.data?.chargesRead ?? !!cachedLedger.data;
    // 正常同步的窗口优先，扩展历史只补窗口以外的数据，防止已移除的记录重新出现。
    const tripBoundary = synced.trips.length >= 500 ? Math.min(...synced.trips.map(row => row.startedAt)) : syncTripStart;
    const earlierTrips = mergeHistory(saved.data?.trips ?? [], moreTrips ? historyTrips.data ?? [] : [])
      .filter(row => !haveTripWindow || row.startedAt < tripBoundary);
    const earlierCharges = mergeHistory(saved.data?.charges ?? [], [
      ...(moreCharges ? olderCharges.data?.charges ?? [] : []), ...(extendCharges ? recentCharges.data ?? [] : []),
    ]).filter(row => !haveChargeWindow || row.startedAt < syncChargeStart);
    const charges = mergeHistory(earlierCharges, synced.charges).map(row =>
      !recordsEnabled && row.active ? { ...row, active: false, partial: true } : row);
    return { trips: mergeHistory(earlierTrips, synced.trips),
      charges: location ? withChargePositions(charges, frames) : charges };
  }, [readable, recordsEnabled, saved.data, synced, ledger.data, cachedLedger.data, syncTripStart, syncChargeStart, moreTrips, extendCharges, moreCharges, historyTrips.data, recentCharges.data, olderCharges.data, location, frames]);
  // Do not fetch extra telemetry. Old paired HA releases may already have
  // synced the exact charge observations into this phone's local archive.
  const canRecover = !!backend && readable && location && !!archiveId && !!config && !config.hideLocation;
  const missingPositions = useMemo(() => canRecover ? ledgerRecords.charges.flatMap(row =>
    (!row.position || row.position.coordinate === 'unknown') && row.endedAt !== null && row.id.startsWith('ha-charge-')
      ? [[row.id.slice('ha-charge-'.length), row.startedAt, row.endedAt] as [string, number, number]] : []) : [],
    [canRecover, ledgerRecords.charges]);
  const positions = useQuery({
    queryKey: ['ha', 'charge-positions', querySource, config?.localScope, vin, archiveId, archive.data?.revision, missingPositions],
    enabled: canRecover && recordTab === 'charges' && missingPositions.length > 0,
    queryFn: ({ signal }) => readChargePositions(config!, archiveId, missingPositions, signal),
    networkMode: 'always', retry: false, staleTime: Infinity,
  });
  const records = useMemo(() => {
    const fixes = canRecover && positions.data;
    if (!fixes || !fixes.size) return ledgerRecords;
    return { ...ledgerRecords, charges: ledgerRecords.charges.map(row => {
      const fix = (!row.position || row.position.coordinate === 'unknown') && row.id.startsWith('ha-charge-') &&
        fixes.get(row.id.slice('ha-charge-'.length));
      return fix ? { ...row, position: fix } : row;
    }) };
  }, [ledgerRecords, canRecover, positions.data]);
  const lastLedger = ledger.data ?? cachedLedger.data;
  const partialRecordSync = readable && !!backend && (config?.days ?? 0) > 31 && !!lastLedger?.chargesRead &&
    (lastLedger.older?.coverage !== 'complete' || ledger.data?.complete === false && ledger.data.tripsRead);
  const rangePartial = moreTrips && historyTrips.isError || extendCharges && recentCharges.isError ||
    recordTab === 'charges' && from < syncChargeStart && partialRecordSync ||
    moreCharges && (olderCharges.isError || olderCharges.data && olderCharges.data.coverage !== 'complete');
  const rangeLoading = moreTrips && historyTrips.isLoading || extendCharges && recentCharges.isLoading || moreCharges && olderCharges.isLoading;
  const restoringRecords = !ready || active && (
    !vin && (registry.isLoading || archives.isLoading || states.isLoading) ||
    readable && (saved.isLoading || synced === emptyRecords && (ledger.isLoading || cachedLedger.isLoading))
  );
  const trip = recordsEnabled && ledger.data?.tripsRead && !ledger.isError ? ledger.data.activeTrip : null;
  const canEndTrip = !!trip && ledger.data?.canEndTrip === true;
  async function endTrip(id: string) {
    if (!config || !canEndTrip || trip?.id !== id) return false;
    const result = await vehicleLedger<{ vin: string; ended: boolean }>(config, vin, 'trips/end', { trip_id: id.slice('ha-trip-'.length) });
    await ledger.refetch();
    return result.ended === true;
  }
  const tripScope = trip ? JSON.stringify([config?.localScope, url, vin, trip.id, trip.startedAt, mapping]) : '';
  const startedAt = trip?.startedAt;
  const liveMapping = useMemo<Mapping>(() => ({ tracker: mapping.tracker, latitude: mapping.latitude, longitude: mapping.longitude,
    speed: mapping.speed, odometer: mapping.odometer, soc: mapping.soc }), [mapping]);
  const liveEntities = useMemo(() => new Set(Object.values(liveMapping).map(entityIdOf).filter(Boolean)), [liveMapping]);
  const [observed, setObserved] = useState<{ scope: string; entries: Sample[] }>();
  useEffect(() => {
    if (!tripScope || startedAt == null) { setObserved(undefined); return; }
    if (!states.data || states.isError) return;
    const batch = samplesOf(states.data.filter(entity => liveEntities.has(entity.entity_id))).filter(sample => sample.at >= startedAt);
    setObserved(prior => ({ scope: tripScope, entries: mergeSamples(prior?.scope === tripScope ? prior.entries : [], batch, startedAt) }));
  }, [tripScope, startedAt, states.data, states.isError, liveEntities]);
  const activeTrip = useMemo(() => {
    if (!trip) return null;
    const current = trip.energyBasis === 'soc' ? { ...trip, energyKwh: null, efficiency: null } : trip;
    if (backend) return projectActiveTrip(current, ledger.data?.activeFrames ?? [], location);
    const historyEntries = history.data?.entries ?? cachedHistory.data?.entries ?? [];
    const sinceStart = historyEntries.filter(sample => sample.at >= trip.startedAt && liveEntities.has(sample.entity));
    const entries = mergeSamples(sinceStart, observed?.scope === tripScope ? observed.entries : [], trip.startedAt);
    return projectActiveTrip(current, framesOf(entries, liveMapping), location);
  }, [trip, backend, ledger.data, history.data, cachedHistory.data, liveEntities, observed, tripScope, liveMapping, location]);
  const session = recordsEnabled && ledger.data?.chargesRead && !ledger.isError ? ledger.data.charges.find(charge => charge.active) : undefined;
  const activeCharge = session && { id: session.id, soc: session.socEnd,
    kwh: session.energyBasis === 'soc' || session.energyComponents ? null : session.kwh,
    powerKw: session.powerTimeline?.at(-1)?.value };

  async function connect(url: string, token: Token, auth: HAConfig['auth']) {
    await testConnection(url, token);
    const previous = await secureGet<Token>(HA_KEY);
    const sameAuthorization = settings?.url === url && !!previous &&
      (previous.access === token.access || !!previous.refresh && previous.refresh === token.refresh);
    await qc.cancelQueries({ queryKey: ['ha'] });
    invalidateHAWork();
    await secureSet(HA_KEY, { ...token, origin: url });
    qc.removeQueries({ queryKey: ['ha'] });
    const localScope = sameAuthorization && settings?.localScope ? settings.localScope : crypto.randomUUID();
    setSettings(settings?.url === url ? { ...settings, auth, localScope } : { url, mappings: {}, days: 30, auto: true, auth, localScope });
    setHasToken(true);
  }
  async function disconnect() {
    invalidateHAWork();
    await qc.cancelQueries({ queryKey: ['ha'] });
    await secureRemove(HA_KEY);
    setHasToken(false);
    qc.removeQueries({ queryKey: ['ha', 'states'] });
    qc.removeQueries({ queryKey: ['ha', 'entity-registry'] });
    qc.removeQueries({ queryKey: ['ha', 'archive-vehicles'] });
  }
  function planClearHistory() {
    if (!config) {
      if (standalone) throw new UnverifiedClearTarget();
      return;
    }
    if (!config.localScope) throw new UnverifiedClearTarget();
    const target = resolveClearTarget({
      requestedVin: standalone ? selectedVin || vin : cloudVin, activeVin: vin || (standalone ? '' : cloudVin),
      binding: cachedBinding, archives: archivesAvailable,
    });
    const keys = [historyKey(config, vehicleId, target.vin), ...ledgerKeys(config, target.vin)];
    // An old unqualified "ha-local" key cannot be attributed to a single car.
    if (!standalone) keys.push(historyKey(config, vehicleId));
    return async () => {
      await qc.cancelQueries({ queryKey: ['ha'] });
      await Promise.all([deleteDatasetsWithPrefix(trackPrefix(config, target.vin)), ...keys.map(deleteDataset)]);
      if (target.archiveId) await clearArchive(config, target.archiveId);
      qc.removeQueries({ queryKey: ['ha'], predicate: q => q.queryKey[1] !== 'states' });
    };
  }
  async function refresh() {
    if (suspended || !autoSync || backend && !active || recordsOnly && (!backend || !ref)) return [];
    const options = { cancelRefetch: false };
    return Promise.all([
      ...(!backend ? [states.refetch(options), registry.refetch(options)] : []), ...(mileage ? [archives.refetch(options)] : []),
      ...(vin && enabled && hasMapping && (mileage || location) ? [history.refetch(options)] : []),
      ...(recordsEnabled ? [ledger.refetch(options), qc.invalidateQueries({ queryKey: ['ha', 'energy', url, vin] })] : []),
      ...(recordsEnabled && archiveId && archivesAvailable ? [archive.refetch(options)] : []),
    ]);
  }
  // The observer may have no archive id on a cold start in manual mode.
  // Validate this vehicle before reading anything, even for an explicit export.
  async function verifyArchive(signal?: AbortSignal) {
    config?.checkHistoryAccess?.();
    signal?.throwIfAborted();
    const result = await archives.refetch({ cancelRefetch: false, throwOnError: true });
    signal?.throwIfAborted();
    config?.checkHistoryAccess?.();
    const list = result.data?.filter(row => normalizedVin(row.vin) === vin);
    if (list?.length !== 1 || !list[0].vehicle_id) throw new ArchiveError('scope');
    return list[0];
  }
  function syncNow(): Promise<boolean> {
    if (!backend || !canSync || !config || currentManual.current !== manual) return Promise.resolve(false);
    if (manual.task) return manual.task;
    // Refetch only the requested ledger window. A complete raw archive has
    // separate, explicit export consent and can span years of samples.
    manual.task = (async () => {
      await verifyArchive();
      if (currentManual.current !== manual) return false;
      const result = await ledger.refetch({ cancelRefetch: false, throwOnError: true });
      config.checkHistoryAccess?.();
      return currentManual.current === manual && result.data?.complete === true;
    })().catch(() => false).finally(() => { manual.task = undefined; });
    return manual.task;
  }
  const fields = visibleFields.map(field => ({ field, available: (field === 'tracker' ? current?.data.position : current?.data[field]) != null }));
  const lastRecordSync = readable ? ledger.data?.lastSync ?? cachedLedger.data?.lastSync ?? 0 : 0;
  const lastSync = backend ? lastRecordSync : Math.max(history.data?.cursor ?? cachedHistory.data?.cursor ?? 0, archive.dataUpdatedAt, lastRecordSync);
  const identifying = registry.isFetching || (mileage && archives.isFetching);
  const recordSyncing = history.isFetching || archive.isFetching || ledger.isFetching;
  const tripUnavailable = ledger.isError || ledger.data?.tripsRead === false;
  const chargeUnavailable = ledger.isError || ledger.data?.chargesRead === false;
  const error = backend ? ledger.error ?? archives.error ?? archive.error : states.error;
  const archiveExport = canSync && (backend && !autoSync || archiveId && matchingArchives?.length === 1) ? {
    key: JSON.stringify([querySource, config?.localScope, backend ? ref : archiveId, vin]),
    async read(signal: AbortSignal) {
      const target = await verifyArchive(signal);
      if (archiveId && target.vehicle_id !== archiveId) throw new ArchiveError('scope');
      // Use the same query as automatic synchronization so the archive always
      // has one writer, including the first export from a paused connection.
      const data = await qc.fetchQuery({ ...archiveOptions(target.vehicle_id), staleTime: 0, retry: false, networkMode: 'always' });
      signal.throwIfAborted();
      config?.checkHistoryAccess?.();
      if (!data?.cursor) throw new ArchiveError('archive_unavailable');
      return { data: archiveReader(data, signal, config?.checkHistoryAccess), vehicle: target.vehicle_id, migration: target.migration_status };
    },
  } : undefined;
  return {
    querySource, historyIssue, historyChecking, autoRecovery, recheckHistory: (cars?: Vehicle[]) => recheck(config, cars),
    privacyUnavailable: !!backend && !location && [archives.error, archive.error, ledger.error]
      .some(error => error instanceof ArchiveError && error.code === 'unsupported'),
    config, setConfig, settings, haAuthorized: !!settings && hasToken, ready, connected: active, hasToken: backend ? active : hasToken, connect, disconnect, planClearHistory, refresh, vin, candidates, fields,
    selectVehicle: (vin: string) => setSelectedCars(cars => ({ ...cars, [selectionKey]: vin })),
    frames, currentFrames: states.isError ? undefined : currentFrames, records, syncedTripCount: synced.trips.length, syncedChargeCount: synced.charges.length, currentReading, batteryTemperature, batteryEntity,
    rangePartial, rangeLoading, activeTrip, activeCharge, canEndTrip, endTrip, recordSyncing, ledgerSyncing: ledger.isFetching, identifying, tripUnavailable, chargeUnavailable,
    restoringTrips: restoringRecords || moreTrips && historyTrips.isLoading,
    restoringCharges: restoringRecords || extendCharges && recentCharges.isLoading || moreCharges && olderCharges.isLoading,
    registryUnavailable: registry.isError || registry.data?.registryReadable === false,
    archiveUnavailable: archives.isError || archive.isError, historyUnavailable: history.isError,
    lastSync, lastRecordSync, partialRecordSync, canSync, syncNow, autoSync, syncMeta, archiveExport,
    syncing: states.isFetching || identifying || recordSyncing,
    error: historyIssue || (error instanceof Error ? error.message : ''),
    expired: error instanceof NetworkError && error.status === 401,
  };
}
